# Other computers

How Parley links computers over SSH.

Parley links this computer with the others you work on over SSH, so their sessions show up here and yours show up there. It uses your own `ssh`: nothing is installed or opened on the network. The other computer needs Parley in any of its agent apps, and it has to have run there once.

Interactive Pi sessions look for computers to link by default, except in FlightDeck tabs (FlightDeck links those itself). Headless runs, scripts and test runners don't. Claude Code and Codex sessions don't go looking either, but their agents can link a computer when asked, and once two computers are linked their sessions are reachable like any other.

**To stop:** `/parley link off` stops looking for new computers. Ones already linked are remembered and stay linked, also after your own ssh session ends; `/parley link remove <host>` unlinks one. `"linkByDefault": false` in `config.json` turns the default off.

```
/parley link on                 # link computers this one already has ssh connections to (the default)
/parley link off                # stop looking for new ones; linked ones stay linked
/parley link add build-vm       # or name one, as you'd type it after ssh
/parley link                    # what's linked, and why anything isn't
/parley link recheck [host]     # check again now, e.g. after starting Pi there
/parley link remove build-vm    # stop linking it, and don't find it again
```

`/parley` completes as you type, through the verbs and then the hosts in your ssh config. `/intercom` is the same command, for people coming from pi-intercom.

An agent can link a computer too, by ssh alias or `user@host`, with `-p`, `-l`, `-i`, `-J`, `-4` or `-6`. Other ssh settings can run commands on this computer, so they are yours to give: under an alias in `~/.ssh/config`, or with `/parley link add`.

With discovery on, Parley notices the computers you're already connected to (a terminal running `ssh build-vm`, an editor's remote mode, the machines saved in [herdr](https://herdr.dev)) and links the ones that have Parley. You get a notification, "Parley linked build-vm"; the model is told nothing. Linked computers are remembered and kept linked, retrying when they're asleep or unreachable. Tools that use ssh as a pipe, such as git, rsync and scp, are left alone, as are port forwards and other one-off options; only the options that say where and as whom are repeated.

Sessions on this computer keep their own names. Sessions elsewhere carry their computer's label: `build-vm:pi-parley:Ellis`. Every computer is linked with every other one, through this one where needed, and every computer is "this computer" to itself; none is the main one.

A computer has to be reachable without a prompt: if `ssh build-vm` asks for a password or a host-key decision, Parley says so instead of asking. It links the sessions FlightDeck and other applications haven't put in a scope of their own (`PI_PARLEY_SCOPE_ID`); those applications link their scopes themselves, alongside.

Each computer runs one small link keeper while sessions that use links are open there. It holds the links, shares one SSH connection per computer, and stops shortly after the last session ends. Its state lives in `parley/links.json`, its log in `parley/link.log`.
