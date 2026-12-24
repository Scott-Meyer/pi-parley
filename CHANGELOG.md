# Changelog

## 1.11.3 - 2026-12-23

- A question gets its answer back. Parley now ends a question with how to answer it: "They can't see this window. Answer with the parley tool: action reply, replyTo #1." Before, Codex woke and answered in its own window, and the session that asked kept waiting: in 16 tries in the terminal, no answer came back; with this line, all 24 did. Only questions carry it, and `"replyHint": false` leaves it out.
- The README opens with what Parley is for, for Pi, Claude Code and Codex alike. The reference moved to [docs/](https://github.com/Scott-Meyer/pi-parley/tree/main/docs).

## 1.11.2 - 2026-12-22

- `inboundTrigger` applies to Claude Code and Codex sessions. With `"never"` or `"replies"`, a message that may not wake a session waits for your next prompt there; before, it woke the session anyway. Answers the session asked for still wake it. The same goes for the safe setting Parley falls back to when `config.json` can't be read.
- `parley connect claude` and `parley connect codex` work from an npm install without Pi. The server they set up couldn't start (`Cannot find package 'typebox'`), so the session never joined and nothing said why. The plugin wasn't affected.

## 1.11.1 - 2026-12-22

- A message wakes a Codex chat in the ChatGPT app after its first turn. The app runs short hidden threads after each turn, and Parley took the latest one for the chat, so messages waited until the person's next prompt. Threads Codex doesn't keep are no longer taken for sessions.
- Two Codex chats opened in the same folder each settle on their own Parley server once they use the tool, whichever was prompted first. Before, one of them could be left without Parley.
- The `parley` tool says what it's for in words that fit any agent: telling or asking the person's other agent sessions and chats, in whichever app. It described itself as being for "other Pi sessions", and a Codex session asked to tell a chat in another app something didn't think to use it.

## 1.11.0 - 2026-12-22

- **Security:** an agent can no longer run commands on this computer through the tool's `link` action. It passed ssh settings on, including ones that run a command (`-o ProxyCommand=…`, or a config file given with `-F`), so an agent with no shell of its own could run one. It now takes an ssh alias or `user@host`, with `-p`, `-l`, `-i`, `-J`, `-4` or `-6`, and refuses anything else. `/parley link add`, which the person types, is unchanged. Update, then look at `/parley link`: a computer linked before the update keeps the settings it was saved with, so remove any you don't recognise.
- On macOS, the broker's process lock no longer needs the `fs-native-extensions` addon: `open(2)` takes the same lock. An application whose runtime only loads libraries signed by its own developer couldn't start a broker before. Earlier versions and this one keep each other out.
- A session on a computer that remembers links no longer brings down its process when the link keeper can't be started (no `node` on the PATH, or an application that doesn't ship it). `link` says why.
- `pi-parley/host`: a message `deliver` turns down after a while (a promise) is offered again while the session is busy, as one turned down at once already was. A refusal can say `retryAfterMs`, and Parley waits at least that long.
- `pi-parley/host`: when a session's history can't be saved, a message the host already took isn't offered again in that process, and the session says its history is incomplete. After a restart it can arrive once more: nothing on disk says it was taken.
- A parley call with a field the tool doesn't have is refused before anything is sent, and says which field was meant (`'text' (use 'message')`). Before, the field was dropped and the rest was sent, so a reply could go out without its answer.
- `pi-parley/host`: `messagingOnly: true` gives a session a tool that only messages: no `link`, `unlink` or project opening, and the session never starts or joins the link keeper.
- A Codex session joins from its first hook even when that hook and Parley's server start at the same moment. They could miss each other, and the session appeared only with its next hook.

## 1.10.0 - 2026-12-22

