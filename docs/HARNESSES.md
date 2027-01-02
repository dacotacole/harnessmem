[← harnessmem](../README.md)

# Harness notes

Paths and loading rules as documented by each harness in December 2026. "Unverified" means harnessmem's behaviour rests on something other than the harness's own documentation, so harnessmem only uses the file if it already exists.

What harnessmem writes, it writes as one marked block at the end of the file, or, where the harness loads a folder of rules, as a file of its own that harnessmem owns whole. A user-level file is created only when the harness's folder exists. A file in a project is written only when git ignores it or the project is switched on (`harnessmem project on`). There, a file for a harness that also reads `AGENTS.md` carries only what `AGENTS.md` does not. `harnessmem --dry-run` lists every file it would write on your machine. The `AGENTS.md` of a project is written for the harnesses that read it, and created when Codex, opencode or the Grok Build terminal is installed.

| Harness | Source | What harnessmem writes | Notes |
|---|---|---|---|
| Claude Code | https://code.claude.com/docs/en/memory | `~/.claude/CLAUDE.md` (or `CLAUDE.md` in another account's folder). In a project, `CLAUDE.md`, but not created while `AGENTS.md` is the file Claude Code reads there. | Reads `AGENTS.md` only when the project has no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md`; harnessmem does not create a `CLAUDE.md` in that case. Auto-memory lives in `~/.claude/projects/<project>/memory/` as one file per memory plus a `MEMORY.md` index; harnessmem reads the memory files and skips the index. The folder-name encoding is observed, not documented. Claude Code keeps one such folder per checkout and shares it with that checkout's git worktrees, so harnessmem resolves a worktree to its main checkout (following `gitdir` and `commondir`; a submodule stays its own project). A second, separate clone of the same repository has its own empty folder, so Claude Code there is briefed on the notes written in the first clone, labelled as coming from another checkout. |
| Codex | https://learn.chatgpt.com/docs/agent-configuration/agents-md | `~/.codex/AGENTS.md`, or `AGENTS.override.md` there when it exists. In a project, `AGENTS.md`, and `AGENTS.override.md` when it exists. | `AGENTS.override.md` wins over `AGENTS.md` in the same folder; harnessmem writes to whichever is in effect. In a project, the other harnesses still read `AGENTS.md`, so it is read and written as well, and the override gets what Codex would otherwise miss. Codex's own memories are read, never written: see [below](#codexs-own-memories). |
| opencode | https://opencode.ai/docs/rules/ | `~/.config/opencode/AGENTS.md`, but not created while `~/.claude/CLAUDE.md` exists. In a project, `AGENTS.md`. | Falls back to `~/.claude/CLAUDE.md` when it has no global `AGENTS.md`; harnessmem does not create one over that fallback. |
| Gemini CLI | https://geminicli.com/docs/cli/gemini-md/ | `~/.gemini/GEMINI.md`. In a project, `GEMINI.md`. | Does not read `AGENTS.md` unless configured, so it gets its own `GEMINI.md` block. |
| Antigravity | https://antigravity.google/docs/rules.md | The same files as Gemini CLI. | Shares `~/.gemini/GEMINI.md` with Gemini CLI, and reads `AGENTS.md` and `GEMINI.md` in a project (not `CLAUDE.md`). When it is installed and Gemini CLI is not (no `~/.gemini/settings.json`), harnessmem writes to a project's `GEMINI.md` only what `AGENTS.md` does not carry. Gemini CLI reads `AGENTS.md` only when its `context.fileName` setting names it, so that setting decides whenever Gemini CLI is there. What only Antigravity reads is read too: see [below](#what-antigravity-was-taught). |
| Grok Build (formerly Cursor) | https://docs.grok.com/build/agents-window/rules | Nothing at user level, where its rules are not in a file: your preferences are told at session start instead, within the usual budget. In a project, `.cursor/rules/harnessmem.mdc` (a file of its own) when the project has a `.cursor` folder. | The Cursor app is now documented as Grok Build; its files are still under `.cursor`. Reads `AGENTS.md`. harnessmem writes `.cursor/rules/harnessmem.mdc` only for memories `AGENTS.md` does not carry. `.cursorrules` is read if present (unverified as still supported). User rules are not on disk. |
| GitHub Copilot | https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions | `~/.copilot/copilot-instructions.md`. In a project, `.github/copilot-instructions.md` only when it already exists. | Reads `AGENTS.md`. Copilot Memory is stored by GitHub, not locally, so it is out of reach. |
| Windsurf / Devin Desktop | https://docs.devin.ai/desktop/cascade/memories | `~/.devin/global_rules.md`, and `~/.codeium/windsurf/memories/global_rules.md` only when it already exists. In a project, `.devin/rules/harnessmem.md` (a file of its own) when the project has a `.devin` folder, otherwise `.windsurf/rules/harnessmem.md` when it has a `.windsurf` folder. | Reads `AGENTS.md`. The legacy `~/.codeium/windsurf/memories/global_rules.md` is unverified. |
| Grok Build terminal | https://github.com/xai-org/grok-build (user guide, chapters 12 and 13) | `~/.grok/rules/harnessmem.md` (a file of its own). | Reads `AGENTS.md` and `CLAUDE.md` in projects. Its own memories are read: see [below](#the-grok-build-terminals-own-memories). No hook can tell a session anything at its start, so the file ends with a line saying where the notes about each project are. |
| Cline | https://docs.cline.bot/features/cline-rules | Nothing of its own. | Reads `AGENTS.md`; its rule files are read only. |
| T3 Code | https://github.com/pingdotgg/t3code | Nothing of its own. `harnessmem mcp install t3` adds one entry to its `settings.json`. | Not a memory source: a control plane (a Node WebSocket server and UI) that runs provider CLIs (Claude Code, Codex, OpenCode, Grok Build, Antigravity and any ACP agent) and has no instruction or memory files of its own, so its threads read each agent's own files. Its data folder is `~/.t3` (`T3CODE_HOME` or `--base-dir` overrides it); `userdata/settings.json` accepts `mcpServers` (`{ "command", "args" }` or `{ "url", "headers" }`, names of lower-case letters, digits, `-` and `_`, 48 at most, no secrets). Several accounts of one agent are separate provider instances, each with its own `CLAUDE_CONFIG_DIR` (for example `~/.claude_personal`) or `CODEX_HOME` (a "shadow home" such as `~/.codex_personal`); T3 Code deliberately has no automatic account switcher. harnessmem does not depend on T3's provider-instance schema (it was not verified): it searches `settings.json` for any `CLAUDE_CONFIG_DIR` / `CODEX_HOME` and offers the folders it finds as new accounts (see [ACCOUNTS.md](ACCOUNTS.md)); `harnessmem account add` covers any other. |

