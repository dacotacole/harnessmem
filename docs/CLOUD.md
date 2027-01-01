[← harnessmem](../README.md)

# Cloud sessions

A session that runs in a harness's cloud is on someone else's machine. It has the project's repository and nothing from your computer: no hooks, no `~/.harnessmem`, none of the private notes above. To give cloud sessions those notes, switch the project on:

```console
$ harnessmem project cloud on
Your general preferences are not included: add `--with-preferences` to give cloud sessions how you like to work, too. They are never sent to a repository that may be public.
This project (api)
  → updated AGENTS.md (pointer to the notes branch, AGENTS.md)
  → updated CLAUDE.md (pointer to the notes branch, Claude Code)
  → published 2 notes to the `harnessmem-notes` branch (for cloud sessions)
  AGENTS.md, CLAUDE.md: shared through this repository, so only the pointer to the notes branch is written there. `harnessmem project on` lets harnessmem write memories here.

Private notes about api are on the `harnessmem-notes` branch of its repository, where cloud sessions can read them. Anyone with access to the repository can read that branch. Keep a note off it with `harnessmem cloud hide <id>`.
The pointer line was added to AGENTS.md and CLAUDE.md (inside the harnessmem block). Commit that change the way you normally do, so cloud sessions see it.
```

- **A side branch of the same repository.** The notes go to a `harnessmem-notes` branch with its own history: an `INDEX.md` with one line per note (the newest 150; older ones move to `OLDER.md`), and a file per longer note. Your default branch, your working tree and your current branch are not touched, and nothing is installed in the cloud.
- **One pointer line.** The repository's existing `AGENTS.md` and `CLAUDE.md` get a single line, inside the harnessmem block, telling any agent how to read the index with plain git (`git fetch origin harnessmem-notes && git show FETCH_HEAD:INDEX.md`). Commit that change the way you normally do. A repository with neither file gets no pointer, and `project cloud on` says so: create one, and the next sync adds the line. The pointer never names a branch that holds code.
- **Two-way.** The branch's `README.md` tells a cloud agent how to leave a note in `inbox/`. Your next local sync imports it through the same checks as everything else (a note that reads like an instruction to an agent, or that carries a link or a command to run, is held for you), then tells your local agents too.
- **Only private notes, and your general preferences only if you ask.** What the repository's own files already say is not repeated. A cloud session cannot see your machine, so by default it does not see how you like to work either; `harnessmem project cloud on --with-preferences` also publishes your general rules, as `PREFERENCES.md`. harnessmem asks the remote, with no credentials, whether anyone could read the repository: for a public one, or one it cannot get an answer about, it holds them back and says why on every sync (`--even-if-public` overrides). The check is repeated at most once a day, so a repository made public later stops receiving them. `harnessmem project` shows whether preferences are included.
- **Not what Codex or Grok wrote for itself.** What comes from their own memories is never published, `--with-preferences` or not: it can hold an account of a whole session, in words you never chose.
- **Per note.** `harnessmem cloud hide <id>` keeps one note off the branch, and `harnessmem cloud show <id>` lets it back on.
- **The branch's name** is `harnessmem-notes` unless `"cloud_branch"` in `~/.harnessmem/config.json` names another. harnessmem refuses a branch that holds code, or one on the remote that is not a notes branch.

Know what this means before switching it on:

- Anyone who can read the repository can read that branch, and the notes become part of the repository's git history. Hiding a note later removes it from the branch's current files, not from that history.
- Credentials are redacted, but other identifiers (a project id, a hostname) are not. If your project forbids committing those, hide the notes that contain them.
- A cloud agent reads the notes when it follows the pointer; it is not handed a briefing at the start, as a local session is.
- Leaving a note requires the cloud session to be allowed to push to that branch, which some products restrict.
- harnessmem pushes this branch without running the project's own git hooks, since they are meant for its code.
- Deploy platforms build every pushed branch, and this one holds no app. Where the project has a `vercel.json` or `netlify.toml`, the branch carries the same file telling the platform not to deploy it, and the commit message includes `[skip ci]`. For another service, add files to the branch with `cloud_files` in `~/.harnessmem/config.json`.

`harnessmem project cloud off` stops publishing and removes the pointer; a branch that was published stays on the remote until you delete it.
