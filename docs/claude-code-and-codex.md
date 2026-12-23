# Claude Code and Codex

How their sessions join, and how messages reach them.

Claude Code and Codex sessions can join Parley too, in their terminals and in their desktop apps (Claude Desktop's Code tab, Codex in the ChatGPT app), which share the terminals' configuration. The simplest way is the plugin, installed from this repository:

```bash
# Claude Code (terminal or Claude Desktop's Code tab)
claude plugin marketplace add Scott-Meyer/pi-parley
claude plugin install parley@pi-parley

# Codex (terminal, ChatGPT app)
codex plugin marketplace add Scott-Meyer/pi-parley
codex plugin add parley@pi-parley
```

Then start a new session. Codex asks you to trust the plugin's hooks once (it asks again after an update); trust the four that run `parley.mjs … hook`. A Codex plugin installed while Codex's background app server is running takes effect when that server restarts (`codex app-server daemon restart`, or a reboot). The first time Codex uses the tool it asks for approval; "Always allow" keeps it from asking again. Only Node.js needs to be installed.

Alternatively, with Parley installed from npm, `connect` sets it up through the hosts' own configuration instead of a plugin. In Codex that also passes the session's FlightDeck and herdr names through and skips the approval prompt:

```bash
npm install -g pi-parley
parley connect claude      # or: parley connect codex
```

`connect` registers Parley's MCP server with the host and adds four hooks marked `_parley`, next to any you (or FlightDeck) already have; the files are backed up to `*.before-parley`, and `parley disconnect claude|codex` removes exactly Parley's parts. Codex asks you to trust new hooks once: run `/hooks` in Codex and trust the four that run `parley.mjs hook`. New sessions then appear in Parley like any Pi session (in a FlightDeck tab, as `workspace:tab`; elsewhere `folder:claude` or `folder:codex`), with the same `parley` tool, references, receipts and links.

Inside, it's the same Parley extension a Pi session runs, on a small stand-in for Pi's extension API. What differs per host is how a message reaches an agent that isn't calling the tool:

| Host | An idle session | A busy one |
|------|-----------------|------------|
| Claude Code | woken through Claude's own cross-session inbox (the one its SendMessage uses) | the same; hooks hand over anything the inbox didn't take |
| Codex | woken with `codex queue`; a brand-new session can't be woken until its first prompt, so a message waits for it | handed over when the turn ends (`Stop` hook) or with the next prompt |

Claude's inbox is internal to Claude Code and may change between releases; Claude Code's official equivalent, [channels](https://code.claude.com/docs/en/channels), is in research preview and limited to allowlisted plugins. Claude Desktop's chat and Cowork modes don't read Claude Code's configuration and don't get Parley.
