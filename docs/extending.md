# Extending and embedding Parley

For extensions that use Parley, and applications that build it in.

## Extension channels

Other Pi extensions can use parley's broker for bounded, non-conversational coordination. Extension-channel traffic never calls `pi.sendMessage()`, never enters a session transcript, and never starts an agent turn.

Register during `session_start` so parley includes the capability in its deferred broker registration:

```typescript
// Use @earendil-works/pi-coding-agent here when targeting that distribution.
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import {
  PARLEY_EXTENSION_REGISTER_EVENT,
  type ParleyExtensionChannel,
} from "pi-parley/extension-api.ts";

export default function (pi: ExtensionAPI) {
  let channel: ParleyExtensionChannel | undefined;

  pi.on("session_start", () => {
    pi.events.emit(PARLEY_EXTENSION_REGISTER_EVENT, {
      namespace: "example/v1",
      ownerEligible: true,
      onReady: (value: ParleyExtensionChannel) => { channel = value; },
      onEvent: (event: unknown) => { /* owner, state, peer, or payload event */ },
    });
  });
}
```

The broker:

- advertises `extension-bus-v1` through feature negotiation
- routes payloads only to sessions advertising the same namespace
- elects one owner per namespace and changes its epoch after socket replacement
- rejects stale owner-only writes
- stores at most 64 KiB of opaque, revisioned state per namespace

`channel.publish()` accepts payloads up to 16 KiB. A `capable` broadcast includes the sender, so consumers must not blindly republish messages they receive. `channel.commitState()` uses compare-and-swap against the last observed revision. Capabilities registered after the broker connection is established are synchronized without reconnecting. If the broker does not advertise extension-channel support, clients do not send extension operations.

### Extension outbox

Same-process extensions can request a user-visible parley send through the consent-aware outbox. Emit `parley:outbox-request` with a unique `requestId`; listen for `parley:outbox-result` and treat `sent`, `rejected`, `blocked`, and `failed` as terminal states. There is no fire-and-forget mode.

```typescript
import {
  PARLEY_OUTBOX_REQUEST_EVENT,
  PARLEY_OUTBOX_RESULT_EVENT,
  type ParleyOutboxResult,
} from "pi-parley/extension-api.ts";

pi.events.on(PARLEY_OUTBOX_RESULT_EVENT, (result: ParleyOutboxResult) => {
  if (result.requestId === "example-request-1") {
    // Handle the terminal result.
  }
});

pi.events.emit(PARLEY_OUTBOX_REQUEST_EVENT, {
  version: 1,
  requestId: "example-request-1",
  extensionId: "example-extension",
  extensionName: "Example Extension",
  to: "planner",
  message: "Build finished.",
});
```

`confirmSend` applies to outbox requests. If confirmation is required and no UI is available, the request fails closed with `confirmation_unavailable`. The outbox resolves the target through the current session's scoped parley client, so extensions cannot choose the sender, scope, or resolved target ID. Duplicate `requestId` values are rejected and do not deliver again. Receiver messages include structured `extension_outbox` provenance in message details and model-visible sender context.

### Embedded actor extension

Applications that must enroll every Pi actor can bundle the complete package and call the explicit Pi-only TypeScript entrypoint from their required extension wrapper:

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerParleyExtension } from "pi-parley/extension";