- Parley loads again on Oh My Pi 19 (19.2.1 removed the Pi TUI import it used). `/parley` uses OMP's built-in session picker and message input, and OMP draws its own transcript cards. Pi keeps its existing UI. (Thanks @amodig.)
- A pi-subagents child session never joins Parley: no tools, no connection, and it isn't listed. It belongs to the session that started it, and reaches it through pi-subagents. Parley no longer offers a `contact_supervisor` fallback there.
- Claude Code and Codex hooks reach their session's Parley server when `node` is a version manager's shim (Volta). The shim stays running between the host and Parley, so the server and the hooks each filed themselves under a different process and never met: Codex sessions in the ChatGPT app didn't appear until they called the tool, Claude sessions always looked idle, and a message that couldn't wake a session was never handed over at a turn boundary. Folders left by hosts that have exited are now removed.

## 1.9.1 - 2026-12-01

- The first message between two sessions is delivered on a long-running computer. Once the broker's record of who has talked to whom reached its size bound (it keeps each pair's last contact so it can tell a session its colleague compacted), every first message between two sessions failed: the sender read `E_DELIVERY_UNKNOWN` (`Client disconnected; delivery may have occurred`) with its name `awaiting broker confirmation`. Messages between sessions that had already talked were unaffected. Depending on timing the message was never delivered, or it was delivered but a reply to it failed with `E_REPLY_TARGET`. The broker now drops the oldest of those records to make room, and a record it can't keep after delivery no longer interrupts the sender. Restart the broker to pick this up.

## 1.9.0 - 2026-11-18

- `broadcast` can name its group: `to` is a pattern over references (`flightdeck:*`, `build-vm:*`, `*`), `cwd` a directory, `app` a pattern over where sessions live (`Pi*`). A group reaches the sessions it names on any computer; without one, a broadcast stays on this computer as before.
- A broadcast's recipients read that it went to a group, and which one as the sender named it (`Broadcast to "box:*", not to you alone`), so they don't take it as addressed to them alone. A linked computer that predates this still gets the message, just without that line.
- `list` and `list-cwd` rows show one line in Pi and Oh My Pi until opened (`✓ 30 other sessions · 14 on this computer, 16 on 4 linked computers · 3 working`); opening the row shows the full list. The model still reads the whole list. Parley rows in Oh My Pi now open with its expand toggle; they read only Pi's render context before.
- Parley never changes what Pi sends the model: its `context` handler only notes which of its messages the model is being sent, and returns nothing. Incoming messages, withdrawals and replies reach the conversation only through Pi (`sendMessage`) and tool results, so providers that cache prompts by prefix keep their cache. Before, a delivered message was relabelled `Parley history — … Status: …` from the next request on and again at every status change; `Originally sent:` appeared once a message was a minute old at render time; a message still in Pi's steering queue was shown early, then again where Pi recorded it; the history-write warning was appended to every request; and returning copies of unchanged messages made Pi move its mid-conversation system messages to the top. (Reported through pi-claude-bridge: 1 request in 20 re-sent a ~400k-token context.) Current status comes from `pending` and `read`; `Originally sent:` reflects the delay between sending and arrival; the history-write warning is one message.
- Parley tells Pi what it wants (`deliverAs: "steer"`, and `triggerTurn` when a message should wake the session) and Pi decides from its own state whether to steer it into a running turn, start one, or record it for the next. While Pi compacts or switches branches outside a run (`/compact`, `/tree`), Parley holds a message and hands it over once Pi is idle: Pi would otherwise start a run alongside the reorganization. Before, a message arriving then was recorded without waking the session. A delivery the host refused is offered again even while it's busy, since the host isn't holding it. With `inboundTrigger` set to `replies` or `never`, a message that shouldn't wake a busy session is no longer steered into its turn.
- A message Pi takes into a run after another (Pi takes one queued message per turn) joins the conversation being answered instead of replacing it, so a bare `reply` asks which rather than answering the later one.
- Text recorded by Parley versions before readable references, and the model's own older `parley` calls, are no longer rewritten for the model.
- `pi-parley/host`: `context()` returns the messages it's given, unchanged. A delivery the application refused is offered again until it's accepted; it is no longer added to the next model call.
- The README says what an application bundling `pi-parley/host` installs beside it: `typebox` and `@mariozechner/pi-tui`, which Pi supplies to its extensions. The packed-package check bundles it from a clean install with just those two.