## Accounts

| Harness | Where one account lives | How accounts are told apart | Source |
|---|---|---|---|
| Claude Code | The config directory: `~/.claude`, or the one `CLAUDE_CONFIG_DIR` names. It holds that account's settings (and hooks), session history, credentials and auto-memory (`projects/<project>/memory/`) | A hash of `oauthAccount.accountUuid` in the directory's `.claude.json` (`~/.claude.json` for the default one). Anthropic documents `CLAUDE_CONFIG_DIR` as relocating the personal settings, session history and `.claude.json`, but not the layout of that file; when the id cannot be read, the account is the directory | https://code.claude.com/docs/en/claude-directory.md, https://code.claude.com/docs/en/authentication.md |
| Codex | `~/.codex`, or the one `CODEX_HOME` names (`AGENTS.md`, `hooks.json`, `config.toml`, `auth.json`) | The directory only: its `auth.json` is never read | https://learn.chatgpt.com/docs/agent-configuration/agents-md |

A hook process inherits its parent's environment, so a hook run by an account launched with `CLAUDE_CONFIG_DIR` set can tell which account it belongs to from that variable. Where the user-level `CLAUDE.md` and `rules/` live for such an account is not stated in Anthropic's documentation; harnessmem uses `<config dir>/CLAUDE.md` and `<config dir>/rules/`, the same layout as the default.

## Session hooks

