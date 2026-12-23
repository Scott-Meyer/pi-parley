# The parley tool

What an agent can do with Parley, and what each result means.

## Conversations

`send` shares information; `ask` requests an answer; `reply` communicates back to the colleague. Questions can wait for an answer in the tool call or receive it later while work continues. A notification stays a notification even when another question is pending, and colleagues can consult each other without closing the original question.

Messages carry the sender, the text, and related conversation context. Receipts include the message reference and observed delivery state. Endpoint acceptance, a colleague's answer, and completed work are different events. Unknown delivery may mean the message arrived but its acknowledgement did not.

A message the person typed in the `/parley` composer is labelled as written by the person at the sending session, not its agent. The label is the sending session's own claim. It reaches local readers that understand it. Older local readers get the plain message, and remote peers currently receive text only.

### References

Models, like people, work with names. Everything a model reads or types names a session by its name and a message by a local number (`#12`). A session on this computer is named as-is (`pi-parley:Ellis`). A session on another computer carries that computer's label first (`build-vm:pi-parley:Ellis`), so the same name on two machines never collides. Canonical session and message IDs, including origin-qualified federation handles, stay on the wire and in result `details`, and parley translates in both directions.

A reference stays attached to what it first named. It is never recycled, whether through a rename, a reconnect, a reload, or a different session later taking the same name. That newcomer gets `name~2` instead. Unnamed sessions appear as `unnamed`, `unnamed~2`, and hosts without a label as `remote-1`, never as ID fragments.

Parley routes a reference only to the identity it names, never back through a name or ID prefix that could match someone else. A live target is addressed by its exact endpoint. An absent local target uses the broker's exact-identity mode (`exact-identity-send-v1`), which looks up only that identity's disconnected entry. A broker that predates the mode refuses before anything is sent (`E_EXACT_IDENTITY_UNSUPPORTED`) rather than falling back to a looser lookup. Federated targets are already addressed exactly. Delivery to an absent session still follows the broker's offline-mail rule: queued mail may be handed to the one live session using the same name in the same directory, as it always has. When that happens the result says so. When a session you address is unreachable and another session uses its name, the result names that session as a choice and, if your message was queued, tells you how to withdraw it. An unknown outcome is reported as unknown. A project launch that chooses a new session says it was a project launch.

Message numbers are local to a session, so your `#12` is not your colleague's `#12`. Threading still crosses the wire exactly, through `replyTo`. A message can also carry local labels: `label` names an existing message (sent or received), and `label` on `send` or `ask` names the new one. Labels appear next to the number (`#12 · review`) and work wherever a message reference does.

An earlier request whose reply window has elapsed, or whose sender is currently unreachable, is mentioned once in automatic conversation context and then only counted. `pending` and `status` always list everything. Waiting is not settlement: a request absent from a flapping roster is unreachable, not ended.

Incoming content can wake an idle session or join a busy session's next model turn, including headless sessions. Attachment names label inline text snapshots, not files created in the receiving workspace.

### Retained context

Action results include a small view of pending conversations. `pending`, `status`, and `read` expose unanswered requests, outgoing questions, and retained message text. Session history supports reload/resume recovery, including interrupted delivery; it is not a promise of exactly-once processing.

The local wait normally ends after ten minutes (`PI_PARLEY_ASK_TIMEOUT_MS`), but that does not withdraw the question. Cancellation removes undelivered mail or communicates withdrawal; work already performed remains unchanged.

Local history and broker routing have different lifetimes. Thread relationships survive endpoint reconnects but remain bounded broker memory (up to one hour and 4,096 recent relationships). Offline mail lasts up to 24 hours while the broker remains running. Neither survives a broker restart. A locally retained message may therefore remain readable after its thread is no longer authorized.

## Tool Reference

### parley

| Parameter | Type | Description |
|-----------|------|-------------|
| `action` | string | `"list"`, `"list-cwd"`, `"send"`, `"broadcast"`, `"ask"`, `"reply"`, `"pending"`, `"read"`, `"status"`, `"cancel"`, `"rename"`, `"label"`, `"link"`, or `"unlink"` |
| `to` | string | One session reference, as shown by `list`, receipts, or messages. Without `cwd`, send/ask resolve it within the visible roster. With `cwd`, send/ask require the target to be in that directory. Also narrows reply. |
| `targets` | string[] | For `send`, 1–32 session references. Each recipient gets an independent message and delivery outcome. With `to` as well, everyone named is included. Cannot be combined with cwd targeting, or conversation-specific reply/retry/supersede fields. |
| `message` | string | Message text (for send/broadcast/ask/reply) |
| `attachments` | array | Inline text snapshots: `{ type: "file" \| "snippet" \| "context", name, content, language? }`. No files are created at the destination. |
| `replyTo` | string | Message reference (like `#12`) for conversation threading. `reply` explicitly answers; a threaded `send` remains a notification. |
| `messageId` | string | Message reference for `cancel`, retained-message `read`, or `label` |
| `label` | string | A one-word local name for a message. With `label`, names `messageId`; with `send`/`ask`, names the new message. |
| `supersedes` | string | Optional reference of an earlier send/ask that this one explicitly replaces |
| `retryOf` | string | Optional reference of an earlier send/ask that this one explicitly retries |
| `cwd` | string | Working directory filter for `list-cwd`, and for `broadcast` only sessions in that directory. For send/ask, scopes target lookup to that directory; without `to`, selects the sole live peer there. |
| `app` | string | For `broadcast`, only sessions living in matching apps, as `list` shows them: `Pi*`, `Claude*`, `Codex*` |
| `blocking` | boolean | For `ask`, `true` waits for the answer (default); `false` returns the initial delivery outcome and receives the answer later in the conversation |
| `openProjectPaneIfMissing` | boolean | For `send`/`ask` with `cwd`, launch Pi in that project through a registered generic project launcher when no matching live session exists |
| `focus` | boolean | For `openProjectPaneIfMissing`, focus the new terminal when the launcher supports it. Defaults to true |
| `name` | string | Canonical self-name for `rename` |
| `host` | string | For `link`/`unlink`, another computer: an ssh alias or `user@host`, optionally with `-p`, `-l`, `-i`, `-J`, `-4` or `-6` |
| `recheck` | boolean | For `link`, check again now |
| `discover` | boolean | For `link`, turn finding computers automatically on or off |
| `profile` | object | Optional self-profile update: `{ name?, description? }`; empty or `null` fields are ignored |

