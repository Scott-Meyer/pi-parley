import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import extension, { registerParleyExtension } from "./extension.ts";
import {
  PARLEY_EXTENSION_REGISTRY_READY_EVENT,
  PARLEY_OUTBOX_REQUEST_EVENT,
  PARLEY_OUTBOX_RESULT_EVENT,
  type ParleyOutboxResult,
} from "./extension-api.ts";
import { createExtensionHarness } from "./test/extension-harness.ts";

for (const key of Object.keys(process.env)) {
  if ((key.startsWith("PI_PARLEY_") && !key.startsWith("PI_PARLEY_TEST_"))
    || key.startsWith("FLIGHTDECK_") || key === "PI_CODING_AGENT_DIR") {
    delete process.env[key];
  }
}

test("presence-name resolver failures do not crash session startup and suppress registration", async (t) => {
  for (const failure of [
    { name: "throw", resolver: () => { throw new Error("policy unavailable"); } },
    { name: "empty", resolver: () => "   " },
  ]) {
    await t.test(failure.name, async () => {
      const harness = createExtensionHarness("raw-name", { sessionId: `resolver-${failure.name}` });
      registerParleyExtension(harness.pi as never, { resolvePresenceName: failure.resolver });
      await harness.emitLifecycle("session_start");
      assert.equal(harness.pi.getSessionName(), "raw-name");
      await harness.emitLifecycle("session_shutdown");
    });
  }
});

test("presence-name policy cannot be attached after identity publication starts", async () => {
  const owner = createExtensionHarness("already-started", { sessionId: "already-started-session" });
  const lateWrapper = createExtensionHarness("late-wrapper");
  lateWrapper.pi.events = { on: owner.pi.events.on, emit: owner.pi.events.emit };
  registerParleyExtension(owner.pi as never);
  await owner.emitLifecycle("session_start");
  assert.throws(() => registerParleyExtension(lateWrapper.pi as never, {
    resolvePresenceName: (candidate) => `late:${candidate ?? "session"}`,
  }), /cannot be configured after identity publication has started/);
  assert.equal(lateWrapper.tools.length, 0);
  await owner.emitLifecycle("session_shutdown");
});

test("the packaged actor entry is explicit, runtime-idempotent, and re-arms after shutdown", async () => {
  assert.strictEqual(extension, registerParleyExtension);
  const agentDir = mkdtempSync(path.join(tmpdir(), "pl-extension-entry-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const required = createExtensionHarness("flightdeck-required");
  const failed = createExtensionHarness("failed-wrapper");
  const ambient = createExtensionHarness("ambient-package");
  const conflicting = createExtensionHarness("conflicting-wrapper");
  // Pi creates one ExtensionAPI facade per extension path, all forwarding to
  // one synchronous runtime event bus.
  failed.pi.events = ambient.pi.events = conflicting.pi.events = {
    on: required.pi.events.on,
    emit: required.pi.events.emit,
  };
  assert.notStrictEqual(ambient.pi.events, required.pi.events);
  let registryReadyCount = 0;
  const outboxResults: ParleyOutboxResult[] = [];
  required.pi.events.on(PARLEY_EXTENSION_REGISTRY_READY_EVENT, () => { registryReadyCount += 1; });
  required.pi.events.on(PARLEY_OUTBOX_RESULT_EVENT, (payload) => outboxResults.push(payload as ParleyOutboxResult));
  const emitOutboxRequest = (requestId: string) => required.pi.events.emit(PARLEY_OUTBOX_REQUEST_EVENT, {
    version: 1,
    requestId,
    extensionId: "registration-rollback-test",
    extensionName: "Registration rollback test",
    to: "nobody",
    message: "Must have exactly one owner.",
  });
  const settleImmediateWork = () => new Promise<void>((resolve) => setImmediate(resolve));

  try {
    failed.pi.registerMessageRenderer = () => {
      throw new Error("injected registration failure");
    };
    assert.throws(() => registerParleyExtension(failed.pi as never), /injected registration failure/);
    assert.equal(registryReadyCount, 0, "a discarded registration is never advertised as ready");
    emitOutboxRequest("after-failed-registration");
    await settleImmediateWork();
    assert.deepEqual(outboxResults, [], "a discarded registration leaves no shared outbox handler");

    const requiredResolver = (candidate: string | undefined) => `embedded:${candidate ?? "session"}`;
    registerParleyExtension(required.pi as never, { resolvePresenceName: requiredResolver });
    assert.equal(registryReadyCount, 1);
    emitOutboxRequest("after-recovered-registration");
    await settleImmediateWork();
    assert.equal(outboxResults.length, 1, "only the recovered owner answers an outbox request");
    assert.equal(outboxResults[0]?.code, "session_unavailable");
    const requiredToolCount = required.tools.length;
    const requiredCommandCount = required.commands.size;
    const requiredShortcutCount = required.shortcuts.size;
    assert.ok(required.tools.some((tool) => tool.name === "parley"));
    assert.ok(required.commands.has("parley"));

    registerParleyExtension(ambient.pi as never);
    assert.equal(ambient.tools.length, 0, "an ambient physical copy cannot register a second client/tool set");
    assert.equal(ambient.commands.size, 0);
    assert.equal(ambient.shortcuts.size, 0);
    assert.equal(required.tools.length, requiredToolCount);
    assert.equal(required.commands.size, requiredCommandCount);
    assert.equal(required.shortcuts.size, requiredShortcutCount);

    assert.throws(() => registerParleyExtension(conflicting.pi as never, {
      resolvePresenceName: (candidate) => `other:${candidate ?? "session"}`,
    }), /already configured/);
    assert.equal(conflicting.tools.length, 0, "a rejected configuration remains claimed instead of installing a duplicate actor");

    await required.emitLifecycle("session_shutdown", { reason: "reload" });
    registerParleyExtension(ambient.pi as never);
    assert.ok(ambient.tools.some((tool) => tool.name === "parley"), "a fresh runtime can bind after joined shutdown");
    assert.ok(ambient.commands.has("parley"));

    registerParleyExtension(required.pi as never);
    assert.equal(required.tools.length, requiredToolCount, "the replacement owner excludes the stale physical copy");
    assert.equal(required.commands.size, requiredCommandCount);
    assert.equal(required.shortcuts.size, requiredShortcutCount);
    await ambient.emitLifecycle("session_shutdown", { reason: "quit" });
  } finally {
    delete process.env.PI_CODING_AGENT_DIR;
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("a pi-subagents child session never joins Parley: no tools, no presence", async () => {
  for (const [key, value] of [["PI_SUBAGENT_CHILD", "1"], ["PI_SUBAGENT_CHILD_AGENT", "worker"]] as const) {
    const previous = process.env[key];
    process.env[key] = value;
    try {
      const harness = createExtensionHarness("subagent-child", { sessionId: `subagent-child-${key}` });
      extension(harness.pi as never);
      assert.equal(harness.tools.length, 0, `${key}=${value} must register no Parley tools`);
      await harness.emitLifecycle("session_start");
      await harness.emitLifecycle("session_shutdown");
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }
});