## 1.8.0 - 2026-10-29

- `pi-parley/host` (new; its shape may still change in a minor release): Parley inside an application that isn't Pi, with many sessions in one process. Each session takes its identity only from the id the application gives it, can read its own environment instead of the process's, and can leave the process environment alone. Deliveries carry their kind and Parley's record of them, and count as shown only when the application accepts them; a refused one stays queued, is offered again with backoff, and reaches the next model call through `context()`. The application reports renames, models and compaction, and gets structured tool results. `configureParleyHost()` and `runBroker()` let a bundled application start the broker from its own file, with the lock addon at a path it chooses; `pi-parley/host/bundle-define` stamps in the build identity at bundle time.
- A hosted session's deliveries carry `display` (the colleague's words, and the message they answer) for showing to a person, and a bare `reply` answers the delivery the host most recently took, without `context()`. This also helps Claude Code and Codex sessions with several asks open.
- `pi-parley/host` ships type declarations (`dist/host/host.d.ts`, `hosts/bundle-define.d.mts`), so an application's type checking stops at Parley's boundary.
- The broker's logic moved to `broker/runtime.ts` (`runBroker`); `broker/broker.ts` is still the entry that starts it.

## 1.7.1 - 2026-10-29

- When a link between two merged computers gains a scope binding (FlightDeck adding the ordinary scope next to its own), sessions on the other computer keep their names and still answer to them. Before, every session there took a new identity: long-running sessions showed it as `name~2`, and the name they already knew reported the session as not connected. Merged brokers now agree on a link feature (`peer-roster-merged-v1`) and send each session once, under its own scope's binding. A name a session already knows follows the same remote session when a link carries it another way.
- `attachBrokers()` reports the link features the two brokers agreed on (`attachment.features`), so a controller can see per pair whether `peer-roster-merged-v1` is in effect.

## 1.7.0 - 2026-10-28

### Added

