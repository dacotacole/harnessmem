// The text of `harnessmem --help`.
import { WRITTEN } from './adapters.js';

export const HELP = `harnessmem: one memory, every coding agent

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
  --only <a,b>              Write only to these harnesses, of those on this machine (${WRITTEN.join(', ')}; also claude, grok-build, antigravity)
  --user | --project        Limit to one scope
  --share                   Also write personal memories into files your team shares through git
  --offline                 Skip the git remote for this run
  -h, --help                Show this help
  -v, --version             Show the version (also: harnessmem version)
`;
