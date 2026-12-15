[← harnessmem](../README.md)

# Sync between machines, including work and personal

A harness keeps its rules and what it has learned as files on one machine. They are not part of your account, so a second computer starts with none of them, whichever account you sign in with. Point the store at a **private** git repository and every sync pulls first and pushes afterwards:

```console
$ harnessmem remote git@github.com:you/agent-memory.git
```

What travels is deliberately limited:

| | Travels to your other machines |
|---|---|
| Your own preferences (user-level memory) | Yes |
| Notes about a project | No, unless you switch that project on |
| Usage counts, review statistics | Never |

So your work laptop and your personal one share how you like to work, while notes about an employer's code stay on the machine that learned them. To carry one project's notes across, run this inside it:

```console
$ harnessmem project sync on
```

`harnessmem project` shows the current settings, and `harnessmem project sync off` stops it. `"sync_projects": true` in `~/.harnessmem/config.json` lets every project's notes travel. `harnessmem remote` on its own shows which remote the store uses. The notes stop travelling, and no machine loses them: each keeps the copies it already has. What was already pushed stays in the remote's history; switching sync off does not remove it from there. The same goes for a [separate account's](ACCOUNTS.md) space when its `sync` is switched off.

Use an empty repository. `harnessmem remote` refuses one that already holds other files (a README or licence alone is fine), so a code or website repository given by mistake receives nothing and gives nothing.

- One memory per file, so two machines rarely touch the same file. Where both machines decided something different about one memory (forgot it and kept it, pinned it and set it to on demand), the newer decision wins, a forget is undone only by a decision made after it, and the sync says in one line what it kept. Settings changed on two machines are merged one by one; a setting changed on both takes the remote's value.
- A forget made on another machine cannot reach a line in this machine's own files. When a forgotten memory is still written in one, `harnessmem status` lists it under "Needs attention" with the command that deletes it there, and so does the next session start.
- A remote that does not answer within 15 seconds is left for that sync (4 seconds at a session start): the sync says so, works from the local copy, and pushes next time.
- A project is identified by its git remote, so the same repository on two machines shares one set of notes once switched on. A project with no `origin` remote cannot be switched on: it would carry only its folder's path, which no other machine shares.
- Credentials never go in: anything shaped like a key or token is redacted before a memory is stored.
- harnessmem cannot check that the repository is private. It holds what your agents remember about you, so make sure it is.
- Every user-level memory of your shared accounts travels. There is no way yet to keep a single preference on one machine only (a [separate account](ACCOUNTS.md) as a whole does stay).
