import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { hostProcessOptions } from "./host-process.ts";

/** macOS open(2): take an exclusive flock while opening. Node doesn't export it. */
const DARWIN_O_EXLOCK = 0x20;

// Keep the untyped native dependency behind this module's descriptor-only adapter.
interface NativeFileLocks {
  tryLock(fd: number): boolean;
  unlock(fd: number): void;
}
// Loaded on first use, so hosts that never lock (Bun clients) never touch the addon.
let loadedNativeLocks: NativeFileLocks | undefined;
function nativeLocks(): NativeFileLocks {
  loadedNativeLocks ??= loadNativeLocks();
  return loadedNativeLocks;
}
function loadNativeLocks(): NativeFileLocks {
  const require = createRequire(import.meta.url);
  const addon = hostProcessOptions().lockAddon;
  if (!addon) return require("fs-native-extensions") as NativeFileLocks;
  // The raw binding locks exclusively by (fd, offset, length, exclusive) and throws EAGAIN when held.
  const binding = require(addon) as { tryLock(fd: number, offset: number, length: number, exclusive: boolean): void; unlock(fd: number, offset: number, length: number): void };
  return {
    tryLock(fd) {
      try { binding.tryLock(fd, 0, 0, true); return true; } catch (error) {
        if ((error as { code?: string }).code === "EAGAIN") return false;
        throw error;
      }
    },
    unlock(fd) { binding.unlock(fd, 0, 0); },
  };
}

export interface ProcessLockOwner {
  readonly pid: number;
  /** Identifies this acquisition, not merely a potentially reused PID. */
  readonly claimId: string;
  /** Diagnostic timestamp only; ownership never expires by age. */
  readonly acquiredAt: string;
}

export interface ProcessLockLease {
  readonly owner: ProcessLockOwner;
  /** Release only this lease. Repeated calls, including after another acquisition, do nothing. */
  release(): void;
}

export type ProcessLockResult =
  | { readonly status: "acquired"; readonly lease: ProcessLockLease }
  | {
      readonly status: "occupied";
      /**
       * Last published diagnostic identity, NOT proof of the current holder's PID.
       * May be the previous holder during handoff, or null during first publication,
       * after damaged metadata, or when diagnostic reads are unavailable.
       * The occupied status itself comes exclusively from the kernel lock attempt.
       */
      readonly owner: ProcessLockOwner | null;
    };

/** Open the lock file and try to lock it: null when another process holds it. On macOS open(2)
 * takes the lock itself, the same flock the addon takes, so no native code is loaded: an app
 * with library validation can't load the addon at all. */
function openLocked(file: string): number | null {
  const flags = constants.O_RDWR | constants.O_CREAT;
  if (process.platform === "darwin") {
    try {
      return openSync(file, flags | DARWIN_O_EXLOCK | constants.O_NONBLOCK, 0o600);
    } catch (error) {
      // EWOULDBLOCK is the same number as EAGAIN here.
      if ((error as NodeJS.ErrnoException).code === "EAGAIN") return null;
      throw error;
    }
  }
  const fd = openSync(file, flags, 0o600);
  let locked = false;
  try {
    locked = nativeLocks().tryLock(fd);
    return locked ? fd : null;
  } finally {
    if (!locked) closeSync(fd);
  }
}

/**
 * Try once, without waiting, to exclusively own a local directory for this process.
 * Creates the directory if necessary. Retain the lease until all protected work ends;
 * a lease does not keep Node's event loop alive. Errors other than lock contention
 * throw (including unsupported native binaries, kernels, or filesystem locking).
 *
 * Protocol: open a permanent `.process.lock` without truncation, request an exclusive
 * whole-file kernel lock, and only then publish a separate diagnostic JSON file.
 * No data operations touch the locked file (Windows forbids truncation under lock).
 * The descriptor
 * remains private and open for the lease lifetime. Release unlocks/closes only that
 * descriptor and never removes or renames the file. A losing attempt only closes its
 * own descriptor. Thus simultaneous starts have one winner, paused owners retain
 * ownership indefinitely, and process death releases ownership without PID checks,
 * age expiry, stale-file deletion, or an unlink/recreate ABA race. Node opens the
 * descriptor close-on-exec; ordinary spawned children do not inherit the lease.
 *
 * Supported by open(2) on macOS (flock) and by fs-native-extensions on Linux >=3.15 (OFD fcntl locks),
 * and Windows (LockFileEx), with its available Node prebuilds. This is a cooperative
 * LOCAL lock, not a network-filesystem/distributed lock or a security boundary.
 * All participants must use this primitive in the same stable, trusted directory.
 * Do not unlink/rename/replace the lock file or its directory, even while apparently
 * idle: another process can already have opened it. External directory cleanup,
 * non-cooperating writers, explicit descriptor inheritance, and native fork without
 * exec are outside this contract. Unsupported locks fail rather than use a TTL.
 */
export function tryAcquireProcessLock(directory: string): ProcessLockResult {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fd = openLocked(path.join(directory, ".process.lock"));
  if (fd === null) return Object.freeze({ status: "occupied", owner: readDiagnosticOwner(directory) });
  let retained = false;
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Process lock must be a regular file");
    const owner: ProcessLockOwner = Object.freeze({
      pid: process.pid,
      claimId: randomUUID(),
      acquiredAt: new Date().toISOString(),
    });
    // Diagnostic publication is serialized by the lease, but is not authority.
    // A separate file avoids Windows restrictions on I/O under a byte-range lock.
    // Readers may see absent/partial/stale JSON; no reader uses it for recovery.
    writeFileSync(path.join(directory, ".process.owner.json"), `${JSON.stringify(owner)}\n`, { mode: 0o600 });

    let descriptor: number | null = fd;
    const lease: ProcessLockLease = Object.freeze({
      owner,
      release() {
        if (descriptor === null) return;
        const ownedDescriptor = descriptor;
        // Clear before closing: even if release throws, never operate on a reused fd.
        descriptor = null;
        try {
          // Closing releases macOS's lock.
          if (process.platform !== "darwin") nativeLocks().unlock(ownedDescriptor);
        } finally {
          closeSync(ownedDescriptor);
        }
      },
    });
    retained = true;
    return Object.freeze({ status: "acquired", lease });
  } finally {
    // Closing also releases any lock acquired before publication failed.
    if (!retained) closeSync(fd);
  }
}

function readDiagnosticOwner(directory: string): ProcessLockOwner | null {
  let fd: number | null = null;
  try {
    fd = openSync(path.join(directory, ".process.owner.json"), "r");
    // Bound diagnostic reads; unreadable or interrupted publication is harmless.
    const bytes = Buffer.alloc(4096);
    const count = readSync(fd, bytes, 0, bytes.length, 0);
    if (count === 0 || count === bytes.length) return null;
    const value: unknown = JSON.parse(bytes.subarray(0, count).toString("utf8"));
    if (typeof value !== "object" || value === null) return null;
    const owner = value as Record<string, unknown>;
    if (
      typeof owner.pid !== "number" || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
      typeof owner.claimId !== "string" || !/^[0-9a-f-]{36}$/.test(owner.claimId) ||
      typeof owner.acquiredAt !== "string" || !Number.isFinite(Date.parse(owner.acquiredAt))
    ) return null;
    return Object.freeze({ pid: owner.pid, claimId: owner.claimId, acquiredAt: owner.acquiredAt });
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* Diagnostics never establish ownership. */ }
    }
  }
}
