[← harnessmem](../README.md)

# Commands

```text
Everyday
  harnessmem [sync]            Read every harness's memory, write each one what it is missing
  harnessmem status            Which harnesses were found, and how much each loads per conversation
  harnessmem list              List shared memories (--all includes held and forgotten ones)
  harnessmem add "<text>"      Add a memory by hand (--project, --pin, --correction, --space <account>)
  harnessmem forget <id>       Remove a memory from every harness (--clean also deletes its line from its file)
  harnessmem pin <id>          Always load this memory (harnessmem unpin <id> undoes it)
  harnessmem on-demand <id>    Stop loading it every time; agents search for it when they need it
                               (harnessmem load <id> undoes it; --clean also deletes its line from its file)
  harnessmem tidy              The memory checkup: go through pins, memories no agent uses, general advice
                               a current model may already follow, and a few memories to confirm as still
                               true (--list prints them; --done ends this checkup without the rest)
  harnessmem brief --for <h>   Show what a harness is told at session start about this project
                               (claude, codex, grok-build, antigravity)

Review (held memories are not shared until you decide)
  harnessmem review            Walk through what is held, one answer each (--list just prints it)
  harnessmem keep <id>         This one is right; in a conflict the other one is forgotten (approve <id> is the same)
                               (--instead switches a conflict that was already settled to this side)
  harnessmem keep-both <id>    Both sides of a conflict are true; never flag the pair again
  harnessmem rewrite <id> "<text>"   Replace it (and the memory it conflicts with) with new wording
  harnessmem only-here <id>    It applies to this project only, not everywhere
  harnessmem later <id>        Leave it withheld and stop asking for a week
                               (--clean on keep, forget, rewrite and only-here also deletes the losing line from its file)

Accounts (a work account and a personal one on the same machine)
  harnessmem accounts          Which accounts and harnesses were found, and what each shares
                               (in a separate account's session, list, status and accounts show that account
                               only; --all-accounts shows every account, in a terminal)
  harnessmem account separate <account>   Keep it apart: it starts empty and only learns from itself (--name work)
  harnessmem account bring <account>      Choose which of your preferences it gets, in a terminal
                               (account bring <account> <id>... or --all brings them without asking)
  harnessmem account share <account>      Same person: share everything with it
  harnessmem account ignore <account>     Leave it alone
  harnessmem account add <folder>         Know about an account folder in an unusual place (--codex for Codex)

Set up once
  harnessmem hooks install [<harness>...]   Sync automatically when a session starts and ends
                               (Claude Code, Codex, Grok Build and its terminal, Antigravity; whichever are installed)
  harnessmem hooks uninstall
  harnessmem hooks decline     Stop suggesting session hooks, because you said no (hooks install still sets them up)
  harnessmem hooks status      Which hooks are installed, and what the most recent runs did
  harnessmem hooks check       Run each installed hook the way its app would, to show it works
  harnessmem project           Show this project's settings
  harnessmem project on|off    Let harnessmem write into this repository's committed guidance files
                               (off by default: they are read, never written)
  harnessmem project sync on|off   Let notes about this project travel to your other machines
                               (off by default: only your own preferences travel)
  harnessmem project cloud on|off  Publish this project's private notes to a side branch of its repository,
                               so cloud sessions can read them (--with-preferences adds your general rules;
                               --even-if-public sends them to a repository that may be public)
  harnessmem cloud hide <id>   Keep one note off that branch (cloud show <id> undoes it)
  harnessmem remote <git-url>  Keep the store in a private git repository, to sync between machines
                               (harnessmem remote alone shows the one set)
  harnessmem mcp               Run as an MCP server (stdio) so agents can read and write live
  harnessmem mcp install t3    Also give T3 Code's agents the memory tools (mcp uninstall t3 undoes it)
  harnessmem uninstall         Remove hooks and everything harnessmem wrote into your agents' files
                               (--dry-run lists it first; your memories in the store are kept)

For a harness's own hooks
  harnessmem hook start|end    What a session hook runs (--format claude|codex|cursor|antigravity
                               gives the output the shape that harness reads; claude by default)

Options
  --dry-run                 Show what would change without writing anything
  --only <a,b>              Write only to these harnesses, of those on this machine (claude-code, agents-md, codex, opencode, gemini, cursor, copilot, windsurf, grok; also claude, grok-build, antigravity)
  --user | --project        Limit to one scope
  --share                   Also write personal memories into files your team shares through git
  --offline                 Skip the git remote for this run
  -h, --help                Show this help
  -v, --version             Show the version (also: harnessmem version)
```

