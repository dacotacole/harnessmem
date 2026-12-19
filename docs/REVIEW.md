[← harnessmem](../README.md)

# Review: flag rarely, hold until settled

A flag you stop reading is worse than no flag, so the bar is high. Only three things raise one:

| Flag | When | Example |
|---|---|---|
| Conflict | Two short memories that cannot both be true: one chooses what the other rules out, or the same statement affirmed and negated | "Use pnpm." and "Use npm." |
| Out of date | A project memory names a path that the repository's history once contained and that is now gone | "Handlers live in `src/handlers`." |
| Reported | An agent says, with a specific reason, that a memory was wrong when it relied on it | via the `memory_flag` tool |

Age alone never raises a flag, and memories never expire. A memory nobody has decided about for a while is only ever asked about: every 30 days a few of them are put to you as ["still true?"](COMMANDS.md#still-true), and nothing is held back while a question waits. Similar wording does not raise one either: "Use pnpm" next to "Use pnpm for installs" is left alone.

A flagged memory is **withdrawn from every harness** until you decide, and the block says what topic is under review so an agent asks instead of guessing. Everything else keeps working; you can ignore the review list for as long as you like.

## How you are asked

You should not have to remember to check. A conflict reaches you in whichever of these comes first:

- **The agent asks you when a session starts.** The start hook gives the agent both sides, where each came from, and the command that records each answer, and tells it to put the question to you in the harness's own question pop-up, by the tool's name where harnessmem knows it, instead of printing the notice in the chat. A conflict comes with four choices, since such a pop-up takes two to four: A is right, B is right, both are true, or not now. Choosing one side also deletes the other's line from your own file, and the choice says which file and line. New wording, or "one is for this project only", you give as your own answer, and the agent is told the command for each. Your answer is recorded and the question is not asked again.
- **A pop-up from the live connection.** If an agent saves a memory that contradicts an existing one, and the app supports MCP's ask-the-user request, you get a picker straight away: keep the new one, keep the existing one, both are true, or decide later.
- **`harnessmem review`** walks through everything waiting, one answer each (type it and press Enter):

```console
$ harnessmem review

1 of 1. These contradict each other (pnpm or npm), all projects:
   1. Use pnpm.
      (Claude Code, ~/.claude/CLAUDE.md, 2026-12-11)
   2. Use npm.
      (Codex, ~/.codex/AGENTS.md, 2026-12-11)
   [1] keep first  [2] keep second  [b] both true  [e] rewrite as one  [p] one is for this project only  [l] later  [s] skip  [q] quit
   > 1
   Kept 962d1974 and forgot 1f2eaf24.
   It is still written in ~/.codex/AGENTS.md, line 1:
      - Use npm.
   Delete it there too? [y/N] y
   Deleted.
You (all projects)
  → updated ~/.claude/CLAUDE.md (1 shared, Claude Code)
  → updated ~/.codex/AGENTS.md (3 shared, Codex)
  → updated ~/.gemini/GEMINI.md (4 shared, Gemini CLI / Antigravity)

Nothing is waiting for review.
```

The outcomes:

| Choice | What happens |
|---|---|
| Keep one | The other is forgotten |
| Both true | Both return; the pair is never flagged again |
| Rewrite | Both are replaced by one memory in your words ("pnpm, except npm in the legacy folder") |
| One is for this project only (offered inside a project) | That one moves to the project; the other stays your general preference. A session in that project is told to follow the project's one there, in place of the general one |
| Later | It stays withheld and you are not asked again for a week |

- Text held as possible prompt injection is shown only at a terminal, and not to an agent whose harness says it is running the command (even in a pseudo-terminal), and sharing it takes typing "yes" after `k`, not `k` alone. An agent can drop it or put it off for you, never share it. This guards against an agent releasing it by mistake or because the text told it to; it is not a wall against a program determined to fake a terminal ([more](SECURITY.md)).
- A conflict is one item to review, not two.
- Decisions stick: a pair you keep both of, or a reference you confirm, is not flagged again. The side you chose against stays forgotten: `harnessmem keep` on it is refused with what you decided and when, and `harnessmem keep <id> --instead` switches sides, forgetting the one you kept before.
- A flag lifts by itself when its cause goes away (the path comes back, or the other side is forgotten).
- A project rule that contradicts one of your general preferences is not a conflict: the project's rule applies in that project, and nothing is flagged.
- `harnessmem review` reports how many flags led to a change and how many you dismissed, so you can tell if the checks are too loose.

When a memory loses, harnessmem withdraws it from the blocks it writes, but the text that first taught it is still in some harness's own file. The walk-through shows you that text and asks before deleting it (`--clean` does the same from a single command). It handles a single line, a multi-line entry, or a file that is one whole memory (such as the memory files Claude Code writes itself, along with their line in its index). The [checkup](COMMANDS.md#the-checkup) offers the same for a memory you set to on demand. These are the only times harnessmem edits your own text, and only on a yes. A repository's committed files (AGENTS.md, CLAUDE.md and the like) are left alone while the project is read only, `--clean` included: harnessmem says the line is still there, and you edit and commit the file yourself, or switch the project on with `harnessmem project on` first.