- A Claude Code and Codex plugin, installed from this repository (`claude plugin marketplace add Scott-Meyer/pi-parley`, `codex plugin marketplace add Scott-Meyer/pi-parley`). It's self-contained, so only Node.js is needed. Codex's pre-started spare servers never appear as sessions, and the server a session's tool calls come through takes it over.
- Claude Code and Codex sessions join Parley, in their terminals and desktop apps (Claude Desktop's Code tab, Codex in the ChatGPT app). `parley connect claude|codex` sets it up and `parley disconnect` removes it. Each runs the same Parley extension a Pi session does, inside an MCP server, so the `parley` tool, references, receipts, naming and links are the same. Idle Claude sessions are woken through Claude's own cross-session inbox and idle Codex sessions with `codex queue`; hooks hand over anything else at turn boundaries.

## 1.6.0 - 2026-10-26

### Added

- `/parley` completes as you type: on its own it lists everything it does (`sessions`, `link`, `id`, `alias`), then continues through `link` verbs and the computers in your ssh config or already linked.
- `/intercom` is the same command as `/parley`, for people coming from pi-intercom.

### Changed

- Linking computers is on by default in interactive sessions (not headless runs, scripts or test runners): a session links the computers this one has ssh connections to and tells the person when one is linked. FlightDeck tabs (FlightDeck links those) and subagents don't; `/parley link off` turns it off for this computer and `"linkByDefault": false` in `config.json` turns the default off. An unreadable config falls back to off.
- In a herdr pane, the session is named `<workspace>:<tab>` (or the pane's label) and follows herdr's renames; renaming the session renames the tab when its pane is the tab's only one, otherwise just the pane's label. Resumed sessions keep their name; subagents rename nothing. `"herdrNames": false` turns it off. Checked against herdr 0.9.5.
- With discovery on, the machines saved in herdr (`herdr machine list`) are linked too.
- In fullscreen mode, clicking a received message or a sent message's row opens it, and clicking again shuts it. A clicked message stays as you left it when Pi redraws.

## 1.5.0 - 2026-10-22

### Added

- Linking computers over SSH, without FlightDeck. `/parley link on` links the computers this one already has ssh connections to; `/parley link add <host>` names one; `recheck` and `remove` manage them. The parley tool's `link` and `unlink` actions do the same for models. Each computer runs a small link keeper while Pi sessions are open there, links every pair of computers like FlightDeck does, remembers linked computers, and notifies the person (not the model) when one is linked. It links sessions without a `PI_PARLEY_SCOPE_ID`; applications with their own scope keep linking it themselves.

- `scripts/omp-compat/link.sh` checks linking computers from an OMP session (checked with OMP 18.12.6).

### Changed

- The OMP ask/reply check accepts OMP 18.12 delivering the reply before the asker's next model call.
- Links carrying different local scopes to the same broker now sit side by side (`peer-links-by-scope-v1`), so two owners can link the same pair of computers for different sessions.
- An existing link is no longer replaced just because it is 10 seconds old. A newcomer for the same scopes is refused with `E_ALREADY_CONNECTED`, and the refusal checks the existing link (`peer-ping-v1`, or a roster resynchronization request for older peers); one that stays silent for 3 seconds is closed, so the retry gets in. Two owners can no longer knock each other's links off.
- An attach sends the initiator its start request at once instead of after the acceptor is prepared. A slow carrier to the acceptor no longer lets the initiator's broker close the silent connection.

### Fixed

- `inspectBroker` reports `E_BROKER_UNAVAILABLE`, not `E_BROKER_PROTOCOL`, when a carried stream ends before any response, as `ssh -W` and application tunnels do when no broker is running at the far end.
- `npm test` runs its files in an environment of their own, so running it from a Pi session or FlightDeck tab no longer joins the caller's Parley namespace. It also runs four files at a time (`PARLEY_TEST_CONCURRENCY` to change it); all at once, the broker-starting integration files starved each other and the suite never finished.

## 1.4.0 - 2026-09-30

### Added

- Parley runs in Oh My Pi (OMP 18.2.4). Detached `pi.on` calls are bound to their host, and Bun clients skip the native startup lock that crashed them; the Node broker still holds the ownership lock. `scripts/omp-compat/run.sh` checks a two-session ask and reply in OMP.
- Messages typed in the `/parley` composer carry `session_person` provenance, and readers see that the person at the sending session wrote them, not its agent. It's negotiated as `person-provenance-v1`. Older local receivers get the message without it, and federated peers receive text only.
- README section on when to use Parley vs Threadroom. The skill notes that questions for a person, and records meant to outlast the sessions, belong elsewhere.

### Changed

- Parley no longer shares anything about anyone's context. List rows drop context usage, presence stops publishing it (and brokers drop it from older clients and peers), and sessions no longer show `compacting`. Compaction notices shrink to one gentle note on the sender's own receipt, once, when a colleague they've talked to before has compacted since. Incoming messages never carry a note about the sender, and no note mentions context or numbers.
- A peer link that has been up for 10 seconds is replaced by a newly authorized link to the same origin instead of refusing it. After a remote broker or link controller restarts, the old link can linger on this side with nothing behind it, and that used to strand the peer until someone restarted the broker. Simultaneous attaches still resolve by preferred direction.
- A name that is the last part of exactly one visible session's name (`June` for `MistFall Windows:June`) reaches that session, and the result says so. When a name matches none or several, the result points at sessions it probably meant: the last part of a session name (`June` for `MistFall Windows:June`) or the persona leading a description. A `label` on a multi-target send no longer blocks the send; the messages go out and the result says the label wasn't applied.
- An unnamed session's own receipts and self-profile say `unnamed` rather than its runtime `session-<id>` alias. `/parley-id` still inserts the alias, because it's the contact other sessions can route to.
- Tool calls from models that fill every optional field now work. Empty strings and lists count as not given, `targets` may be empty, and a `targets` list that only repeats `to` means `to`. A send naming both `to` and `targets` goes to everyone named, each with its own outcome. Other actions ignore `targets` and say so, so filler there can't block a reply or an ask. `profile.description: null` no longer clears a focus; send a new description instead.
- Sessions on another computer are named with that computer's label first (`build-vm:pi-parley:Ellis`), and sessions on this computer keep their bare names. A same-named session on a different computer no longer collides as `name~2`.
- A message shown again from earlier in the conversation no longer says it is "not ... active conversation". It says it is not a new delivery and that its status is current, so unanswered requests still read as owed.
- Routing scope comes only from `PI_PARLEY_SCOPE_ID`. The temporary FlightDeck launch-context scope bridge is removed; FlightDeck now sets `PI_PARLEY_SCOPE_ID` itself.
- Everything a model reads or types now uses human-readable references: session names (`name~2` when a different session later takes a name already seen) and per-session message numbers (`#12`). Canonical session and message IDs, including `oqs1.`/`oqm1.` federation handles, stay on the wire and in `details`; tool inputs still accept them from programmatic callers.
- References are pinned and persisted: renames, reconnects, reloads, and name reuse never recycle one. Parley routes a pinned reference only to its exact identity. Absent local targets use the new negotiated `exact-identity-send-v1` broker mode (`SendOptions.exactIdentity`), which never falls back to name or prefix lookup; brokers without it refuse before sending with `E_EXACT_IDENTITY_UNSUPPORTED`. The broker's existing offline-mail rule (a unique same-name, same-directory live session may receive queued mail) is unchanged and is now reported when it applies; a same-named session is otherwise offered as a choice.
- A new `label` action and `label` parameter on `send`/`ask` give messages session-local names alongside their numbers.
- `/parley-id` inserts a readable contact by default; `/parley-id --id` keeps the stable canonical target.
- `sessionIdPrefixes` remains exported but is deprecated; model-facing text no longer uses ID prefixes.
- Automatic conversation context mentions elapsed or unreachable requests once and then counts them; `pending` and `status` stay complete.
- Collapsed tool rows, inline messages, and the session picker show the same references instead of 8-character ID prefixes.

## 1.3.0 - 2026-09-21

### Added

- A compiled `pi-parley/federation` facade for inspecting and attaching exact brokers from plain Node hosts.
- An explicit, runtime-idempotent `pi-parley/extension` entrypoint for application-owned Pi actor wrappers.
- A synchronous `resolvePresenceName` embedding policy covering session identity, compatibility renames, reconnects, and explicit advertised identity without publishing an unqualified fallback.

### Changed

- Federation attachment now keeps broker endpoints, TCP credentials, framing, and handshake details behind opaque rooted host capabilities.

## 1.2.0

### Added

- Targeted messaging and explicit asks/replies between Pi sessions, with independent outcomes for group sends.
- Delivery receipts that distinguish acceptance, offline queueing, known failure, and uncertain outcomes.
- Conversation journals for pending requests, received messages, controls, and interrupted delivery.
- Canonical session naming, concise focus labels, and live presence.
- Scoped child-session visibility and an optional supervisor channel.
- Durable compaction awareness for direct collaborators.
- Extension channels with capability discovery, ownership, and revisioned state.
- Experimental federation for remote discovery and direct text messaging.
- A session picker and message composer through `/parley` or Alt+M.
- OS-managed broker lifetime ownership, with safe concurrent startup and automatic crash recovery.
- Correlated cancellation acknowledgements and required current conversation capabilities.
- Broker health identity with a startup package/source snapshot.
- Unknown SDK context usage clears old presence estimates; notices identify the last reported sample.
- Retained model-context snapshots are historical, preserve arrival timing/disposition, and reconcile late host persistence without reviving answered requests.
- Optional authenticated loopback TCP on all supported platforms.
- Packed fresh-install checks and cross-platform ownership validation before automated publishing.
