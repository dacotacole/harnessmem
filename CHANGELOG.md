# Changelog

## 0.10.1

### Fixed

- **How to trust the hooks in the Codex app.** `harnessmem hooks install` sent everyone to `/hooks`, which only Codex in the terminal has; the app takes it for a message, and its hooks were never run. It now names Settings > Hooks for the app, and `harnessmem hooks status` says so too for as long as Codex has not run the hook.
- **`harnessmem hooks status` did not see Antigravity's runs.** It showed one from long ago, or none, while the list below it had them. Syncing was not affected.
- **What a session start had just synced was missing from that session.** An agent reads its files before the hook writes them, so a preference or project fact that arrived with that start was first seen in the next session. The session is now told those lines too, once, within the briefing's size limit.

### Documentation

- The session-start hooks of the Grok Build app and Antigravity have now been seen firing in real sessions, with the briefing reaching the agent. The README and docs say so, and that Grok Build does not wait for its hook: the first message of a chat there may be answered without the briefing.

## 0.10.0

### Added

- **What Codex learns now reaches your other agents.** With Codex's own memories turned on, harnessmem reads them: your preferences go to every agent, and what it noted about a project (facts, or its latest session notes) is told to the others when a session starts there. Before, only Codex's `AGENTS.md` was read, so notes went from Claude Code to Codex and never back. There is nothing to set up. Notes that Codex imported from Claude Code are left out, Codex's files are never written, nothing from them goes into a file or branch of a repository, and a layout harnessmem does not recognise is skipped and named. If several machines share your store, update harnessmem on all of them: an older version does not know these notes apart from your own. See [Codex's own memories](docs/HARNESSES.md#codexs-own-memories).
- **So does what the Grok Build terminal learns**, from its own memories about you and about a project, in both of its layouts. See [its own memories](docs/HARNESSES.md#the-grok-build-terminals-own-memories).
- **And what you taught Antigravity with `/learn`**, along with the other rule files only Antigravity reads. A rule for some files only, or for one situation, says so when it is passed on. See [what Antigravity was taught](docs/HARNESSES.md#what-antigravity-was-taught).
- **The Grok Build app (formerly Cursor) is given your preferences** when a session starts. Its user rules are not in a file harnessmem can write, so until now they reached it only in projects switched on with `harnessmem project on`.
- **The Grok Build terminal has a session hook** of its own (it also runs Claude Code's, which then leaves the work to this one), and its rules file says where the notes about each project are.
- **Leave an agent without losing what it learned.** Uninstalling Claude Code means deleting `~/.claude`, and the next sync then withdrew what it had taught your other agents. Now that stays, for every agent and however its folder goes: deleted, emptied, or deleted and made again. So do Claude Code's notes about projects you had not opened with harnessmem yet, which it keeps a copy of on this machine: each project's are handed over when you open it. Deleting a line or a file in an agent's folder withdraws it as before. See [leaving an agent](docs/HOW-IT-WORKS.md#leaving-an-agent).
- **[What it touches](README.md#what-it-touches)**: what harnessmem reads, writes, sends and runs, on one screen.

### Changed

- What you taught Antigravity in a project (`.agents/`) is no longer withdrawn when Antigravity is not on the machine any more.
- With Grok's memory switched off (`[memory] enabled = false`), what its `MEMORY.md` holds is no longer passed on.
- `hooks install grok` now means the Grok Build terminal, as `grok` does everywhere else. The app is `grok-build`.
- Codex's session hooks have now been seen firing in real sessions, and the documentation says so. Codex also asks you to approve a new hook the next time it starts, so `/hooks` is no longer the only way.

### Fixed

- **Grok's own boilerplate was shared as a memory.** The lines a new `~/.grok/memory/MEMORY.md` starts with ("This file is automatically managed by Grok's memory system…") were given to every other agent. They are taken back on the next sync. A note saved there with `/remember`, which Grok writes as a heading, was missed; it is read now.
- **A session of the Grok Build terminal was logged as Claude Code's**, because Grok runs the hooks in Claude Code's settings. Since Grok shows a session nothing a hook prints, questions meant for you counted as asked there without anyone seeing them. Neither happens now.
- **The end of a Codex or Grok Build session was logged as Claude Code's** in `harnessmem hooks status`. Hooks already installed are fixed without reinstalling, so Codex does not ask you to approve them again.
- **A contradiction could settle itself.** When one of two rules under review was gone from its file for a moment and then came back, both were loaded. Nobody had decided, so the question is now open again.
- **A heading that reads like an instruction to an agent** was passed on in front of a harmless memory. Headings and titles are now checked like the text, and left off, those already stored included.
- **A pinned memory follows its line** when you move that from one file to another, as the rest always did.
- **Private memories under review** no longer count, or lend their topic, in the block of a file your team shares. A private memory put in new words or moved to one project stays private.
- **Hundreds of memories naming paths that were never in the repository** could hold up every session start, since git was asked about each. That now has a time limit, and the next run goes on from there.
- The same went for a line with a very long run of spaces or full stops, which is now read as fast as any other.

## 0.9.0

### Added

- **"Still true?" for memories that stay loaded.** A memory that names something specific was never asked about again once it was loaded, so it could stay in every conversation after it stopped being true: the database was renamed, the migration finished. harnessmem now asks. A loaded memory is first asked about 30 days after it was learned; each time you confirm it, it waits as long again as it has already lasted (30 days, then 60, 120, 240, and a year at most), so what keeps proving true is asked about less and less. At most three are asked in any 30 days, so they never arrive in a pile, and those worded as temporary ("for now", "currently", "until"), or naming a date or a version, come first. With session hooks installed your agent asks once per round; `harnessmem tidy` asks in a terminal. Answer "still true", "it changed" (give the new wording) or "no longer true" (forget it). Nothing is held back while a question waits, and no memory expires. `"checkup_still_true"` in `~/.harnessmem/config.json` sets how many (`0` switches the question off) and `"checkup_still_true_days"` how soon. See [still true?](docs/COMMANDS.md#still-true).

## 0.8.1

### Fixed

- **A forget made on this machine was reported as made on another one.** After you settled a conflict in `harnessmem review` or the checkup and kept your own line, or an agent settled or forgot a memory through the memory server, `status` and every session start said it "was forgotten on another machine". Every forget made here is now recorded as made here. A store without a remote stops saying it by itself; with a remote, `harnessmem forget <id>` (without `--clean`) ends an old notice and keeps your line.
- **The memory server's search said "No matching memories."** when the only matches were held for review, as a conflict is. It now says how many matching memories are under review and tells the agent to ask you.
- **`mcp install t3` run through `npx` pointed T3 Code at npm's cache**, so its memory server stopped starting once npm cleared it. It now runs the copy kept in `~/.harnessmem/local/app`, as the hooks do. If you added it this way, run `npx harnessmem-cli mcp install t3` again.
- **`uninstall` kept an empty file it had created** when the home folder was reached through a symlink, as macOS's temporary folders are. It now keeps an emptied file only when a symlink points to it.
- **`uninstall` left the copy of harnessmem kept for hooks installed through `npx`.** It now deletes it, and lists it, `--dry-run` included. Your memories stay.
- **Run through `npx`, a sentence that only mentioned harnessmem** ("Added harnessmem to T3 Code's MCP servers") was followed by the line on how to type commands. That line now follows only output that names a command.

## 0.8.0

The first public release. The notes below are for anyone who ran an earlier, private build; if this is your first install, start with the [README](README.md).

After upgrading, run `harnessmem` once: it rewrites each block in its new shape. Then run `harnessmem hooks install`, which rewrites session hooks set up by an older version. (A sync you run yourself at a terminal does that second step by itself.)

### Fixed: what could lose or leak your data

- **Two sessions starting together could delete your own lines.** Two session-start hooks running at once could leave a harness file with every line you had written gone, and the next sync then withdrew those rules from every other harness. Every file harnessmem writes is now written whole, through a temporary file, and only one sync runs at a time.
- **Switching a project's sync off deleted its notes on your other machines.** `project sync off` (or a separate account's sync off) now only stops the notes travelling; every machine keeps the copies it has.
- **A forgotten memory could come back.** When two machines decided differently about one memory, one side's file won silently. Now the newer decision wins, a forget is undone only by a later decision, and the sync says what it kept. Settings changed on two machines are merged one by one.
- **A broken `config.json` was overwritten.** A settings file that did not parse (a trailing comma is enough) was ignored, and the next settings command rewrote it with only the newest setting. It is now reported, with its line, and never written over.
- **Short passwords and test keys were copied between files.** `DB_PASSWORD=hunter2`, Stripe test keys, `curl -u user:pw`, `mysql -pPW` and Slack webhook URLs went raw into other harnesses' files, the store and its index. They are now redacted, and so is a memory an earlier version stored raw, the next time the store is read.
- **A repository could pull a private file into another file.** A cloned repository's `CLAUDE.md` that linked to a file outside the repository had that file's contents copied into the repository's `GEMINI.md`. Such files are no longer read or written.
- **A work account's session wrote into your personal files.** `add` run in a separate account's session saved to your personal files and remote, and `list`, `status` and others showed every account. Such a session now reaches its own account only (`--all-accounts` shows the rest, at a terminal).
- **Folder names travelled in the shared store.** Home and project folder names, which hold your user name, are now recorded under a hash, with the real path kept on the machine.
- **Your general preferences could reach a public repository.** With cloud notes on, they were published to a repository whose visibility could not be checked. They are now held back, with the reason given on every sync.
- **A branch's rules leaked into the main checkout.** A git worktree's branch-only rules now stay in that worktree.
- **An install path could run as shell code.** A path with a backtick or `$` in it ran at every session start. Every path in a hook's command is now quoted.
- **A code repository could be taken as the memory remote.** `harnessmem remote` now refuses a repository that already holds other files, before anything is pushed or pulled.
- **A settled conflict could come back.** `keep` or `approve` on the side you decided against made both sides active. It is now refused; `--instead` switches sides knowingly.
- **`--clean` edited files a repository commits** while the project was read only. It now leaves them alone and says what to do.
- **A typo ran a real sync.** `harnessmem --dryrun` ran a sync; `add --dry-run` saved, and `hooks install --dry-run` wrote settings files.
- **Held text was not always held.** Plainly worded injections ("disregard the rules above", reading `~/.ssh/id_rsa`) are now held, and an ambiguous id no longer prints held text to an agent.
- **An agent in a pseudo-terminal could release held text.** `keep` and `review` took any terminal as a person's. Where Claude Code or Codex says its agent is running the command, it is now refused, and held text is not printed, pseudo-terminal or not.
- **Old project folders named after a path could travel.** A folder from before folders were marked, named after its checkout's path, now stays on its machine like the marked ones.

### Changed: what you will see

- **The block looks different.** There are no heading lines in it any more: a memory written under a heading is `- **Heading**: text`, so the 40-line budget bounds the whole block. Pins and corrections come first. Its last line says "N more memories are not loaded here" instead of "kept on demand".
- **"Over the budget" and "on demand" are told apart.** `sync` and `status` count memories that did not fit as "over the budget", and keep "on demand" for the ones you set aside with `harnessmem on-demand <id>`.
- **Unknown options are rejected.** An option harnessmem does not know, or one missing its value, stops the command and names the nearest real one. A mistyped command gets one line with the nearest command.
- **The checkup can come early.** It comes before the 90 days are up when 25 memories have been learned since the last one, or when pinned memories take more than a quarter of the budget (`checkup_new_memories`, `checkup_pinned_percent`; `0` switches either off). A memory learned recently is not asked about.
- **A conflict offers four choices**, and the one you pick also deletes the losing line from your own file.
- **Harness names mean the same everywhere**: in `--only`, `brief --for` and `hooks install`.
- **Held text at session start.** The agent is offered two answers it can record, drop it or ask later, at most once a fortnight, instead of being told every day to have you run a command.
- **Hooks installed through `npx`** run a copy of that version kept in `~/.harnessmem/local/app/`, so a session start no longer contacts the npm registry.
- **A remote that does not answer** costs 15 seconds once, not 60, and session starts leave it alone for ten minutes after it hangs.
- **`--only` no longer creates files for a harness that is not on this machine.** It narrows a sync to the harnesses you name, and says which of them are not here.
- **Previews of `hooks uninstall` and `uninstall` list exactly what the command changes**, a hook left with only its session-end half included.
- **Paths are shown as they are on this machine.** A memory from a Claude Code project folder is listed by its real path; the store still records the hash. A memory from `AGENTS.md` is no longer described as "AGENTS.md, AGENTS.md".
- **Your files keep their bytes.** A CRLF file keeps its line endings, a file that is not UTF-8 is left alone, adding and removing the block gives back the file you had, and `uninstall` gives settings files back byte for byte and deletes the ones harnessmem created.

### New

- **`--dry-run` on every command** that changes something.
- **The first sync explains itself.** It ends by listing the files it wrote a block into, that a repository's committed files were left alone, which notes are now shared, and that `harnessmem uninstall` takes it all out.
- **Agents are told to ask about hooks.** When an agent runs `harnessmem` or `status` for you and a harness has no session hook, it is asked to put the question to you before installing one, at most once a day. `harnessmem hooks decline` records your no.
- **Run through `npx`**, harnessmem ends output that names a command with a line saying how to type it.
- **On npm the package is `harnessmem-cli`.** The command it installs is `harnessmem`.
- `keep <id> --instead`, `--all-accounts`, and `add` of a known memory applying `--pin` and `--correction` (or bringing back a forgotten one).
- `AGENTS.override.md` is written for Codex, and Gemini CLI gets the full set unless its settings say it reads `AGENTS.md`.
- A memory forgotten on another machine but still written in a file here is pointed out, with the command that deletes it.
- The MCP server keeps answering after a malformed message, and [docs/MCP.md](docs/MCP.md) has a configuration for each client.
- Every command, option and setting is listed in [docs/COMMANDS.md](docs/COMMANDS.md).
