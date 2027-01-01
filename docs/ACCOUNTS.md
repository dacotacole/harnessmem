[← harnessmem](../README.md)

# Work and personal accounts

An agent can be signed in to more than one account on the same machine: Claude Code with `CLAUDE_CONFIG_DIR=~/.claude_work`, Codex with `CODEX_HOME=~/.codex_work`, or simply a different login in the same folder. What you taught your personal setup should not quietly become rules in an employer's account, and what the work account learns should not end up in your personal files or your personal git remote. So harnessmem treats every account as something to be asked about once:

| What harnessmem finds | What it does |
|---|---|
| The agents already on a machine that has used harnessmem before | Carries on exactly as before |
| Another account folder (`~/.claude_work`, `~/.codex-work`, the one `CLAUDE_CONFIG_DIR` names, one added with `harnessmem account add`) | Waits: it neither reads nor writes it until you decide |
| A different login in a folder it already knew (Claude Code's account id changed) | Waits, and takes the managed block out of that folder's `CLAUDE.md`, since those rules were written for the account that used to be signed in |
| A machine that is new to a store kept in a git remote | Waits for every agent on it: nothing from your other machines is handed out until you say so |
| An agent installed after harnessmem was set up | Waits |

You are asked in whichever place you meet it first. **In the account's own session**, the start hook has the agent put one multiple-choice question to you (the same question card used for review): *Keep it separate*, *Same person, share everything*, *Bring over only some preferences*, or *Not now* (asked again tomorrow, not every session). **At a terminal**, `harnessmem sync` or `harnessmem accounts` asks the same thing; `harnessmem status` lists what is waiting.

```console
$ harnessmem accounts
Accounts
  ✓ Claude Code                    ~/.claude                          shares everything with your other accounts  (recognised by its folder)
  ! Claude Code in ~/.claude_work  ~/.claude_work                     new: waiting for you  (recognised by its folder)
  ✓ Codex                          ~/.codex                           shares everything with your other accounts

1 account is waiting for you: nothing from your other accounts is applied to it, and nothing is read from it, until you decide.
$ harnessmem account separate work
```

A **separate** account (a "space") has a store of its own, `~/.harnessmem/spaces/<name>`: it starts empty and learns only from itself. Your preferences are not written into its files, its rules are not written into yours, a conflict is only looked for between memories of the same account, and the memory server (`harnessmem mcp`) shows an agent only its own account's memories. A Claude Code account and a Codex account with the same suffix (`.claude_work`, `.codex_work`) share one space, `work`, and `harnessmem account separate work` (or `bring`, `share`, `ignore`) decides for both. `--name` gives a separate account's space another name. Inside that account's own sessions (where `CLAUDE_CONFIG_DIR` or `CODEX_HOME` names its folder), `harnessmem add` saves to its space, and `list`, `status` and `accounts` show that account only; `--all-accounts` shows every account, and only in a terminal. The space stays on the machine: it is kept out of the store's git remote unless you set `"spaces": { "work": { "sync": true } }` in `config.json`.

To start a separate account with some of your preferences, run `harnessmem account bring work` **in a terminal**; it lists them and you pick by number. `harnessmem account bring work <id>…` brings the ones named, and `--all` brings every one, without asking; add `--dry-run` to see the list first. It is not done inside the session on purpose: whatever a session shows is sent to that account's provider, so the question card never lists your preferences, your other accounts or their folders. It only ever names the account the session is running as.

Notes about a **project** are the project's, whichever account wrote them, so those still flow to the other agents working in that repository (and they still stay off other machines unless you switch the project on). What Codex writes [for itself](HARNESSES.md#codexs-own-memories) is the exception, since it can hold an account of a whole session: a separate account's is not passed on, and a separate account is not told yours. A global file cannot vary by repository, so "my work repos" means "my work account": use the work account for them.

What decides "the same account": for Claude Code, a hash of the account id in the folder's `.claude.json`. Anthropic documents `CLAUDE_CONFIG_DIR` but not the layout of that file, so this is observed behaviour: when it cannot be read, an account is just its folder, and `harnessmem accounts` says which of the two it used for each ("recognised by its sign-in" or "by its folder"). Either way a decision sticks to the account: a different login in a known folder is noticed and asked about, and a login that cannot be read this time keeps the identity it had before. For Codex, the folder. Only the hash is kept, on this machine and, once you have decided, in the store's `config.json` so another machine reaches the same decision about the same account. No email address is stored or shown: a work organisation's name labels its account on this machine, but a personal account's organisation, which Claude Code names after its owner, is shown as plain "Claude Code". `harnessmem account share <account>` joins an account back to the rest; `harnessmem account ignore <account>` leaves it alone for good.

## T3 Code

T3 Code has no memory files of its own: it is a control plane that runs Claude Code, Codex and other agents, and each thread reads that agent's own files, which harnessmem already keeps in step. It points each Claude Code and Codex instance at an account folder of its own (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), which is exactly what the accounts above are keyed on.

- `harnessmem accounts` shows T3 Code when it finds its data folder (`~/.t3`, or the one `T3CODE_HOME` names).
- Account folders T3 Code's settings point at are found and start undecided, like any other new account. harnessmem does not depend on how T3 Code lays out its provider settings: it looks anywhere in `settings.json` for a `CLAUDE_CONFIG_DIR` or `CODEX_HOME` (as a key, or as a name/value pair) and keeps the ones that are existing folders. It reads nothing else from that file and runs nothing. A folder it still misses is added with `harnessmem account add <folder>` (add `--codex` for a Codex folder).
- `harnessmem mcp install t3` adds harnessmem to the `mcpServers` of T3 Code's `settings.json`, so every agent it runs has the memory tools. It only does so when that file exists and is valid, never over a server of the same name, and `harnessmem mcp uninstall t3` takes it out.
- Whether a Claude Code or Codex hook fires inside a T3 Code thread is for `harnessmem hooks status` to show, per account folder, after a thread has run: see [HOOKS.md](HOOKS.md).