export default function applicationExtension(pi: ExtensionAPI) {
  registerApplicationStatus(pi);
  registerParleyExtension(pi, {
    resolvePresenceName(candidate) {
      return `application:${candidate ?? "session"}`;
    },
  });
}
```

The optional synchronous `resolvePresenceName(candidate, context)` policy controls every broker-visible name while leaving Parley unaware of the application's naming scheme. `candidate` is the canonical Pi session name or `undefined`; `context.kind` is `"session"` for initial connection, reconnect, compatibility-polled host renames, `/alias`, self rename, and ordinary presence updates. The trimmed nonempty result becomes the broker/client name. Keep the resolver deterministic and side-effect-free.

Call `registerParleyExtension()` once as the wrapper factory's final potentially throwing operation, not from `session_start`, and load the required wrapper before optional user packages. Register the application's own resources first and do not throw after Parley returns: older supported Pi hosts do not retract event subscriptions when an outer extension factory later fails. Registration is idempotent across physical copies that implement this v1 actor entrypoint in one Pi runtime; an ambient-first v1 owner accepts a later wrapper's resolver before its first identity publication, while conflicting or late configuration fails closed. Shutdown releases that runtime claim so reload and session replacement bind fresh handlers. An older ambient pi-parley release cannot participate in the claim protocol and must be updated or excluded before an application forces its bundled actor. The factory starts no process, socket, watcher, or timer. Session-scoped work starts from lifecycle events or the first operation and is joined by Parley's `session_shutdown` handler; the wrapper owns no Parley teardown.

Install the bundled tarball as the wrapper's private ordinary dependency rather than as another Pi package. The complete tarball and its production dependencies are required because the actor uses Parley's TypeScript extension, UI, client, broker, and spawn modules. Pi supplies the peer extension-runtime, TUI, and TypeBox modules. The application must set generic routing such as `PI_PARLEY_SCOPE_ID` before Pi loads extensions.

### Embedding Parley in another application

`pi-parley/host` runs Parley sessions inside an application that isn't Pi. It's new, and its shape may still change in a minor release while its first embedders settle it. It's how the Claude Code and Codex support works, and an application can use it directly. Each of the application's agent sessions gets a hosted session: the same Parley a Pi session has (the `parley` tool, references, receipts, history, names, links), joined under the id the application gives it. Many can share one process.

```typescript
import { configureParleyHost, createHostedSession, runBroker } from "pi-parley/host";

const session = await createHostedSession({
  cwd, defaultName: () => chat.title, app: () => "My App",
  stateFile: (id) => join(dataDir, `${id}.jsonl`),
  env: {}, publishSessionEnv: false,          // one of many sessions in this process
  deliver: (delivery) => chat.post(delivery), // returns { accepted: true } or { accepted: false, reason, retryAfterMs? }
  nameChanged: (name) => chat.rename(name),
});
await session.begin(chat.id);
```

- **Tool:** `session.tool` is the `parley` tool's name, description and JSON Schema, and `session.call(args, signal)` runs it, returning `{ text, isError, details }`.
- **Deliveries:** `deliver` gets each thing Parley would put in front of the model: `{ text, wake, during?, customType, details, display? }`. `text` is for the model; `display` is for a person, with the colleague's own words and a preview of the message they answer (`{ text, inReplyTo? }`). `wake` asks for a turn to start; `during` says how to place it in a running turn. It counts as shown only when the application accepts it, synchronously or through a promise. Until then the sender hears it's queued, and Parley offers it again with backoff. Other notices (compaction awareness, delivery expiry) are best effort: a refused one is dropped. Once the application has taken a delivery, a bare `reply` in that run answers it; taken while another is already being answered, it's one more candidate, so a bare reply asks which.
- **The model boundary:** optionally, `session.context(messages)` takes the messages about to go to the model, in Pi's shape, and returns them unchanged. Parley notes which of its deliveries the model is being sent, so a bare `reply` answers what the model has seen. Keep accepted deliveries as custom messages (`customType`, `details`) for this.
- **Lifecycle:** `setBusy(busy)` at turn start and end, `setName` when the person renames the session, `setModel`, `compaction("start" | "end" | "failed")`, and `stop()`. One live hosted session per id: stop the old one before a replacement begins with the same id. The replacement keeps the session's identity, names and history from `stateFile`.
- **Messaging only:** `messagingOnly: true` leaves linking computers and opening projects out of the tool, and the session never starts or joins the link keeper. Colleagues on computers something else has linked are still there.
- **Isolation:** a hosted session takes its identity only from `begin(id)`, never from `PI_PARLEY_STABLE_ID` or a configured `stableId`. With `env`, it reads its FlightDeck, herdr, scope and linking settings from that object instead of the process's. With `publishSessionEnv: false`, it never writes the process environment.
- **The broker:** sessions use the computer's broker, the same one Pi, Claude Code and Codex sessions use, and start it if none is running. An application that can't run Parley's broker script tells the process how to start one, with `configureParleyHost({ brokerLauncher: { command, args, env? }, startupLock?: false, lockAddon? })`, and runs it from its own entry with `runBroker()`. `lockAddon` is the path to `fs-native-extensions`' native `.node` binary, for a bundle that ships it alone.
- **Host libraries:** Parley leaves the libraries Pi supplies to its host, so an application bundling `pi-parley/host` installs the two it uses: `typebox` (`>=1.1.24 <2`) and `@mariozechner/pi-tui` (`>=0.73.1`). A hosted session never draws a terminal UI, but the extension it runs imports one.
- **Bundling:** a bundler can take `pi-parley/host` whole. `pi-parley/host/bundle-define` gives esbuild the `define` that stamps in the identity of the Parley sources being bundled: `define: parleyBundleDefine()`. Some bundled dependencies call `require()`, so an ESM bundle needs a `createRequire` banner.

### Broker federation facade

Cross-computer transport is caller-loaded and opt-in. Parley does not discover hosts, approve topology, import a transport provider, or reconnect links. The compiled `pi-parley/federation` entrypoint works in plain Node ESM without a TypeScript loader and keeps broker paths, endpoint credentials, control frames, origins, and handshake machinery behind one public boundary.

```typescript
import {
  inspectBroker,
  attachBrokers,
  type BrokerHostAccess,
  type ScopeBinding,
} from "pi-parley/federation";

