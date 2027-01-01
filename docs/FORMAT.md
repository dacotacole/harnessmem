[← harnessmem](../README.md)

# Store format

The store is a folder of Markdown files. Nothing else is needed to read or write it. Nothing in the store records a format version; this page describes the store as harnessmem 0.8.0 writes it.

```text
~/.harnessmem/
  user/<id>.md                    Memories that apply in every project
  user/INDEX.md                   One line per memory in the folder, for an agent to search
  projects/<project>/<id>.md      Memories for one project, with its own INDEX.md
  projects/<project>/.origin      Which project the folder belongs to
  spaces/<name>/<id>.md           Memories of an account kept separate (its project notes go in projects/)
  config.json                     Settings; written the first time a setting changes
  .gitignore                      Written when the store has a git remote: what never leaves this machine
  local/                          This machine's own state; never synced
```

`<project>` is the project's git remote (host and path, with every character that is not a letter or digit replaced by `-`), so the same repository on two machines shares one folder. A project without a remote is named after its absolute path instead. Two different remotes can give the same folder name (`acme/web-app` and `acme-web/app`), so each folder holds a `.origin` file with what it really belongs to: `url:github.com/you/api` for a remote, or `path:/home/you/api` for a project without one. Set `HARNESSMEM_STORE` to move the store.

The store can be a git repository with a remote, to share your preferences between machines; [MACHINES.md](MACHINES.md) says what travels. What a remote never receives is listed in the store's `.gitignore`: `local/`, half-written files, the project folders that are not switched on for sync, and spaces that are not.

What `local/` holds, all of it about this machine only:

