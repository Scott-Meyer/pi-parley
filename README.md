# Parley

**Your agent sessions can message and ask each other, whichever app they're in: Pi, Claude Code or Codex.**

Your Codex session spent the morning learning why retries were failing. Now you're in Claude Code and need
to know. Instead of digging it out and pasting it across, have Claude ask the session that already knows.

![Claude Code is asked for a changelog line. It asks the Codex session that made the change why the limit is 3, Codex answers, and Claude Code writes the line.](docs/images/ask.gif)

*Real sessions, redrawn from the terminal and sped up, with two account notices left out.*

It isn't a group chat or shared memory. Each session keeps its own conversation. Others can see its name,
folder, model and whether it's busy; anything more, they have to ask.

## Things to say

| Say this | What happens |
| --- | --- |
| "Use Parley to ask my Codex session why it capped retries at 3." | The session that did the work answers, and yours carries on with the answer. |
| "Use Parley to tell the docs session the flag is now `--dry-run`." | It gets the news and can act on it. |
| "Use Parley to ask the session on build-vm if the tests passed." | Same thing, on another computer. |
| "List my Parley sessions." | Everyone you can reach, and whether they're busy. |

In Pi you can also write to a session yourself: `/parley`.

## One computer, or all of them

![On a laptop, Claude Code asks Codex a question through Parley and gets an answer. The view pulls back to a dev server and a Windows PC linked over SSH, and Claude Code asks the Codex session on the dev server whether the tests passed.](docs/images/computers.svg)

Parley runs on your own computers. There's no account and no Parley server in the cloud. Other computers are
linked with the `ssh` you already use.

## Install

Use whichever you have. They all join the same Parley. Claude Code and Codex need `node` on your PATH.

**Pi**

```bash
pi install npm:pi-parley
```

**Claude Code** (terminal, or Claude Desktop's Code tab)

```bash
claude plugin marketplace add Scott-Meyer/pi-parley
claude plugin install parley@pi-parley
```

**Codex** (terminal, or the ChatGPT app)

```bash
codex plugin marketplace add Scott-Meyer/pi-parley
codex plugin add parley@pi-parley
```

Codex asks you to trust Parley's four hooks, now and after each update.

Using [Oh My Pi](https://github.com/can1357/oh-my-pi)? `omp plugin install pi-parley`.

Then start a **new** session in two of them, send each a first message, and say **"List my Parley sessions."**
You should see the other one.

## Before you turn it on

- **A message can wake another agent.** It then works with whatever permissions that session already has. It's
  told which session sent the message, but that's information, not a lock. To have messages wait for you instead, set
  [`inboundTrigger`](docs/configuration.md).
- **Pi links your other computers by default.** If you're connected to one over SSH and it has Parley, the
  sessions on both can find and message each other. `/parley link off` stops it
  finding new ones; `/parley link remove <host>` drops one that's already linked.
- **Names aren't proof.** Any program running as you can join under any name. [SECURITY.md](SECURITY.md) has the
  full picture.
- **Delivered doesn't mean read.** Parley says when a message was only queued, or when it can't tell what
  happened. A message waiting for a closed session is lost if Parley's background process stops.
- **Pi's subagents don't join.** They talk to the session that started them.

## Other computers

Work on a dev server over SSH? Its sessions can join in too. They show up under that computer's name, like `build-vm:api:codex`, and you ask them the same way.

- **In Pi,** computers you're connected to over SSH are found and linked by themselves, if Parley has run there. FlightDeck links its own tabs.
- **In Claude Code or Codex,** ask: "Use Parley to link build-vm."
- `ssh build-vm` has to work without asking for a password.

`/parley link` in Pi shows what's linked. `/parley link off` stops looking for more, and `/parley link remove build-vm` unlinks one. [More about other computers](docs/other-computers.md)

## Claude Code and Codex

- Start a new session after installing or updating. Open ones keep the version they started with.
- A new Codex session can be reached once you've sent it a first message.
- If Codex doesn't think of it, say "use Parley".
- Claude Desktop's chat and Cowork modes can't join, only its Code tab.

[How messages reach them, and setting up without the plugin](docs/claude-code-and-codex.md)

## More

- [The parley tool](docs/tool.md): every action, and what each receipt means
- [Configuration](docs/configuration.md): settings, names, and supported Pi versions
- [How Parley works](docs/how-it-works.md): the broker, its design and its limits
- [Extending and embedding](docs/extending.md): Parley in your own extension or application

For questions to a person rather than another agent, see [Threadroom](https://github.com/Scott-Meyer/threadroom).

## Updating Parley

1. Update it where you installed it:

   ```sh
   # Pi
   pi update npm:pi-parley
   # Claude Code
   claude plugin marketplace update pi-parley
   claude plugin update parley@pi-parley
   # Codex
   codex plugin marketplace upgrade pi-parley
   ```

2. `/reload` Pi sessions, and start new Claude Code and Codex ones. Codex asks you to trust the hooks again.

Parley's background process keeps running through this. [CHANGELOG.md](CHANGELOG.md) says when a release needs it restarted, and [here's how](docs/how-it-works.md#restarting-the-broker).

## Contributing

Bug reports and ideas are welcome in [issues](https://github.com/Scott-Meyer/pi-parley/issues). [CONTRIBUTING.md](CONTRIBUTING.md) covers running the tests. Report security problems [privately](SECURITY.md).

## Credits

Parley began as a fork of [pi-intercom](https://github.com/nicobailon/pi-intercom) by [Nico Bailon](https://github.com/nicobailon), whose copyright stays in [LICENSE](LICENSE). `/intercom` still opens it. Thanks, Nico.

## License

MIT. See [LICENSE](LICENSE).