const laptop = await inspectBroker(laptopAccess, { signal });
const server = await inspectBroker(serverAccess, { signal });

const laptopScopes: ScopeBinding[] = [{
  localScopeId: "team",
  localScopeAlias: "laptop",
  remoteScopeAlias: "server",
}];
const serverScopes: ScopeBinding[] = [{
  localScopeId: "team",
  localScopeAlias: "server",
  remoteScopeAlias: "laptop",
}];

const link = await attachBrokers({
  initiator: { broker: laptop, originLabel: "Laptop", scopeBindings: laptopScopes },
  acceptor: { broker: server, originLabel: "Server", scopeBindings: serverScopes },
  signal,
  timeoutMs: 10_000,
});

await link.close();
```

A `BrokerHostAccess` is rooted at one Pi agent directory. It offers bounded reads relative to that root and opens only exact host-local Unix sockets, named pipes, or loopback TCP endpoints requested by Parley. `createLocalBrokerAccess()` provides this capability for the current machine; remote-management applications can adapt their existing authenticated host streams. TCP state credentials never leave the facade in endpoints, handles, JSON, or errors.

Authority is reachability of a broker's local endpoint. Opt-in TCP brokers require their state credential, but Unix sockets and named pipes rely only on OS permissions. Whatever can open one can register sessions and prepare peer links. A carrier should give the controller a path to the remote broker. It should not publish a broker's socket as a port other processes can reach.

`inspectBroker()` returns a frozen, runtime-opaque handle containing the canonical Parley installation origin and an immutable live-scope snapshot. It owns no persistent stream. Inspection may mint the installation's first federation origin, so caller consent belongs before inspection. A TCP handle becomes stale after broker restart.

`attachBrokers()` validates both handles and independently supplied scope mappings before opening either endpoint. It opens both streams concurrently under one deadline, aborts a sibling acquisition after failure, joins late streams, and transfers ownership to the brokers only after both opens succeed. It never rediscovers, retries, reconnects, or replays. Readiness means both brokers accepted the handshake. The returned attachment has a non-rejecting `completion` and idempotent `close()`; both join admitted writes and owned stream cleanup. Sanitized `BrokerInspectionError` and `BrokerAttachmentError` codes contain no provider diagnostics, paths, credentials, or raw frames.
