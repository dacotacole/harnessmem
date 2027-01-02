[← harnessmem](../README.md)

# How it works

1. **Read.** harnessmem parses every harness's instruction and memory files into individual memories: one per bullet or paragraph. The same memory found in two places is stored once.
2. **Store.** Each memory is a small Markdown file under `~/.harnessmem/`, with where it came from in the frontmatter.
3. **Check.** Contradictions, broken references and injection-shaped text are held back for you to review. Everything else carries on.
4. **Write.** Each harness gets one marked block containing only what it does not already know, within a size budget. Your own text in those files is left as it is. The one exception is a line you agree to delete, in a [review](REVIEW.md), in the [checkup](COMMANDS.md#the-checkup) or with `--clean`.

```markdown
<!-- harnessmem:start (managed by harnessmem: use `harnessmem add` / `harnessmem forget`; edits here are overwritten) -->
## Shared memory

Noted elsewhere (in your other projects or coding agents, or by you) and synced here by harnessmem.

- Never force-push to main.
- The staging database is rag-staging, not rag-prod.
- Ask before deleting files.
- **Testing**: Run the e2e suite headless.

3 more memories are not loaded here: when a topic is not covered above, search `~/.harnessmem/user/INDEX.md`, then read the `<id>.md` it names.

1 memory is under review and not shown. Ask before assuming anything about: pnpm or npm.
<!-- harnessmem:end -->
```

There are two scopes: **you** (the user-level files that apply in every project) and **this project** (the files in the repository you run it from).

An out-of-date checkout does not feed old rules back in. If a guidance file here has been changed on the repository's main branch since this branch split off, and neither this branch's commits nor an uncommitted edit touched it, harnessmem reads the main branch's version of that file instead (as far as this clone has fetched it) and says so. The file on disk is left as it is.

What Claude Code notes about *you* while working in one project (your role, how you like to work) is about you, not that project, so it is shared as a preference in every project and with every agent. Notes about the project stay with the project. The preferences in Codex's own memories are shared the same way. `"promote_user_notes": false` in the config keeps both where they were written. Cloud sessions see them only with `harnessmem project cloud on --with-preferences`, and never what Codex wrote for itself. A project store from an older version is carried over note by note, with every decision you made about it.

A memory follows its source. Edit a rule in the file it came from and the old wording is withdrawn from every harness while the new wording takes its place; delete it there, or delete the whole file, and it is withdrawn. Deleting an agent's whole folder is another matter: see [leaving an agent](#leaving-an-agent). Only the machine and checkout that first imported a memory can withdraw it this way, so an older clone or a second computer never removes something it simply has not seen. A memory you pinned stays.

A git worktree is a branch's own checkout. The rules its files share with the default branch are synced as usual; what its branch changed, and files the default branch does not have, stay known to the agents in that worktree only, so a branch's experiment never reaches the main checkout. Only the main checkout withdraws a project's rules.

## Leaving an agent

Uninstalling an agent usually means deleting its folder (`rm -rf ~/.claude`, as [Claude Code's documentation](https://code.claude.com/docs/en/setup) has it). That says nothing about what it taught you, so nothing is withdrawn: its rules, and its notes about you and your projects, stay with your other agents. There is no command to run first. The next sync says how many memories it kept.

- It holds for every agent, and however the folder goes: deleted, emptied, renamed, or deleted and made again (Claude Code's desktop app and editor extensions do that). A sync that runs while the folder is being deleted withdraws nothing either.
- **Projects you have not opened yet.** Claude Code keeps its notes by project, and harnessmem takes them over when it is used in that project. So that the rest are not lost with the folder, a sync keeps a copy of them in `~/.harnessmem/local`, which never leaves this machine, with credentials taken out. While Claude Code is there the copy only follows its folder, and nothing in it is passed on. Once the folder is gone, the notes about a project are handed over the first time you use harnessmem there, and those about you with your preferences.
- **One project's folder.** Delete what Claude Code keeps on a project (`claude purge` does, and so does clearing out `~/.claude/projects` to free disk space) and the memories your other agents already have from it stay too.
- **The project's own `.claude` folder** may go as well once Claude Code is off the machine. What its `CLAUDE.md` and `rules/` said is kept and told to the others, unless a commit took the folder out: that is the repository's decision, and they are withdrawn.
- **A kept memory stays until you forget it** (`harnessmem forget <id>`), since no file says it any more. `harnessmem list` marks the file it came from as "deleted since". If the agent comes back, it is given what it is missing, and a file that says the same thing again takes the memory over, so that deleting the line there withdraws it as usual.

What still withdraws a memory is a smaller deletion in an agent's folder that is there: a line, a file, or Claude Code's `memory` folder of a project.

## What one agent learns, the others are told

Much of what an agent learns about a project never reaches a shared file. Claude Code keeps its own private notes per project, and so do Codex and the Grok Build terminal once you turn their memories on ([what is read](HARNESSES.md#codexs-own-memories)); other harnesses cannot see them, and they do not belong in a file your team shares through git.

With hooks installed, harnessmem hands each harness a short briefing when a session starts: the private notes your other agents keep about this project that it has not been given any other way. Nothing is written into the repository.

```console
$ harnessmem brief --for codex
What Codex is told when a session starts in api:

harnessmem: 2 notes your user's other coding agents keep about this project (api), from Claude Code.
They are private notes, not part of the repository: use them as background and prefer the repository's own files where they disagree. A note listed as [id] is in full at ~/.harnessmem/projects/github-com-you-api/<id>.md; read it when its topic comes up.

- [73b7e549] Which database is production
- Run Playwright through the wrapper script, not by hand.
```

Short notes are given in full. Long ones are listed by their one-line description, to be read when the topic comes up. The whole briefing has a size limit; past it, the agent is pointed at the store's index instead of being handed more. A session that is resumed is not briefed a second time (it is told only what is new in its files, below), and a note is not repeated to an agent that already reads it through a file of its own (Claude Code, for instance, when the project's `CLAUDE.md` imports `AGENTS.md`). `harnessmem brief --for <harness>` shows exactly what a session start would say to each one, including any question waiting for you, and marks nothing as asked; a sync reports how many notes each receives.

The briefing carries private notes only. What is written in a repository's committed guidance files stays with those files: it crosses to other harnesses only when you switch the project on (below).

An agent has usually read its files by the time the hook syncs them. So when a start writes something new into a file the agent reads (a preference into `~/.codex/AGENTS.md`, say), those lines are handed to the session too, once, up to the same size limit; past it, the agent is told to read the file.

It sends one agent's notes to another, which may be a different vendor's model. If a project's notes should stay with the agent that wrote them, do not install the hooks, or drop individual notes with `harnessmem forget <id>`.

## Committed files are read, not written

A repository's `AGENTS.md` or `CLAUDE.md` is usually curated and shared with a team, so by default harnessmem reads those files but does not write to them. This covers every guidance file in the repository that git does not ignore, whether or not it is committed yet. It still collects what it finds there, and it writes freely to your user-level files and to project files that git ignores. To let it add its block to a repository's committed guidance files, switch that project on:

```console
$ harnessmem project on
```

`harnessmem project off` reverses it. The setting lives in your store, not in the repository. `"write_project_files": true` in the config switches every repository on.

## Keeping context small

Everything in a harness's instruction file is loaded into every conversation, so the block has a budget: 40 lines of memories per harness by default, where a long line counts as several. Each memory is one bullet, with the heading it was written under in front of it (`- **Testing**: Run the e2e suite headless.`), so the budget is what the memories really take; only the block's few fixed lines (its title, the sentence under it, and the line about memories not loaded here) come on top. Memories that do not fit are **over the budget**: they are not deleted, they stay in the store, and the block ends with one line telling the agent to search the store's `INDEX.md` (one line per memory) when a topic is not covered. `status` counts them for each file, apart from the ones you set to on demand.

The same care applies everywhere an agent is handed text: the session-start briefing is capped, a search over MCP returns at most 8 short results, the notes branch for cloud sessions keeps its index to a page, and a sync that changes nothing prints one line.

What is loaded every time, in order: memories you **pin**, then **corrections** (things you had to tell an agent twice, as you or Claude Code's own feedback notes recorded them), then memories that name something **specific to you** (a tool, a path, a command, a name, a number, something said about yourself, or when to ask first), then the ones agents look up most, then the most recently confirmed. General advice such as "write clean code" goes last: a current model is the likeliest to follow it unasked, and it is still one search away. A memory you set to **on demand** (`harnessmem on-demand <id>`) is never loaded, however much room there is. In the block, pinned memories come first, then corrections, then the rest in the order they were learned, so a file only changes when what it carries does.

The budget is small on purpose. Each model generation follows more good practice without being told, so less has to ride along every time, while what only you know (pnpm, not npm; the service lives in `services/api`; ask before deleting files) stays as valuable as it was. Every 90 days a checkup asks you, one answer each, about what may no longer earn its place: pins (loaded whatever the budget), general advice that is still loaded, and memories no agent has loaded or looked up in that time. Every 30 days it also asks "still true?" about at most three loaded memories nobody has decided about for a while, and asks less often about the ones that keep proving true. With session hooks installed your agent puts the questions to you in its own question pop-up; in a terminal, `harnessmem tidy` runs it ([how](COMMANDS.md#the-checkup)).

```console
$ harnessmem status
You (all projects)
  60 shared memories  (budget: 40 lines per harness)
  Claude Code                ~/.claude/CLAUDE.md                      nothing to add, file left as it is
  Codex                      ~/.codex/AGENTS.md                       40 lines loaded, 20 over the budget
```

Change the budget in `~/.harnessmem/config.json`:

```json
{ "budget_lines": 60 }
```

If the file is not valid JSON, every command says so, with the line, and runs on the defaults; nothing writes over it until it is fixed, and a sync exchanges nothing with the memory remote meanwhile, since the file says which notes stay on this machine. A setting of the wrong type is ignored, with a message, and the rest still apply. Every setting is listed in [COMMANDS.md](COMMANDS.md#settings).
