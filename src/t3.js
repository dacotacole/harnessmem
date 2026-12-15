// T3 Code (github.com/pingdotgg/t3code) is a control plane for coding agents: it runs Claude Code,
// Codex and others, and keeps no instruction or memory files of its own. Its threads therefore read the
// agents' own files, which harnessmem already keeps in step; each account a T3 Code provider uses is
// one of the accounts in accounts.js (T3 Code points an agent at its own CLAUDE_CONFIG_DIR / CODEX_HOME).
//
// What T3 Code does have is a settings file that lists MCP servers for every agent it runs. Adding
// harnessmem there (on request, never automatically) gives all of them the memory tools in one place.
// Format as documented by T3 Code: <data dir>/userdata/settings.json, "mcpServers": { "<name>": { command, args } },
// a name of lower-case letters, digits, - and _, at most 48 characters; no secrets belong in it.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './disk.js';

const NAME = 'harnessmem';

export const settingsFile = (home, env = process.env) => path.join(env.T3CODE_HOME || path.join(home, '.t3'), 'userdata', 'settings.json');

function read(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { missing: true }; }
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'it is not a JSON object' };
    return { data };
  } catch { return { error: 'it is not valid JSON, and T3 Code falls back to its defaults when it is not' }; }
}

const ours = (server) => !!server && [server.command, ...(Array.isArray(server.args) ? server.args : [])].some((p) => /harnessmem/.test(String(p)));

// All at once, and through a symlink rather than over it (people keep settings in a dotfiles folder).
const write = (file, data) => writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');

/**
 * Add harnessmem to T3 Code's MCP servers. Returns a sentence saying what happened; throws when it must not touch the file.
 * `bin` is the harnessmem file the server runs, or a function that gives it, called only once the file may be changed.
 */
export function installT3(home, env = process.env, { node = process.execPath, bin = () => fs.realpathSync(process.argv[1]) } = {}) {
  const file = settingsFile(home, env);
  const { data, missing, error } = read(file);
  if (missing) throw new Error(`T3 Code's settings file (${file}) was not found; open T3 Code once so it exists, or it is not installed here`);
  if (error) throw new Error(`${file}: ${error}; fix it first, harnessmem will not overwrite it`);
  const servers = data.mcpServers && typeof data.mcpServers === 'object' && !Array.isArray(data.mcpServers) ? data.mcpServers : {};
  if (servers[NAME] && !ours(servers[NAME])) throw new Error(`T3 Code already has an MCP server called "${NAME}" that is not harnessmem's`);
  const want = { command: node, args: [typeof bin === 'function' ? bin() : bin, 'mcp'] };
  if (JSON.stringify(servers[NAME]) === JSON.stringify(want)) return `T3 Code already has harnessmem as an MCP server (${file}).`;
  write(file, { ...data, mcpServers: { ...servers, [NAME]: want } });
  return `Added harnessmem to T3 Code's MCP servers (${file}). T3 Code reads the file when it is saved; running threads pick it up the next time they start.`;
}

/** Take it out again. Returns a sentence, or '' when there was nothing to remove. */
export function uninstallT3(home, env = process.env, { dryRun = false } = {}) {
  const file = settingsFile(home, env);
  const { data } = read(file);
  const servers = data && data.mcpServers;
  if (!servers || typeof servers !== 'object' || !ours(servers[NAME])) return '';
  if (!dryRun) {
    const { [NAME]: _gone, ...rest } = servers;
    const next = { ...data };
    if (Object.keys(rest).length) next.mcpServers = rest; else delete next.mcpServers;
    write(file, next);
  }
  return file;
}

const KEYS = { claude_config_dir: 'claude-code', claudeconfigdir: 'claude-code', codex_home: 'codex', codexhome: 'codex' };

/**
 * The account folders T3 Code's settings point agents at. T3 Code gives each Claude Code or Codex instance its
 * own CLAUDE_CONFIG_DIR / CODEX_HOME, but how it stores that is not something to depend on, so this reads
 * nothing by position: it looks anywhere in settings.json for those two names, as a key (`"CLAUDE_CONFIG_DIR": "~/x"`)
 * or as a name/value pair (`{ "name": "CODEX_HOME", "value": "~/y" }`), and keeps what is an existing folder.
 * Nothing else in the file is read, and nothing is run. Returns [{ harness, dir }].
 */
export function t3Folders(home, env = process.env) {
  const file = settingsFile(home, env);
  let data;
  try {
    if (fs.statSync(file).size > 1024 * 1024) return [];
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return []; }
  const found = [];
  const take = (name, value) => {
    const harness = KEYS[String(name).toLowerCase().replace(/[^a-z_]/g, '')];
    if (!harness || typeof value !== 'string' || !value.trim()) return;
    const dir = path.resolve(value.trim().replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, home));
    try { if (fs.statSync(dir).isDirectory() && !found.some((f) => f.dir === dir)) found.push({ harness, dir }); } catch { /* not a folder here */ }
  };
  const walk = (v, depth = 0) => {
    if (depth > 12 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
    if (typeof v.name === 'string' && 'value' in v) take(v.name, v.value);
    for (const [k, x] of Object.entries(v)) { take(k, x); walk(x, depth + 1); }
  };
  walk(data);
  return found;
}