| Harness | Config file | Events used | How a start hook reaches the agent | Source |
|---|---|---|---|---|
| Claude Code | `~/.claude/settings.json` | `SessionStart`, `SessionEnd` | Plain output is added to the conversation | https://code.claude.com/docs/en/hooks.md |
| Codex | `~/.codex/hooks.json` | `SessionStart`, `SessionEnd` | Plain output is added as developer context. New hooks must be trusted: in the app under Settings > Hooks; in the terminal Codex asks the next time it starts, or run `/hooks`. An end hook gets 3 seconds at most. | https://learn.chatgpt.com/docs/hooks |
| Grok Build (formerly Cursor) | `~/.cursor/hooks.json` (`"version": 1`) | `sessionStart`, `sessionEnd` | JSON: `{"additional_context": "..."}` | https://docs.grok.com/build/agents-window/hooks |
| Grok Build terminal | `~/.grok/hooks/harnessmem.json` | `SessionStart`, `SessionEnd` | It does not: what a start hook prints is thrown away. The hook only syncs. It also runs the hooks in `~/.claude/settings.json`, where harnessmem's then does nothing, so that a session syncs once, and still does when Claude Code is uninstalled | https://github.com/xai-org/grok-build (user guide, chapter 10) |
| Antigravity | `~/.gemini/config/hooks.json` | `SessionStart` (there is no session-end event) | JSON: `{"injectSteps": [{"systemMessage": {"systemMessage": "..."}}]}` | https://antigravity.google/docs/hooks |

Which of these has been seen firing in a real session, and how to check on your own machine, is in [HOOKS.md](HOOKS.md). As of this writing Claude Code's, Codex's and the Grok Build terminal's have; the others are written from the documentation above and pass `harnessmem hooks check`.

End hooks hand the sync to a background process and return at once, because harnesses allow them between one and three seconds.

A start hook that has decisions for the user names the harness's question tool, so the agent shows a multiple-choice prompt instead of printing the notice: `AskUserQuestion` (Claude Code), `request_user_input` (Codex), `AskQuestion` (Grok Build). The Codex and Grok Build names were read from the installed apps in December 2026, not from their documentation. Antigravity's is not known, so it is told to use whatever question prompt it has.

## Codex's own memories