A call with a field that isn't listed here is refused before anything is sent, and the answer names the field that was meant.

### parley actions

**`list` / `list-cwd`** — Returns the current session and visible connected peers by reference, with directory, focus, model, and activity. `list-cwd` filters by directory. Activity follows Pi lifecycle events: `idle`, `thinking`, or `tool:<name>`. Presence changes do not wake peers. Federation rows indicate their remote capabilities.

**`send`** — Sends to one `to` or independently to 1–32 explicit `targets`. Duplicate aliases for one live endpoint deliver once; partial failures do not roll back successes. Group sends reject `replyTo`, `supersedes`, and `retryOf`. A singular send can carry thread context, but never infers or completes an ask's answer. `confirmSend` can require one UI approval before ordinary delivery; group approval pins the resolved endpoints so an alias cannot silently rebind afterward.

**`broadcast`** — Sends independent messages to the current snapshot of visible live peers, excluding the sender. By default that's every one on this computer. A group can name its reach instead, on any computer: `to` is a pattern over references where `*` matches anything (`flightdeck:*` for a workspace here, `build-vm:*` for everyone on that computer, `*` for everyone visible), `cwd` keeps sessions in one directory, and `app` is a pattern over where sessions live (`Pi*`, `Claude*`). They combine. Scope still applies. It never queues for disconnected sessions, and rejects `targets` and thread fields. Recipients on other computers receive it as a direct message, which is what cross-computer links carry.

**`ask`** — Sends a question to a connected local recipient or a negotiated remote conversation endpoint. It waits for the explicit answer by default, or returns the initial delivery outcome with `blocking: false`. Asynchronous answers enter the conversation later, including while a headless caller works. Offline asks fail rather than entering a mailbox. Timeout and cancellation are separate outcomes.

**`reply`** — Explicitly answers a pending ask or threads a response to an ordinary message. It uses the active parley context, otherwise the sole pending ask; `to` can select a sender and exact `replyTo` can select a retained message. Ambiguity returns candidate context rather than guessing. A clarification `ask` does not complete the original question.

**`pending` / `read`** — `pending` shows every unanswered request, with message references and reply-window state. `read` returns one retained incoming message's full text and attachment snapshots by `messageId`; it is not an archive search or remote-file read.

**`label`** — Gives a message a session-local name, like `review`, usable anywhere a message reference is. Labels persist with the session and never replace the message's number.

**`cancel`** — Operates on a message this session previously sent. It distinguishes offline removal, known nondelivery, and withdrawal requested from a live recipient. Unknown outcomes remain unknown. A visible withdrawal or supersession notice does not erase earlier messages or undo work.

**`status`** — Reports connectivity, the current session's reference, visible connected-session count, and locally tracked outstanding questions, including requests whose local wait has ended. Local age is not an authoritative broker completion signal.

**`rename`** — `rename` sets this session's canonical Pi name through `name`.

**`link` / `unlink`** — Links this computer with others over SSH (see [Other computers](other-computers.md)). `host` adds one and answers once it's linked or says why not; `recheck` checks one or all again; `discover` turns automatic linking on or off; with none of these it shows the links. `unlink` stops linking one computer and forgets it.

### Directory targeting and project launch

For `send`/`ask`, `to` alone resolves within the visible roster. `cwd` addresses a local directory: alone it selects the sole local peer there; with `to` it constrains lookup to that directory. `openProjectPaneIfMissing: true` enables a launch attempt when no matching peer exists.

Parley uses a generic launcher, not a built-in terminal manager. It selects a visible local session advertising `pi-parley/project-launch-v1`; otherwise it uses the configured `PI_PARLEY_PROJECT_LAUNCHER` (or config `projectLauncher`). With neither, no launch is attempted.

The provider API receives an ordinary parley message containing `{ type: "pi-parley/project-launch-request", root, command, focus }`. A configured command receives the raw root in `PI_PARLEY_PROJECT_ROOT`; a bare `{root}` placeholder is replaced with a shell-quoted path. There is no default command.

Results preserve separate observations: **launch request accepted or command started**, **new peer registration observed**, and **message accepted**. A later failure does not erase earlier stages. The v1 request carries no requested name or registration correlation: it observes a sole new local peer in the project, cannot prove that a particular launch created it, and reports ambiguity when several appear. Ending the registration wait does not cancel startup; repeating a launch can create another visible surface.

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `/parley` (or Alt+M) | Open session list overlay. On macOS, Alt+M needs the terminal's "Option as Meta" setting |
| ↑/↓ | Navigate session list |
| Enter | Select session / Send message |
| Escape | Cancel / Close overlay |
