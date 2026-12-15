[← harnessmem](../README.md)

# Live memory over MCP

A sync is a batch step. To let an agent save and look up shared memory during a session, add harnessmem as an MCP server. Each app keeps its servers in its own file and shape (as documented by each in December 2026):

The snippets below start the server with `npx -y harnessmem-cli mcp`, which needs nothing installed but may fetch it from npm (the package is `harnessmem-cli`; the command it installs is `harnessmem`) when it is not in npm's cache. With harnessmem installed (`npm install -g harnessmem-cli`), use `harnessmem` as the command and `mcp` as its only argument instead.

**Claude Code** (`.mcp.json` in a project), **Grok Build** (`~/.cursor/mcp.json`), **Gemini CLI** (`~/.gemini/settings.json`), **Antigravity** (`~/.gemini/config/mcp_config.json`), **Windsurf** (`mcp_config.json`, opened from Cascade's MCP settings) and **T3 Code** (`harnessmem mcp install t3` does it for you):

```json
{ "mcpServers": { "harnessmem": { "command": "npx", "args": ["-y", "harnessmem-cli", "mcp"] } } }
```

Claude Code can also add it for every project with `claude mcp add --scope user harnessmem -- npx -y harnessmem-cli mcp`.

**Codex** (`~/.codex/config.toml`, or `codex mcp add harnessmem -- npx -y harnessmem-cli mcp`):

```toml
[mcp_servers.harnessmem]
command = "npx"
args = ["-y", "harnessmem-cli", "mcp"]
```

**opencode** (`opencode.jsonc`; the command is one list):

```json
{ "mcp": { "servers": { "harnessmem": { "type": "local", "command": ["npx", "-y", "harnessmem-cli", "mcp"] } } } }
```

**VS Code** (`.vscode/mcp.json`):

```json
{ "servers": { "harnessmem": { "type": "stdio", "command": "npx", "args": ["-y", "harnessmem-cli", "mcp"] } } }
```

**Copilot CLI** (`~/.copilot/mcp-config.json`):

```json
{ "mcpServers": { "harnessmem": { "type": "local", "command": "npx", "args": ["-y", "harnessmem-cli", "mcp"], "tools": ["*"] } } }
```

The server works out the project from the folder the app starts it in. Started outside a project, it can only save memories for every project; each save says where it went, so the agent can tell you.

| Tool | What it does |
|---|---|
| `memory_search` | Search everything, including memories over the budget and ones set to on demand. Returns the best 8 matches, long ones cut short with the file to read |
| `memory_add` | Save a memory (for this project unless told it applies everywhere; the reply says which); a contradiction with an existing one is caught as it is saved, and you are asked at once (by pop-up where the app supports it, otherwise through the agent) |
| `memory_flag` | Report a memory as wrong, with a specific reason |
| `memory_resolve` | Record your answer: keep, keep both, forget, rewrite, this project only, or later |
| `memory_forget` | Remove a memory |

A memory added this way reaches the other harnesses' files straight away.