This is the same text as `harnessmem --help`.

- **`--dry-run`** works with every command that changes something: it says what it would do and writes nothing. Three things refuse it, because there is nothing to preview: `hooks check` (it runs each hook for real), `mcp` (a live server), and `account bring <account>` with no ids (it asks as it goes; name the ids, or `--all`, to preview).
- **Options are checked.** An option harnessmem does not know, or one missing its value, stops the command before anything runs, and the error names the nearest real one. A mistyped command gets the nearest real command.
- **Harness names** mean the same in `--only`, `brief --for` and `hooks install`: `claude-code` (or `claude`), `codex`, `grok-build` (the Grok Build app, once Cursor; also `cursor`), `gemini` (or `antigravity`), `opencode`, `copilot`, `windsurf`, `agents-md`, and `grok` (or `grok-terminal`) for the Grok Build terminal. Only Claude Code, Codex, Grok Build and Antigravity have a session hook. `hooks install` with no names installs for each of them that is on this machine. A harness that is not on this machine gets no file, even when named, in `hooks install` and in `--only` alike; the output says so.
- **`add`** of a memory that already exists applies `--pin` or `--correction` to it, and brings it back if it was forgotten. `--space <account>` adds to an account kept separate; in that account's own session, `add` goes there anyway.
- **`--clean`** deletes the line a memory came from in a harness's own file, for whatever the command forgets (`keep`, `approve`, `forget`, `rewrite`, `only-here`) or sets to on demand (`on-demand`). A file a repository shares through git is left alone while the project is read only: harnessmem says so, and you edit that file yourself or run `harnessmem project on` first.
- **`keep <id>` on the side a conflict was settled against** is refused, with what was decided and when. `--instead` switches sides: that one applies and the one you kept before is forgotten.
- **`--all-accounts`** only matters in a separate account's session (where `CLAUDE_CONFIG_DIR` or `CODEX_HOME` names its folder). There, `list`, `status`, `accounts`, `review --list`, `forget`, `pin` and `keep` reach that account only; `--all-accounts` reaches every account, and only at a terminal.
- **`hook start` and `hook end`** are what an installed session hook runs. `--format` gives the output the shape that harness reads: `claude` (plain text, the default), `codex` (plain text), `cursor` (`{"additional_context": …}`) or `antigravity` (`{"injectSteps": …}`). Another harness can call them from its own lifecycle hooks. A hook always exits 0. (`hook end-run` is what the end hook starts in the background; it is not for running by hand.)

# Settings

Settings live in `~/.harnessmem/config.json`, which travels with the store when it has a git remote. Change a setting by editing the file; the commands above write the ones they own. If the file is not valid JSON, every command says so, with the line, and runs on the defaults, and nothing writes over it until it is fixed. A setting of the wrong type is ignored, with a message, and the rest still apply.

