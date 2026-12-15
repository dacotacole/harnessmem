# Security

harnessmem reads and writes the files your coding agents load at the start of every session, so a flaw in it can matter. [docs/SECURITY.md](docs/SECURITY.md) describes what it guards against and where its limits are.

## Reporting a vulnerability

Please do not open a public issue for something that could put other people's files, credentials or agents at risk.

Use **Report a vulnerability** on this repository's [Security tab](https://github.com/dacotacole/harnessmem/security/advisories/new). It opens a private report that only the maintainer sees.

Say which version you ran (`harnessmem --version`), your operating system and Node version, and the steps that show the problem. If a real credential or a private note is involved, describe it instead of sending it.

This is a one-person project, so allow a few days for a reply. A fix is released as a new version on npm, and the changelog says what was fixed.

## Supported versions

The latest release on npm.
