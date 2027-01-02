[← harnessmem](../README.md)

# Session hooks

```console
$ harnessmem hooks install
✓ Claude Code will sync when a session starts and ends (~/.claude/settings.json)
✓ Codex will sync when a session starts and ends (~/.codex/hooks.json)
  Codex skips a new hook until you trust it. In the Codex app: Settings > Hooks (or "Review hooks" by the message box). In the terminal: it asks the next time it starts, or run /hooks there. Trust the two harnessmem entries, then start a new session.
✓ Grok Build (Cursor) will sync when a session starts and ends (~/.cursor/hooks.json)
✓ Antigravity will sync when a session starts (~/.gemini/config/hooks.json)
```

Hooks are installed for whichever of Claude Code, Codex, Grok Build, the Grok Build terminal and Antigravity are on the machine, each in its own config file and format; nothing else in those files is touched, down to its indentation and characters. Name harnesses to install for specific ones (`harnessmem hooks install codex grok-build`). A harness you do not use is never mentioned and never gets a file, even when you name it. A settings file harnessmem cannot read (not valid JSON, comments, a byte-order mark, empty) or does not understand is named, left exactly as it is, and the others are still installed. `harnessmem hooks uninstall` gives each file back byte for byte, and deletes a file harnessmem created that holds nothing else.

Run through `npx`, `hooks install` keeps a copy of that harnessmem version in `~/.harnessmem/local/app/<version>` and points the hooks at it, so a session start does not call npm or the registry, works offline, keeps working when npm's cache is cleared, and stays on that version until you install the hooks again. `harnessmem mcp install t3` points T3 Code at the same copy, and `harnessmem uninstall` deletes it.

At the start of a session harnessmem syncs, hands the agent whatever that sync has just written into files it reads (it has usually read them already), tells it about anything waiting for your review (at most once a day per question) and, when the [memory checkup](COMMANDS.md#the-checkup) is due, gives it up to four of the checkup's questions to ask you (each at most once every two weeks), and briefs it on what your other agents have learned about the project. It does not wait on the network: the store's remote gets four seconds at most (and after it fails to answer in time, session starts leave it alone for ten minutes; a sync at the end of a session or by hand still tries it), the hook is allowed twenty in all, and pushing is left to the end of the session, which runs in the background. A hook never blocks or fails a session; when another sync is already running (two sessions starting together), it waits at most 0.4 seconds, then briefs from what is there and leaves the sync to the other. (A test starts a session with a remote that never answers and holds the hook to that.) Hooks written by an earlier version were allowed a minute; they are tightened the next time `harnessmem hooks install` runs.

## What has been shown to work

A hook has three things that can go wrong, and harnessmem checks each one separately:

| | How you know | Where it is shown |
|---|---|---|
| The entry is in the harness's config file, and points at something that exists | harnessmem reads the file | `harnessmem status`, `hooks status` |
| The command works the way the harness would run it: plain environment, a session-start payload on stdin, output in the shape the harness expects | `harnessmem hooks check` runs each installed hook exactly as written | `hooks check` |
| The harness itself runs it at the start of a real session | a run that was handed session details on stdin by the app, recorded on this machine | `hooks status` |

```console
$ harnessmem hooks check
✓ Claude Code: the hook ran in a plain environment in 0.1s and handed over 212 characters
✓ Codex: the hook ran in a plain environment in 0.1s and had nothing to add
$ harnessmem hooks status
✓ Claude Code: hook installed, last started by Claude Code at 2026-12-10 03:12 UTC
✓ Codex: hook installed, last started by Codex at 2026-12-10 09:40 UTC
```

A run made by `hooks check` is marked as one and never counts as the app running the hook. Where things stand today: Claude Code's hooks have been seen firing in real sessions. So have Codex's (CLI 0.180.0, in an interactive session with the hooks trusted at Codex's own prompt, and in `codex exec`; and the desktop app), with the briefing reaching the model. In January 2027 a new chat in the Grok Build app and one in Antigravity, each on a Mac in a project folder, ran their start hook too, and the agent could quote the briefing: Antigravity's in its first answer, Grok Build's only from the second message on. Grok Build [does not wait](https://docs.grok.com/build/agents-window/hooks) for this hook, so its first message can go out before the briefing is there. The Grok Build terminal's (1.0.122) has been seen firing, though that app shows a session nothing a hook prints. An Antigravity chat set to run remotely is on another machine and does not run the hooks on yours (see [CLOUD.md](CLOUD.md)). Start a session in the app after installing, run `harnessmem hooks status`, and the `?` becomes a `✓` or tells you what to look at. The same goes for a Claude Code or Codex account started by an app such as T3 Code: its hook belongs to that account's folder, and `hooks status` lists it separately.

Where a person declared the hooks themselves in Codex's `config.toml`, harnessmem sees them (status says which file), does not install a second copy, and does not rewrite them; `hooks check` says that one has to be shown by starting a session.

## Looking after itself

The first time you run a sync by hand in a terminal, harnessmem offers once to install the hooks. When an agent runs `harnessmem` or `harnessmem status` for you (no terminal) and a harness on the machine has no session hook, the output ends with a short note asking the agent to put the question to you in its question prompt before it runs `harnessmem hooks install`. The note comes at most once a day, and not again once you have said no: at the terminal, through `harnessmem hooks decline`, or by running `harnessmem hooks uninstall`. After that there is nothing to keep up. A hook written by an older harnessmem (an older version, not the same version installed another way), or pointing at a Node that has since been removed, is flagged in `harnessmem status` and quietly rewritten the next time you run a sync yourself. Old withdrawn memories (ones nobody decided anything about) are cleared out of a store that stays on this machine, and the store is compacted, at the end of sessions. `harnessmem status` ends with a short "Needs attention" list only when something does: a decision waiting on you, a hook that is missing or points at a file that has moved, a remote that cannot be reached or has not received your latest saves.

`harnessmem hooks status` shows which hooks are installed and what the most recent runs did (which project each found, how much it passed on, and whether the end-of-session sync reached the remote), which is the first place to look if an agent seems not to have been told something. `harnessmem brief --for <harness>` shows exactly what a session start would say, questions included, without marking anything as asked.

- Codex runs a new hook only after you trust it. In the Codex app, open Settings > Hooks, or choose "Review hooks" by the message box. In the terminal, it asks the next time it starts, or run `/hooks`; the app has no such command and takes it for a message. Updating harnessmem does not change the hook, so Codex does not ask again, unless harnessmem runs through `npx`, where the hook names the version.
- The Grok Build terminal throws away what a start hook prints, so there the hook only syncs. It runs the hooks in Claude Code's settings as well: with a hook of its own, which `hooks install` gives it, harnessmem's there does nothing; without one, such a run is logged as Grok's and asks you nothing. `hooks install grok` names the terminal, `grok-build` the app.
- The Grok Build app may run Claude Code's hooks too; where it has harnessmem's own, that one does the work. An end hook the app was given before 0.10.0 does not say whose it is, so there the sync at the end of a session may run twice, which does no harm; `harnessmem hooks install cursor` updates it.
- Antigravity has no session-end event, so what a session taught is picked up when the next one starts.
- Other harnesses can call `harnessmem hook start` and `harnessmem hook end` from their own lifecycle hooks. `--format` picks the shape of the output: `claude` (plain text, the default), `codex` (plain text), `cursor` (`{"additional_context": …}`) or `antigravity` (`{"injectSteps": …}`). The project comes from the session details on stdin (`cwd` or a workspace folder), or from `CLAUDE_PROJECT_DIR` or `CURSOR_PROJECT_DIR`, or else the folder it runs in.