| Key | Default | What it does |
|---|---|---|
| `budget_lines` | `40` | Lines of memory loaded into each harness's file. A line of about 120 characters counts as one. |
| `checkup_days` | `90` | Days between memory checkups. `0` switches the reminder off; `tidy` still works. |
| `checkup_new_memories` | `25` | The checkup comes early after this many new memories. `0` switches this off. |
| `checkup_pinned_percent` | `25` | The checkup comes early when pinned memories take more than this percent of `budget_lines`. `0` switches this off. |
| `checkup_still_true_days` | `30` | Days before a loaded memory is first asked "still true?", and the length of one round of that question. |
| `checkup_still_true` | `3` | The most "still true?" questions asked in one round. `0` switches the question off. |
| `write_project_files` | `false` | `true` lets harnessmem write into every repository's committed guidance files, as `project on` does for one. |
| `sync_projects` | `false` | `true` lets notes about every project travel through the store's git remote, as `project sync on` does for one. |
| `projects` | `{}` | Per project, keyed by its store folder: `write`, `sync`, `cloud`, `cloud_preferences` and `cloud_preferences_public` (written by `project on`, `project sync on` and `project cloud on`), and `cloud_files`. |
| `cloud_branch` | `"harnessmem-notes"` | The branch of a project's own repository that carries its notes for cloud sessions. harnessmem refuses a branch that holds code. |
| `cloud_files` | `{}` | Extra files for that branch, as `{ "path": "content" }`, such as a file that stops a deploy service building it. Also settable per project. |
| `promote_user_notes` | `true` | What Claude Code notes about you in one project is shared as a preference everywhere. `false` keeps it with the project, and the preferences in Codex's own memories with Codex. |
| `extra_sources` | `[]` | Folders or files of Markdown memories to read (never write), such as `["~/brain/memory"]`. |
| `ai_memory` | `"auto"` | Reads ai-memory's profile when it is found. A path points at another data folder; `false` turns it off. |
| `spaces` | `{}` | Per account kept separate: `{ "work": { "sync": true } }` lets its memories travel through the remote. |
| `accounts` | `{}` | What was decided about each account, keyed by a hash. Written by harnessmem; not for editing. |

Environment variables:

| Variable | What it does |
|---|---|
| `HARNESSMEM_STORE` | Puts the store somewhere other than `~/.harnessmem`. |
| `HARNESSMEM_SHOW_HELD=1` | Prints held text even when the output is not a terminal, for reading it through a pipe or a pager. It releases nothing ([SECURITY.md](SECURITY.md)). |
| `NO_COLOR` | No colour in the output. |
| `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `T3CODE_HOME` | Read, not set: they name another Claude Code or Codex account's folder, or T3 Code's data folder ([ACCOUNTS.md](ACCOUNTS.md)). |
| `HARNESSMEM_HOME_DIR` | For tests and the demo recording: the folder harnessmem treats as your home. Not for everyday use. |
| `HARNESSMEM_CHECK`, `HARNESSMEM_TEST_PAUSE` | Internal: set by `hooks check`, and by the tests. |

# The checkup

Memories pile up. Agents keep learning, a pinned memory is loaded whatever the budget, and what you set to on demand is kept in case. Models also keep getting better at what used to need saying, so "write clean, readable code" can stop earning its place in every conversation. Every 90 days a checkup asks you about three kinds of memory:

- **Pinned** ones nobody has confirmed in that time. They are loaded whatever the budget, so they are what can make context grow.
- **General advice** that is still loaded: no name, path, command, number or quoted text in it.
- **Unused** ones: loaded by none of your agents (set to on demand, or over every harness's budget) and not looked up in that time. These are what make the store and its `INDEX.md` grow.

A fourth question has its own, shorter rhythm: [still true?](#still-true), asked about a few loaded memories every 30 days.

**You do not have to run anything.** With session hooks installed, when the checkup is due the agent in your next session is handed four of its questions, with the command that records each answer, and asks you at a natural pause in its own question pop-up (`AskUserQuestion` in Claude Code). Each answer names exactly what it does, such as "Load it only on demand, and delete it from ~/.claude/CLAUDE.md, line 3". The agent is told not to choose for you, and a memory you leave unanswered is asked about again two weeks later at the earliest. To go through more at once, ask any agent to run your harnessmem checkup: `harnessmem tidy` run by an agent hands it the next questions the same way.

In a terminal, `harnessmem status` shows when it is due, and `harnessmem tidy` asks about them five at a time, one typed answer each:

```console
$ harnessmem status
…
Needs attention
  ! the memory checkup is due (the last was 120 days ago): 1 pinned, 2 general advice, 1 unused: harnessmem tidy

$ harnessmem tidy
Memory checkup: 4 memories may no longer earn their place.
  1  pinned, so loaded into every conversation whatever the budget
  2  read like general advice a current model may already follow
  1  loaded by none of your agents, and not looked up in 90 days