Codex can remember by itself. It is off by default (`[features] memories = true` in `~/.codex/config.toml`, which its settings and `codex features enable memories` write), and it writes a session's memories only after that session has been idle for some hours, so they arrive a little later than the session. harnessmem passes them on while that line is there: switch them off in Codex and it stops, as it does with `[memories] use_memories = false`. [Its documentation](https://learn.chatgpt.com/docs/customization/memories) names two folders and says to treat the files in them as generated; their layout is taken from [Codex's source](https://github.com/openai/codex/tree/main/codex-rs/memories) (read in December 2026, and checked against files written by Codex CLI 0.180.0 for the second folder).

| Folder | What harnessmem reads | Where it goes |
|---|---|---|
| `~/.codex/memories/` | `MEMORY.md`: the user preferences, reusable knowledge and failures of each task group about this project | The project's notes |
| `~/.codex/memories_v2/` | `rollout_summaries/`: the 10 latest session notes of this project, each one note, told by its title | The project's notes |
| Both | `memory_summary.md`: its "User preferences" only, not its profile of you or its tips to itself | Your preferences, in every project |

- **One folder at a time**, the one Codex uses: what `memories.version` in its `config.toml` says, else `memories/` where it exists, else `memories_v2/`. When that changes, what came from the other is withdrawn.
- **Which project a note is about** comes from the folder Codex recorded with it. A subfolder, a worktree or another clone of the same repository counts as the project; a repository inside it does not. Once a folder is gone, a note from it counts only if harnessmem had seen it as part of the project, and only for what happened there up to about then. Where one task group covers work in several projects, only what was learned in this one is taken. A note that cannot be placed is not read.
- **What came from Claude Code is left out.** Codex's `/import` copies Claude Code's notes and chats into its own memories, and lists them in `~/.codex/external_agent_session_imports.json`. What rests only on those is skipped, so it does not come back as Codex's. An imported chat you carried on in Codex counts as Codex's.
- **Session notes are history, not rules.** They are told at session start and found by searching, never loaded into every conversation (unless you pin one), and neither the checkup nor the conflict check asks about them. One that reads like an instruction to an agent is left with Codex.
- **They stay out of your repositories.** Nothing Codex wrote for itself is written into a file a repository shares, or published to its notes branch for cloud sessions, whatever is switched on. Between your own machines, the preferences travel like every other preference if you set up a [private remote](MACHINES.md), and the project notes if you turn that project's sync on.
- **Your own rules come first.** When there is no room for everything, what you wrote is loaded before what Codex concluded. A line you also write in a file of yours is yours from then on.
- **A separate account's stay with it.** Of a project, only the notes of the Codex accounts you share everything with are read, and a [separate account](ACCOUNTS.md) is not told them. While you have one, a project's own files neither hold them nor say what one under review is about, since every account that works there reads those.
- **Codex's own upkeep is left alone.** Codex tidies these folders up in sessions of its own; the session hook does nothing in those.
- **A layout harnessmem does not recognise is skipped**, and a sync says so. Where only a part of a file is, the rest is read. What it learned earlier stays. So does what it learned from a Codex you have [since uninstalled](HOW-IT-WORKS.md#leaving-an-agent). Codex's own "reset memories" does withdraw it.

## The Grok Build terminal's own memories

Grok can remember by itself: `[memory] enabled = true` in `~/.grok/config.toml`, off by default. Its [user guide and source](https://github.com/xai-org/grok-build) describe two layouts, read here in December 2026 and checked against Grok Build 1.0.122.

| Folder | What harnessmem reads | Where it goes |
|---|---|---|
| `~/.grok/memory/` | `MEMORY.md`, and the one in the project's folder there | Your preferences, and the project's notes |
| `~/.grok/memory-v2/` | `topics/`, one file per subject, under `global/` and under the project's folder in `workspaces/` | The same |

- **One layout at a time**: the second with `[memory_v2] enabled = true`, the first with `false`. Where neither is said Grok decides that elsewhere, so the one it wrote to last is taken. While the second holds nothing yet, the first is read. Switch Grok's memory off (`[memory] enabled = false`) and harnessmem stops passing on what either holds.
- **Which project** is told by the folder's name, which Grok makes from the remote's `org/repo` (or the project's path when it has no remote; what was learned from there stays when it gains one). Two repositories with the same `org/repo` on different hosts share one folder in Grok, so they share its notes here too.
- **Not read:** session logs, generated indexes, and new notes Grok has not sorted into topics yet. In the second layout `/remember` adds one of those, so it arrives after Grok's next consolidation (`/dream`).
- **They stay out of your repositories**, as Codex's do: what Grok noted about a project, and its topics, are never written into a file a repository shares or published to its notes branch, and a separate account is not told the notes about a project.
- **`~/.grok/memory/MEMORY.md` is yours.** `/remember` writes there what you ask Grok to keep for every project, so it counts as your own: it is shared like any rule of yours, and `harnessmem forget --clean` can take a line out of it.
- Grok prints "Hooks loaded with … errors" at its start when `~/.cursor/hooks.json` has hooks in it, harnessmem's or anyone's. It means only that it leaves the Grok Build app's hooks alone.

## What Antigravity was taught

Antigravity's `/learn` command saves a correction as a rule, after you approve it. Those files, and the others [only Antigravity reads](https://antigravity.google/docs/rules), are read. harnessmem writes nothing into them; they are yours, so `harnessmem forget --clean` can take out a line you dropped, or a rule file that holds nothing else:

- for every project: `~/.gemini/AGENTS.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/GEMINI.md` and `~/.gemini/config/rules/`
- in a project, where Antigravity is on this machine (or was, when something was learned from that file): `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/` and the older `.agent/rules/`

A rule that applies to some files, or in some situation, is passed on with that in front of it, as one sentence (`For files matching *.sql: Upper-case the keywords.`). One you call up by hand (`trigger: manual`), one without a valid trigger, and one whose condition takes more than 400 characters are not passed on. Skills that `/learn` saves are not synced.

## Other memory sources

### Alongside ai-memory

If you run [ai-memory](https://github.com/akitaonrails/ai-memory), harnessmem reads its cross-project profile (the `profile/` folders under `~/.local/share/ai-memory/wiki/`) as user-level memory, so what it has learned about how you work also lands in each harness's own rules file. It is read only, and its per-project session pages are left alone. Set `"ai_memory": false` in `~/.harnessmem/config.json` to turn this off, or give a path if your data directory is elsewhere.

Already keep memories in a folder of Markdown files, such as the `memory/` folder of a "brain" repository? Add it as a read-only source in `~/.harnessmem/config.json`:

```json
{ "extra_sources": ["~/brain/memory"] }
```
