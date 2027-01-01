# Instructions for coding agents

These rules are for every agent and harness that works in this repository: Claude Code, Codex, Cursor, Antigravity, Gemini CLI, Copilot, Windsurf and any other. `CLAUDE.md` and `GEMINI.md` import this file, so there is only one copy of the rules.

There are two sets of rules below. **Rules for everyone** apply to every change. **Only for maintainers' agents** applies only when the person you work for maintains this repository (they can push to it) and has told you so. If you cannot tell, you work for an outside contributor: follow **Rules for everyone** and skip the maintainers' section entirely.

## Rules for everyone

1. **A branch of your own**, from the latest `main`, named `<type>/<description>`. The type is one of `feat`, `fix`, `chore`, `docs`, `refactor`, `perf`, `test`, `style` or `build`. The description is a few lowercase words joined by hyphens, such as `fix/worktree-memory-folder`. If your harness named the branch for itself (`claude/…`, `codex/…`, `cursor/…`), rename it.
2. **Commit as the person you work for**, with their own name and email, as already set in their git configuration. Never set or change `user.name`, `user.email` or commit signing for them, and never commit under the name or address of a maintainer or of anyone else. Do not add `Co-authored-by:` lines.
3. **Nothing private in a commit.** No env files, keys, tokens or login files, and no notes from anyone's home folder. A made-up credential in a test is written in two pieces (`'sk_' + 'live_…'`), so that nothing in the repository is shaped like a real one. `test/repo-hygiene.test.js` checks all of this.
4. **Run the tests**: `npm test` (it is `node --test`; there are no dependencies to install). There is no CI.
5. **Open a pull request from your fork** into `main`. Its title is `<type>: <description>`, such as `feat: memory checkup every 90 days`. Its description says what changed and why and, for a new or changed harness, links the harness's own documentation.
6. **Do not merge, and do not push to this repository's branches.** A maintainer reviews and merges pull requests.
7. Do not add GitHub Actions workflows or any other CI configuration.

## Only for maintainers' agents

Skip this section unless you work for a maintainer, as described at the top. These rules replace rules 2, 5 and 6 above.

1. **Your own worktree.** Make every change in a git worktree of your own, on a new branch from the latest `main`. Never work in the main checkout or on `main` itself, so agents working at the same time do not touch each other's files. Use your harness's worktree feature, or:

   ```bash
   git fetch origin main
   git worktree add ../harnessmem-<description> -b <type>/<description> origin/main
   ```

2. **Commit identity:** a maintainer is the only author of their own work. Every commit's author and committer is that maintainer, under their GitHub name and their private GitHub address, which ends in `@users.noreply.github.com` (`git log --format='%an <%ae>' origin/main | grep noreply | sort -u` lists the ones in use), and no `Co-authored-by:` lines. Never use a maintainer's personal address, wherever you find one: this repository is public. Never commit under an agent's own name or address, which some hosted environments set by default: before the first commit in a clone or worktree, check `git config user.name` and `git config user.email`, and set them if they are not the maintainer's. Passing `--author` alone is not enough, because it leaves the committer unchanged. Do not sign commits with a key that is not the maintainer's own either, since on the maintainer's commits it shows as "Unverified". Turn it off with `git config commit.gpgsign false`.
3. **Pull request before `main`.** Run `npm test`, then push the branch to this repository and open a pull request into `main`. Nothing reaches `main` without one.
4. **Merge only when the maintainer says to**, and only after `npm test` passes on the branch as it will land. Merge by fast-forwarding `main` to the branch, so `main` stays linear and the commits keep their author:

   ```bash
   git fetch origin main
   git rebase origin/main && git push --force-with-lease   # only if main has moved
   git push origin <type>/<description>:main
   ```

   GitHub then marks the pull request as merged. Do not use GitHub's merge buttons. A merge commit breaks the linear history, rebase and squash rewrite the commits, and a squash can add co-author lines.
5. **Merging an outside contributor's pull request** keeps their authorship: fetch it (`git fetch origin pull/<n>/head:<type>/<description>`), rebase it onto `main` without changing its author, run `npm test`, and fast-forward as above, only when the maintainer says to. Never rewrite a contributor's commits to a maintainer's identity.
6. **Clean up.** Delete the merged branch on GitHub and remove your worktree with `git worktree remove`.
7. `npm publish` runs the tests again first.