1 of 4. Pinned, so loaded into every conversation whatever the budget, all projects:
   Never force-push to main.
   (you, harnessmem add, 2026-08-13)
   [k] keep it pinned  [u] unpin it  [o] on demand only  [f] forget it  [s] skip  [q] quit
   > k
   Kept. It is not asked about again for 90 days.

2 of 4. Reads like general advice a current model may already follow, all projects:
   Prefer small functions.
   (Claude Code, ~/.claude/CLAUDE.md, 2026-08-13)
   [k] keep loading it  [o] on demand only  [f] forget it  [p] pin it  [s] skip  [q] quit
   > o
   On demand: no longer loaded every time. Agents find it by searching.
   It is still written in ~/.claude/CLAUDE.md, line 1:
      - Prefer small functions.
   Agents that read that file still load it every session. Delete it there too? [y/N] y
   Deleted.

3 of 4. Reads like general advice a current model may already follow, all projects:
   Write clean, readable code.
   (Claude Code, ~/.claude/CLAUDE.md, 2026-08-13)
   [k] keep loading it  [o] on demand only  [f] forget it  [p] pin it  [s] skip  [q] quit
   > k
   Kept. It is not asked about again for 90 days.

4 of 4. Kept on demand, and not looked up in 90 days, all projects:
   The staging database is called rag-staging.
   (you, harnessmem add, 2026-08-13)
   [k] keep it on demand  [l] load it every time  [f] forget it  [p] pin it  [s] skip  [q] quit
   > f
   Forgot bca5d0b7.

Kept 2, set 1 to on demand, forgot 1.
The next checkup is in 90 days.
You (all projects)
  → updated ~/.codex/AGENTS.md (3 shared, 1 on demand, Codex)
```

### Still true?

A memory that names something specific is never set aside as general advice, so it can be loaded every day and be wrong: the database was renamed, the migration finished. Nothing contradicts it, no path it names has gone, and no agent has reported it, so [nothing flags it](REVIEW.md). The only way to find out is to ask you. harnessmem does, on a rhythm of its own, and spreads the questions thin:

- **First after 30 days.** A loaded memory is asked about once nobody has decided anything about it for 30 days (`"checkup_still_true_days"`).
- **Then less and less often.** Each time you confirm a memory, it waits as long again as it has already lasted: confirmed at 30 days old, it is asked about again at 60 days, then at 120, 240 and 480, and from then on once a year. What keeps proving true stops being asked about; what is new is checked soon.
- **Three at most in any 30 days** (`"checkup_still_true"`; `0` switches the question off). Memories learned on the same day would all come due together, so they are taken a few at a time: answer them or not, no others take their place until the next round, 30 days after this one began.
- **The likeliest to have changed first.** Those worded as temporary ("for now", "currently", "until", "not yet"), or naming a date or a version, come before the rest; then the most overdue.
- **Asked once.** With session hooks installed, your agent puts a round's questions to you once, in its own question pop-up, with nothing else beside them. If you leave one unanswered it comes back with the next round, not sooner. When the 90-day checkup is due they come after its other questions.
- **One answer each.** "Still true" confirms it. "It changed" takes your new wording, forgets the old one and offers to delete its line from the file it came from. "No longer true" forgets it.

In a terminal, `harnessmem status` says so in one dim line, and `harnessmem tidy` asks:

```console
$ harnessmem tidy
Memory checkup: 3 memories may no longer earn their place.
  3  still loaded, and not confirmed in a while

1 of 3. Still loaded, and not confirmed in 38 days, all projects:
   The staging database is called rag-staging for now.
   (Claude Code, ~/.claude/CLAUDE.md, 2026-11-11)
   [k] still true  [e] it changed  [f] no longer true, forget it  [s] skip  [q] quit
   > e
   New wording: The staging database is called rag-stage.
   Replaced 7f8ee474 with fecfb48b.
   It is still written in ~/.claude/CLAUDE.md, line 2:
      - The staging database is called rag-staging for now.
   Agents that read that file are still told the old wording. Delete it there too? [y/N] y
   Deleted.

