# Configuration

Settings, names, and which versions of Pi work.

## Config

Create `~/.pi/agent/parley/config.json`:

```json
{
  "brokerCommand": "npx",
  "brokerArgs": ["--no-install", "tsx"],
  "confirmSend": false,
  "inboundTrigger": "always",
  "enabled": true,
  "replyHint": true,
  "status": "researching"
}
```

| Setting | Default | Description |
|---------|---------|-------------|
| `brokerCommand` | `"npx"` | Advanced trusted override for the broker executable. The default value is hardened internally to launch the resolved bundled `tsx` CLI through the current Node executable instead of resolving `npx` through `PATH`. |
| `brokerArgs` | `["--no-install", "tsx"]` | Advanced trusted arguments passed to custom `brokerCommand` before the broker script path |
| `confirmSend` | false | Show a confirmation dialog before ordinary sends from an interactive session with UI; caller-supplied `replyTo` skips it |
| `inboundTrigger` | `"always"` | Auto-trigger policy for unsolicited broker messages: `"always"`, `"replies"`, or `"never"`. Answers a session asked for and withdrawal notices are delivered either way. A message that may not wake a Claude Code or Codex session waits for your next prompt there (1.11.2 or later). |
| `enabled` | true | Enable/disable parley entirely |
| `linkByDefault` | true | Interactive sessions link computers this one has ssh connections to, unless `/parley link off` was used or the session is in a FlightDeck tab. See [Other computers](other-computers.md). `PI_PARLEY_LINK_BY_DEFAULT=0` overrides it for one process tree |
| `herdrNames` | true | In a herdr pane, keep the session's name and herdr's names in step |
| `replyHint` | true | Tell an agent that's asked something how to answer, and show the reply command under the message in Pi |
| `status` | — | Optional custom status suffix shown after the automatic lifecycle status, for example `thinking · researching` |

If `config.json` cannot be parsed or contains an invalid value, pi-parley logs the error and uses safe defaults: `inboundTrigger: "never"` and `confirmSend: true` until the config is fixed. Explicit requested-answer and control-notice delivery still applies. A valid explicit `enabled: false` remains respected even if another setting is invalid; outbox sends without a confirmation UI stay blocked.
Obsolete `toolVisibility` values are ignored; the generic `parley` tool remains stable in the active tool set for prompt-cache friendliness.

Custom broker commands are trusted local configuration: anyone who can edit this config can choose the executable used for future broker auto-spawns. For example, if you have Bun installed and want it to start the broker directly, use:

```json
{
  "brokerCommand": "bun",
  "brokerArgs": []
}
```

Pi Parley publishes live session status automatically. Sessions register as `idle`, switch to `thinking` while the agent is running, and show `tool:<name>` during tool execution. This is passive roster presence and never wakes peer agents. If `status` is set in config, it is appended as context instead of replacing the lifecycle status.

Set `PI_PARLEY_SCOPE_ID` before starting Pi to opt a session into an opaque broker routing scope. The value is trimmed. Empty values are treated as unscoped. A scoped session can list, address by full ID, name, ID prefix, or cwd, receive presence and session lifecycle events, recover queued mailbox messages, and use extension-channel owner, publish, and state traffic only with sessions that registered the exact same scope. Scoped sessions and unscoped sessions do not cross this boundary. Existing unscoped behavior is unchanged when the variable is not set.

By default, runtime state and config live under `~/.pi/agent/parley`. If Pi is launched with `PI_CODING_AGENT_DIR`, pi-parley uses `$PI_CODING_AGENT_DIR/parley` instead, including `config.json`, broker PID/lock files, sockets, and launcher state.

## Identity and focus

`/alias` edits the current session's persisted Pi name; with no argument it opens an input in interactive mode. The `rename` tool action accepts `name` for the same canonical identity change. Neither renames another session. Send/ask call displays and delivery results include the sender identity used for that contact.

Any parley action accepts an optional `profile` with `name` and/or `description`. Descriptions are 5–9 word focus labels; a new one replaces the old. Empty or `null` fields are ignored, because some models fill every optional field with a placeholder, so a profile placeholder never clears anything. A profile name can fill an unnamed/generated identity or revise a profile-managed name, but cannot replace an explicit user or host name. Results distinguish the canonical Pi name, broker-confirmed parley identity, focus, and publication status. Focus is display metadata, not a routing or permission boundary.

## herdr

In a [herdr](https://herdr.dev) pane, a session is named after where it lives, `<workspace>:<tab>` (or the pane's own label when it has one), the way FlightDeck names its tabs' sessions. Renaming the workspace, tab or pane in herdr renames the session, and renaming the session (`/name`, `/alias`, the parley tool's `rename`) renames herdr's: the tab when the session's pane is the tab's only one, otherwise just that pane's label, so another pane's tab never changes under it. A resumed session keeps its name and herdr follows. `"herdrNames": false` in `config.json` turns this off.

## Pi compatibility

This package supports both Pi distributions:

- `@mariozechner/pi-coding-agent` 0.73.1
- `@earendil-works/pi-coding-agent` 0.80.3 or newer with a compatible sibling-package set; 0.80.3 is tested with `pi-agent-core`, `pi-ai`, and `pi-tui` pinned to 0.80.3, while 0.85.1 and the current 1.0.0 release are tested with their default resolution

On [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP, checked with 18.12.6, 19.2.1 and 19.8.9), install with `omp plugin install pi-parley`. The package selects an OMP-specific entry that uses the host's picker, message input and transcript cards instead of Pi's legacy UI components. `scripts/omp-compat/run.sh` starts two OMP sessions against a scripted model and checks that one can ask the other and get the reply; `scripts/omp-compat/link.sh` checks that an OMP session can link another computer over SSH and see its sessions. Under OMP's Bun runtime, clients skip the native startup lock, which crashes Bun; the broker itself always runs under Node and keeps the real ownership lock.

Installing pi-parley does not install or replace either coding-agent distribution or duplicate its host libraries. Pi, TUI, and TypeBox are optional peers supplied by the host; Runtime dependencies are `tsx`, used by the standalone broker, and `fs-native-extensions`, which supplies OS-managed file locks on Linux and Windows (macOS needs no addon). The native addon ships prebuilt binaries for macOS, Linux and Windows on x64/arm64; Linux requires kernel 3.15 or newer. The fork loader maps the upstream-compatible extension imports to its own host modules. Fork hosts publish name changes to extensions immediately; upstream 0.73.1 exposes the same core event only to RPC/TUI consumers, so pi-parley uses a one-second compatibility fallback there. `npm run test:host-compat` packs the extension and boots it under upstream 0.73.1, a coherent fork 0.80.3 dependency set, fork 0.85.1, and fork 1.0.0 without allowing one coding-agent distribution to pull in the other.

A session becomes parley-connected when all of these are true:
- the `pi-parley` extension is installed and loaded in that session
- `enabled` is not set to `false` in the parley config file, which defaults to `~/.pi/agent/parley/config.json`
- the session has started or reloaded after the extension was installed
- the local broker is running or can be auto-started

The session list shows connected sessions visible through the caller's routing scope, not every open Pi process. Remote rows identify their origin and negotiated support: text conversations, text sends only, or discovery only. Remote attachments and mailboxes are not supported; a broadcast reaches other computers only when it names a group.

If a session is unnamed, pi-parley exposes a collision-resistant runtime-only fallback alias like `session-1a2b3c4d-5e6f-7a8b` so other connected sessions can target it. That alias is not persisted as the Pi session title or treated as a reconnect identity, so `pi --resume` can keep showing the transcript snippet without allowing a different unnamed process to inherit queued mail.