| File | What it is |
|---|---|
| `machine.json` | A random id for this machine. |
| `accounts.json` | The account folders found here and what was decided about each. |
| `projects.json` | Which checkout on this machine belongs to which project folder in the store. |
| `sources.json` | Where a source file really is, when the store records it under a hash. |
| `homes.json` | Which folder each agent's was at the last sync, to tell one that was deleted and made again from one in which a file was deleted. |
| `claude-notes.json` | A copy of the notes Claude Code keeps on your projects, with credentials taken out, for [when its folder is deleted](HOW-IT-WORKS.md#leaving-an-agent). Only your user can read it. |
| `paths.json` | What git said about the paths memories mention, per commit, so it is not asked again. |
| `usage.json`, `lookups.json` | How often, and when, agents looked each memory up. |
| `asked.json` | When each question was last put to you at a session start. |
| `stats.json` | Review statistics: how many flags led to a change. |
| `checkup.json`, `models.json` | When the last checkup was, which questions it has already put to you, and the model each harness was last seen set to. |
| `forgotten.json` | Memories forgotten on this machine, so they are not reported as forgotten elsewhere. |
| `visibility.json` | Whether each project's repository was found public or private, and when that was checked. |
| `remote_hung.json` | When the store's remote last failed to answer, so session starts leave it alone for ten minutes. |
| `hooks.log` | The most recent hook runs, for `harnessmem hooks status`. |
| `sync.lock` | Present while a sync runs, so two syncs never run at once. |
| `app/<version>/` | A copy of harnessmem kept for hooks installed through `npx`. |

`config.json` holds the settings listed in [COMMANDS.md](COMMANDS.md#settings). Under `projects`, each project's entry is keyed by its folder name in `projects/`; there, `cloud_preferences_public: true` records that you published your general preferences with `--even-if-public`, so later syncs do not hold them back from that repository.

## A memory

```markdown
---
id: 3010ea8c
status: active
created: 2026-12-02T14:55:07.512Z
confirmed: 2026-12-07T09:12:44.001Z
source: claude-code
source_file: ~/.claude/CLAUDE.md
origin: 27290974
section: Preferences
---
Always use pnpm, never npm.
```

| Field | Meaning |
|---|---|
| `id` | First 8 hex characters of the SHA-256 of the normalized text. Normalizing strips a leading list marker, collapses whitespace, drops trailing `.` or `;` and lowercases, so the same memory found twice has one id. |
| `status` | `active` (shared), `flagged` (held: conflict, out of date or reported), `quarantined` (held: possible injection), `retired` (its source no longer says it; returns if a source says it again) or `forgotten` (kept as a tombstone so it is not imported again; `harnessmem add` of the same text brings it back). |
| `created` | ISO 8601 time the memory was first seen. |
| `confirmed` | ISO 8601 time a person last decided about it: in review, in a checkup, or by pinning, unpinning, `on-demand` or `load`. The checkup does not ask about it again for a period, and "still true?" waits as long again as the memory had lasted by then (30 days to a year). |
| `source` | The harness it was first seen in, `you` for `harnessmem add`, or the MCP client's name. |
| `source_file` | The file it was first seen in. For a note Claude Code keeps in a project's memory folder that joins your general preferences, the folder's name (which holds the project's full path) is replaced by a short hash, and the real path is kept in `local/sources.json`, and commands on this machine show that real path. |
| `origin` | A short hash of the machine, and for a project the checkout, that imported it (a git worktree counts as the checkout it was made from). Only that origin may retire it. `kept` when the agent's folder it came from was deleted: nothing retires it until a file says it again. |
| `section` | The heading it sat under, if any. A block writes it in bold in front of the memory. |
| `title` | A one-line description, for a note that has one (Claude Code's memory files do). A long note is listed by it. |
| `kind` | `correction` for something the user had to correct (loaded first); `agent-correction` when an agent labelled its own note that way (recorded, not loaded first); `session` for a note about one past Codex session (never written into a block unless pinned). |
| `personal` | `true` when it came from a private source; kept out of git-tracked files unless shared. |
| `agents_own` | `true` when an agent wrote it for itself, in files of its own (Codex's and the Grok Build terminal's memories). Never written into git-tracked files or published to a project's notes branch, and loaded after what the user wrote. |
| `no_cloud` | `true` when the user keeps this note off the project's notes branch for cloud sessions. |
| `pinned` | `true` when the user wants it loaded into every conversation regardless of the budget. |
| `on_demand` | `true` when the user chose to stop loading it. It stays in `INDEX.md` and in search, is never written into a block, and is not withdrawn when its source line is deleted. |
| `flags` | Which quarantine checks it tripped, and `secret` when a credential was removed from it (that alone does not hold it). |
| `approved` | `true` once a person has released it from quarantine. |
| `flag` | Why it is held: `conflict`, `stale` or `reported`. |
| `flag_with` | For a conflict, the id of the memory it contradicts. |
| `flag_note` | The topic of the conflict, the missing path, or the name of the agent that reported it. |
| `flag_reason` | What the reporting agent gave as its reason. Shown to the person at a terminal only. |
| `snoozed` | ISO 8601 time until which the user asked not to be prompted about it; it stays withheld meanwhile. |
| `settled` | Decisions already made, so the same flag is not raised again: `conflict:<id>`, `stale:<path>`. |

Frontmatter is flat `key: value` lines, not full YAML. The body is the memory, verbatim, except that anything shaped like a credential is replaced with `[redacted]` before it is written.

## The managed block

In a harness's file, harnessmem owns only the text between `<!-- harnessmem:start` and `<!-- harnessmem:end -->`. It ignores that block when reading, so what it wrote is never imported back. A harness that loads a folder of rules gets a file of its own instead (`.cursor/rules/harnessmem.mdc`, for example), which harnessmem owns whole. What the block looks like is shown in [HOW-IT-WORKS.md](HOW-IT-WORKS.md).

## The notes branch

When cloud notes are switched on for a project, its private notes are published to a branch of the project's own repository (default `harnessmem-notes`). The branch shares no history with the code.

```text
README.md            What the branch is, and how a cloud session leaves a note
INDEX.md             One line per note; short notes in full, longer ones by title
notes/<id>.md        The full text of a longer note
PREFERENCES.md       The owner's general rules, if they chose to include them
inbox/<name>.md      Notes left by a cloud session, imported and removed on the next local sync
```