2 of 3. Still loaded, and not confirmed in 45 days, all projects:
   Always use pnpm, never npm.
   (Claude Code, ~/.claude/CLAUDE.md, 2026-11-04)
   [k] still true  [e] it changed  [f] no longer true, forget it  [s] skip  [q] quit
   > k
   Confirmed. It is not asked about again for 45 days.
```

Nothing is held back while a question waits, and no memory expires: an unanswered one stays loaded as it is. A change of model does not bring these questions forward, and `"checkup_days": 0` switches them off at session start along with the checkup's reminder.

- **When it is done.** Once every question is answered, or you go through it in a terminal (even if you quit straight away), the next checkup is 90 days away. To stop early, say so to your agent, which runs `harnessmem tidy --done`. You can start one any time; it does not wait to be due. `harnessmem tidy --list` only prints the list.
- **Every answer holds for a period.** Whatever you keep, pin, unpin or set on demand is not asked about again for 90 days, and a memory learned in that time is not asked about at all. A memory you confirm as [still true](#still-true) waits as long again as it has lasted, between 30 days and a year. Corrections and anything specific are never offered as general advice, and anything an agent looked up in the last 30 days is in use.
- **On demand** is your choice for one memory. It keeps the memory in the store, in `INDEX.md` and in `memory_search`, and stops loading it, however much room there is. (A memory that is simply **over the budget** is loaded again as soon as it fits; a block counts both kinds in its last line, "N more memories are not loaded here".) `harnessmem load <id>` undoes it. If it came from a line in a harness's own file, that harness keeps reading the line until it is deleted there: tidy offers to, and `harnessmem on-demand <id> --clean` does it. A memory set to on demand is not withdrawn when its line is deleted, and no block is added to that file just to point at it.
- **Nothing changes without you**, and nothing is held back while a checkup is due.

Change the interval with `"checkup_days"` in `~/.harnessmem/config.json` ([settings](#settings)); `0` switches the reminder off (`tidy` still works). The checkup also comes early when the store has grown a lot since the last one: `"checkup_new_memories"` new memories (25 by default), or pinned memories taking more than `"checkup_pinned_percent"` percent of `budget_lines` (25 by default). `0` switches either off. The session then says why, such as "the user's memory checkup is due (25 new memories since the last checkup)", and each memory is still asked about at most once every two weeks. When a harness's settings name a model (Claude Code's `settings.json`, Codex's `config.toml`, Gemini CLI's `settings.json`) and it changes, the next session puts the general advice to you the same way, once, without waiting for the checkup to be due; a `harnessmem sync` you run in a terminal also says so.

The tests for general advice and for temporary wording are short lists of signs, not an understanding of meaning; see [LIMITS.md](LIMITS.md).

# Removing it

```console
$ harnessmem uninstall --dry-run
Would remove:
  session hooks: Claude Code, Codex, Grok Build (Cursor), Antigravity
  ~/.claude/CLAUDE.md (harnessmem's block removed)
  ~/.codex/AGENTS.md (harnessmem's block removed)
Your memories stay in ~/.harnessmem; delete that folder to remove them too. Notes branches published for cloud sessions stay on their repositories until you delete them.
```

`harnessmem uninstall` takes its hooks out of each harness's settings and its block out of every file it wrote, on this machine, for your user-level files and every project it has synced, or that Claude Code or Codex lists in its own settings (so it still finds them after the store has been deleted). Your own text in those files is untouched, down to its line endings. A file harnessmem created, and that holds nothing else, is deleted, settings files included; a settings file that was there before gets back the bytes it had. Linked git worktrees of a synced project are included. If it cannot look in a project (a checkout that has moved or is gone), it says which ones and tells you to run `harnessmem uninstall` inside each. The copy of harnessmem kept in `~/.harnessmem/local/app` for hooks installed through `npx` is deleted too. The store in `~/.harnessmem` is kept until you delete the folder, and so is a notes branch published for cloud sessions (`git push origin --delete harnessmem-notes` removes it). Lines you agreed to delete from your own files, in a review, a checkup or with `--clean`, are not put back.
