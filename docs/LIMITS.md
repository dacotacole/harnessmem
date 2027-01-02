[← harnessmem](../README.md)

# What it does not do yet

- The conflict check compares wording, not meaning. It catches short statements that choose different tools from one set (pnpm or npm, Jest or Vitest, tabs or spaces), the same statement affirmed in one place and negated in another, and, between two files, the same statement with a different number ("Indent with 2 spaces", "Indent with 4 spaces"). Anything subtler is caught only when an agent notices and reports it.
- Two memories that say the same thing in different words are kept as two. There is no merge suggestion yet.
- Claude Code keeps its notes per checkout. If you have two separate clones of one repository, they share one harnessmem store, and Claude Code in the second clone is briefed on the notes it wrote in the first. Worktrees of one checkout share their notes and are not briefed twice.
- It syncs instructions and memories, not skills, commands or hooks.
- Memories about one folder are loaded for the whole project, not only when working in that folder.
- What counts as general advice, for the loading order and `harnessmem tidy`, is decided by a short list of signs (a path, a command, a number, a capitalized name, a well-known tool, "I" or "we", asking first), not by meaning. A memory that names a lowercase library the list does not know, such as zod written without backticks, can be suggested as general; tidy never changes anything without your answer.
- harnessmem cannot tell that a memory has stopped being true unless something contradicts it, a path it names is gone from the repository, or an agent reports it. Otherwise it can only ask: at most three memories every 30 days, so a large store takes months to go round once, and a memory you have confirmed several times can then be wrong for up to a year before it is asked about again. Which ones come first is decided by a short list of signs of temporary wording ("for now", "until", a date, a version), not by meaning.
- A change of model is noticed only when a harness's settings name the model. One that follows its harness's default changes unseen.
- Codex's own memories are read from files it generates for itself. Codex may change their layout at any time; harnessmem then skips them and says so, until it is taught the new one.
- Codex rewords its memories when it consolidates them. A reworded one is a new memory to harnessmem: one you had forgotten can come back in other words (the note of a whole session does not), and it may repeat what your own files or another agent's notes already say.
- A note Codex made in a folder or worktree that was deleted before harnessmem first saw it cannot be placed in its project, so it is not read. A folder that is there is taken for the project now in it: where you replaced one repository by another at the same path, notes from the first count as the second's.
- When an agent's folder is deleted, what it noted about projects you have not used harnessmem in since is saved for Claude Code only. What Codex's or the Grok Build terminal's own memories say about such a project goes with their folder; their notes about you, and about the projects you did use it in, stay.
- harnessmem can only keep what it has seen. Run it once, in any project, before you delete an agent's folder.
- Antigravity's knowledge items are not read: its documentation names them, but not where or how they are kept. Nor are its `rules.json` files, which can add rules from elsewhere.
- The Grok Build terminal cannot be told anything when a session starts. It is given your preferences as a rules file, with a line saying where the notes about each project are, and reads them if it follows that line.
- Session hooks cover Claude Code, Codex, Grok Build (the app and the terminal) and Antigravity. Each one's start hook has been seen firing in real sessions (see [HOOKS.md](HOOKS.md)). In a Grok Build or Antigravity chat with no project folder open, the hook can only see your user-level memory. Grok Build does not wait for its start hook, so the first message of a chat there may be answered without the briefing; later ones have it. A chat that runs in an app's cloud does not run them at all (see [CLOUD.md](CLOUD.md)).
- What a session start's own sync writes into an agent's files is handed to that session. A line written by a sync running elsewhere in the same moment (the end of another session, say) is not, and is seen from the next session on.
- Claude Code's account identity comes from a file whose layout Anthropic does not document; when it cannot be read, an account is told apart by its folder.
- T3 Code is supported through the agents it runs, not as a harness of its own: its provider-instance settings are searched for account folders, not parsed.
- Windows paths are untested.
