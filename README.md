# harnessmem

**One memory, every coding agent.**

You taught Claude Code to use pnpm on Monday. On Tuesday you open Codex and it reaches for npm. Every harness keeps its own guidance and memory, in its own files, and none of them talk to each other. harnessmem reads those files, notices when they disagree, and gives each harness the rules it is missing, in its own format. So one vendor's agent is shown what another vendor's agent noted: that is what it is for.

<p align="center"><img src="docs/demo.svg" alt="Terminal recording: harnessmem finds that Claude Code says pnpm and Codex says npm, holds both back, and asks which is right; one answer settles it." width="860"></p>

## Try it

```console
npm install -g harnessmem-cli # Node 18 or later; no dependencies; the command is harnessmem
harnessmem --dry-run          # lists what it found and would change; writes nothing
harnessmem                    # every harness gets the rules it is missing
harnessmem hooks install      # then it syncs by itself when a session starts and ends
```

On npm the package is `harnessmem-cli`; the command it installs is `harnessmem`. `npx harnessmem-cli` runs it without installing. The commands it suggests, and the ones in these pages, are written as `harnessmem …`; run through npx, it ends its output with a line saying to type them as `npx harnessmem-cli …`, or to install it.

Before you run it, know what it does to your files. The first sync on a machine also ends by spelling this out for what it actually changed:

- **The first plain run writes straight away.** Each agent's user-level file (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and so on) gets one marked block at its end (or a file of its own, for a harness that loads a folder of rules), holding only what that agent is missing. `--dry-run` lists those files first.
- **A repository's guidance files are read, not written.** `AGENTS.md`, `CLAUDE.md` and the like in a repository are left alone unless git ignores them or you run `harnessmem project on` in it.
- **Your own lines are not changed without your yes.** The one exception is a line you agree to delete in `review`, in the checkup, or with `--clean`. A line deleted that way is gone from your file: `uninstall` does not put it back.
- **To undo it**, run `harnessmem uninstall` (add `--dry-run` to see the list first). It takes every block and hook out of your agents' files. Your memories stay in `~/.harnessmem` until you delete that folder.

No server, no account, nothing running between syncs. Only harnesses found on your machine are read, written or mentioned.

## What it touches

You are letting a tool read what your agents know about you, so here is all of it:

- **Reads** the instruction and memory files listed in [docs/HARNESSES.md](docs/HARNESSES.md), and a few settings beside them (which account is signed in, which model and memory layout is in use, which hooks are installed, which chats Codex imported from Claude Code). Claude Code's own notes are read for every project, not only the one you are in, so that none are lost [if you leave it](docs/HOW-IT-WORKS.md#leaving-an-agent). It does not open your chat transcripts or read your login tokens.
- **Writes** its own marked block in your agents' files, the session hooks if you install them, and its store in `~/.harnessmem`. Claude Code's and Codex's own memories are theirs: it changes one of Claude Code's only when you agree to delete it, and never Codex's or the ones Grok sorts for itself. A line you wrote yourself in an agent's file is taken out only when you forget it and say so (`--clean`).
- **Sends** nothing, unless you ask it to. There is no telemetry, no account and no server of harnessmem's. Its only way onto the network is `git`, and only to a remote you set (`harnessmem remote`) or a project's own repository you switched on (`harnessmem project cloud on`). `npx` and `npm` download the package itself.
- **Runs** `git`, and itself when a hook fires. It has no dependencies, so the code in [`src/`](src) is all there is to read.

Passwords, keys and tokens it recognises are removed before anything is stored. What that catches, and what it does not, is in [docs/SECURITY.md](docs/SECURITY.md).

## Works with

| Harness | What it reads and writes | Session hook |
|---|---|---|
| Claude Code | `CLAUDE.md`, `.claude/rules/`, and the private auto-memory it writes itself | Seen firing in real sessions |
| Codex | `AGENTS.md`; also reads the memories it writes itself, when you have them on | Seen firing in real sessions |
| Grok Build (formerly Cursor) | `.cursor/rules/`, `AGENTS.md`; its session hook also brings your preferences | Seen firing in real sessions |
| Grok Build terminal | `.grok/rules/`, `AGENTS.md`; also reads the memories it writes itself, when you have them on | Seen firing in real sessions; it syncs, but this app shows a session nothing a hook prints |
| Antigravity / Gemini CLI | `GEMINI.md`, `AGENTS.md`, and the rules Antigravity saves with `/learn` | Antigravity: seen firing in real sessions |
| opencode, GitHub Copilot, Windsurf, Cline | Their rule files and `AGENTS.md` | None: their files are updated when you sync, or when another harness's hook does |
| T3 Code | Nothing of its own: it runs the agents above, which are covered | Through the agents it runs |

Every file it reads and writes for each harness is in [docs/HARNESSES.md](docs/HARNESSES.md). "Seen firing" means a real session of the app started the hook and harnessmem logged it. `harnessmem hooks status` shows that for your machine, and `harnessmem hooks check` runs each hook the way its app would ([how, and what is proven](docs/HOOKS.md)).

## What you get

