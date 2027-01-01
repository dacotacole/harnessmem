// Where the coding agents keep the memories they write for themselves (see codex.js and grok.js). harnessmem reads
// such files and never writes them.
import fs from 'node:fs';
import path from 'node:path';

/** Where a path really is, through any links; of one that is not there, as far as it goes. */
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.dirname(p) === p ? p : path.join(real(path.dirname(p)), path.basename(p)); } };

/** Is `home` the home folder of a Codex account? By its name, as the one in use, or by what Codex keeps there. */
const codexHome = (home) => /^\.codex([._-]|$)/.test(path.basename(home)) ||
  (!!process.env.CODEX_HOME && real(home) === real(path.resolve(process.env.CODEX_HOME))) ||
  (fs.existsSync(path.join(home, 'sessions')) && fs.existsSync(path.join(home, 'auth.json')));

/**
 * Is this path one that an agent keeps its own memories in, or inside such a folder? Agents work there themselves (Codex
 * in sessions of its own that tidy its memories up), so it is nobody's project; and nothing there is harnessmem's to
 * change, whichever link leads to it. The MEMORY.md that the Grok Build terminal keeps for every project is not one:
 * `/remember` writes what the user dictates there, and they may take it out again.
 */
export function agentsMemory(p) {
  const inside = (full) => {
    const parts = full.split(path.sep);
    return parts.some((name, i) => {
      if (i === 0) return false;
      if (parts[i - 1] === '.grok' && name === 'memory-v2') return true;
      if (parts[i - 1] === '.grok' && name === 'memory') return parts.length > i + 1 && !(parts.length === i + 2 && parts[i + 1] === 'MEMORY.md');
      return (name === 'memories' || name === 'memories_v2') && codexHome(parts.slice(0, i).join(path.sep));
    });
  };
  const full = path.resolve(p);
  return inside(full) || inside(real(full));
}