- **A briefing at session start.** With hooks installed, each agent is told, when a session starts, what your other agents noted privately about this project, such as Claude Code's own auto-memory. Nothing is written into the repository.
- **Conflicts held back from every agent.** When "Use pnpm" meets "Use npm", both are taken out of every harness's block until you decide, and agents are told the topic is open so they ask instead of guessing.
- **Nothing lost when you switch.** Uninstall an agent, or delete its folder, and what it learned stays with the others. That includes what Claude Code noted about projects you have not opened since you installed harnessmem. [How](docs/HOW-IT-WORKS.md#leaving-an-agent).
- **A line budget.** Each harness gets at most 40 lines (a long line counts as several), filled first with pins, corrections and what only you know: your tools, paths and commands. The rest is not loaded, and stays one search away.
- **Questions where you already are.** With hooks installed, the agent puts conflicts and the 90-day memory checkup to you in its own question pop-up, and runs the command that records your answer. That needs a hook that runs and is heard: Claude Code's, Codex's, the Grok Build app's and Antigravity's are. Without one, `harnessmem review` and `harnessmem tidy` ask you in the terminal: type a number or letter and press Enter.

Several accounts, a git remote between machines, cloud sessions, the MCP server and T3 Code do nothing until you turn them on.

## How it works

1. **Read.** Every harness's instruction and memory files are parsed into individual memories, one per bullet or paragraph. The same memory found in two places is stored once.
2. **Store.** Each memory is a small Markdown file under `~/.harnessmem/`, with where it came from.
3. **Check.** Contradictions, broken references and injection-shaped text are held back for you to review. Everything else carries on. Age alone never raises a flag: every 30 days you are asked about a few loaded memories, "still true?", and nothing is held back meanwhile.
4. **Write.** Each harness gets one marked block with only what it does not already know, inside the budget.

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

Pins and corrections come first. A memory written under a heading keeps the heading in front of it, in bold. More: [how it works](docs/HOW-IT-WORKS.md), [review](docs/REVIEW.md).

### Why not just symlink `CLAUDE.md` to `AGENTS.md`?

If every tool you use reads one committed file, do that. You do not need harnessmem. It starts to matter when:

- **The memory is not in a file you can link.** Claude Code's auto-memory and `CLAUDE.local.md` are private, per project, and outside the repository; Codex keeps its own memories in files only Codex reads.
- **Two sources disagree.** A symlink gives you whichever line was written last. harnessmem holds both back and asks you once.
- **Size.** A symlinked file is loaded whole into every conversation.
- **Cloud sessions and other machines** see the repository or nothing. harnessmem can publish a project's private notes to a side branch for cloud sessions, and keep your own preferences in step across machines through a private git repository.
- **Work and personal accounts** should not share rules. harnessmem asks before it gives a new account anything.

## Go further when you need it

| You want to | Read |
|---|---|
| Settle conflicts, and know what raises a flag | [docs/REVIEW.md](docs/REVIEW.md) |
| Sync automatically, and know which hooks are proven | [docs/HOOKS.md](docs/HOOKS.md) |
| Keep a work account apart from a personal one, or use T3 Code | [docs/ACCOUNTS.md](docs/ACCOUNTS.md) |
| Share your preferences between machines through a private git repository | [docs/MACHINES.md](docs/MACHINES.md) |
| Let cloud sessions read a project's private notes | [docs/CLOUD.md](docs/CLOUD.md) |
| Let agents save and search memory live over MCP | [docs/MCP.md](docs/MCP.md) |
| Understand the budget, the briefing, and what is written to committed files | [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) |
| Know what it protects against, and what it does not | [docs/SECURITY.md](docs/SECURITY.md) |
| See every command and setting, and how to remove it | [docs/COMMANDS.md](docs/COMMANDS.md) |
| Read the store's file format, or build a harness that uses it | [docs/FORMAT.md](docs/FORMAT.md) |
| See what changed in each release | [CHANGELOG.md](CHANGELOG.md) |

## What to know before you rely on it

- The conflict check compares wording, not meaning: it catches direct contradictions between short statements. Subtler ones are caught only when an agent notices and reports them.
- Every harness's session-start hook has been seen firing in real sessions. An app can change how it runs hooks; `harnessmem hooks status` shows whether yours still do. A chat that runs in an app's cloud does not run the hooks on your computer (see [docs/CLOUD.md](docs/CLOUD.md)).
- Codex's and the Grok Build terminal's own memories are off until you turn them on there, and each writes them some time after a session. Until then there is nothing of their own for harnessmem to pass on.
- It syncs instructions and memories, not skills, commands or hooks. Antigravity's knowledge items are not read: where and how it keeps them is not documented.
- Windows paths are untested.

The full list is in [docs/LIMITS.md](docs/LIMITS.md).

## The format

The store is meant to be boring enough to become a shared convention: one memory per file, Markdown body, flat frontmatter. See [docs/FORMAT.md](docs/FORMAT.md). If you build a harness and want to read or write it directly, please do.

## Contributing

Each harness is a few lines in [`src/adapters.js`](src/adapters.js). If yours is missing or its paths have moved, a pull request with a link to its documentation is welcome. Run the tests with `npm test`; there are no dependencies to install. The recording above is rebuilt from a real run with `node scripts/make-demo.mjs`.

Coding agents working on this repository follow [AGENTS.md](AGENTS.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## License

MIT. The fonts in [`film/fonts/`](film/fonts) and the music track in [`film/music/`](film/music) are used only to make the launch film; they are not part of the tool or the npm package. The fonts keep their own licenses, and the track is CC0 (public domain); both are recorded in those folders.
