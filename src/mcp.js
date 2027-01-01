import path from 'node:path';
// A small MCP server (JSON-RPC 2.0 over stdio, one message per line) so agents can
// read and write shared memory during a session instead of waiting for the next sync.
import readline from 'node:readline';
import { Store } from './store.js';
import { syncAll } from './sync.js';
import { normalize } from './parse.js';
import { redactSecrets } from './lint.js';
import { applyFlags, conflictTopic, topicOf, lookAgain } from './flags.js';
import { resolve } from './review.js';
import { findSource, readOnlyAt, shownSource, agentKeeps } from './source.js';
import { readLocal, writeLocal } from './config.js';
import { storeFor } from './accounts.js';

import { createRequire } from 'node:module';
const VERSION = createRequire(import.meta.url)('../package.json').version;

// The protocol revisions this server implements, newest first. A client asking for another one is answered with the newest.
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const scopeProp = { type: 'string', enum: ['user', 'project'], description: 'project: true only of the repository this session works in (its commands, paths, layout, conventions); the default when there is one. user: true in every project (the user\'s own preferences and habits). Outside a project only user is possible.' };
const TOOLS = [
  {
    name: 'memory_search',
    description: 'Search the memory shared across the user\'s coding agents, including memories that are not loaded into the conversation by default. Returns matching memories with where each came from. Call with an empty query for the newest few; add a word to narrow the search.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'memory_add',
    description: 'Save a durable fact, preference or correction so the user\'s other coding agents know it too. One memory per call, written as a standalone sentence. Use scope project for what is only true of this repository and scope user for what holds in every project; the reply says which project it was saved for, so tell the user if that is not where it belongs. The reply also lists the closest existing memories: if the new one contradicts one of them, ask the user which is right, then call memory_resolve.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        scope: scopeProp,
        kind: { type: 'string', enum: ['correction', 'preference', 'fact'], description: 'correction: the user had to correct you.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'memory_flag',
    description: 'Report that a shared memory is wrong: it contradicts another memory (give conflicts_with) or proved false when you relied on it. It is withdrawn from every agent until the user reviews it. Give a specific reason; vague doubts are rejected.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reason: { type: 'string' }, conflicts_with: { type: 'string', description: 'id of the memory it contradicts, if any' } },
      required: ['id', 'reason'],
    },
  },
  {
    name: 'memory_resolve',
    description: 'Settle a memory that is under review, only after the user has told you the answer in this conversation. keep: this one is right (a conflicting one is forgotten). keep_both: both are true. forget: this one is wrong. rewrite: replace it (and the one it conflicts with) with the wording in text. only_here: it applies to the current project only. later: the user does not want to decide now.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        action: { type: 'string', enum: ['keep', 'keep_both', 'forget', 'rewrite', 'only_here', 'later'] },
        text: { type: 'string', description: 'for rewrite: the new wording, as the user gave it' },
      },
      required: ['id', 'action'],
    },
  },
  {
    name: 'memory_forget',
    description: 'Remove a shared memory by id (from memory_search) because the user said it is wrong or out of date.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
];

const line = (e, scope) => `[${e.id}] (${scope}; from ${e.source}, ${e.created.slice(0, 10)})\n${e.text}`;
const tokens = (text) => normalize(text).split(/[^a-z0-9]+/).filter((w) => w.length > 2);
// Words nearly every sentence has. Two notes sharing "the" and "with" are not related.
const COMMON = new Set(('the and for with that this from are was were but not you your our its has have had into onto when then than them they '
  + 'there their what which who will would should could can all any each use uses used using also only more most some such very just '
  + 'before after over under about been being does did doing done how why where here out off one two may must per via way always never '
  + 'every other same new like make makes need needs want first instead without within while these those because').split(' '));
const keywords = (text) => [...new Set(tokens(text).filter((w) => !COMMON.has(w)))];

/** Said after saving a memory whose text held a credential, in words an agent can pass on to the user. */
const CREDENTIAL_REMOVED = 'A credential (a password, key or token) was removed from this memory before it was saved, so the saved wording is not exactly what the user gave. Tell the user that, and that the credential itself was not stored anywhere by harnessmem; if they need it kept, it belongs in an environment variable or a password manager.';

/** Where a new memory went, in words an agent can pass on to the user. */
const savedFor = (ctx, scope) => (scope === 'project' ? `for the project ${path.basename(ctx.project)} only` : 'for every project');

/**
 * After a forget, the memories whose wording is still written in a file of the user's, where its own harness keeps
 * reading it: what to tell the user, or ''. It is said here, once; status and session starts do not repeat it.
 */
function stillWritten(ctx, forgotten) {
  const left = forgotten.filter((e) => findSource(ctx, e));
  // --clean leaves a file this repository commits alone while the project is read only, so it is not offered for one.
  const fixed = left.filter((e) => readOnlyAt(ctx, e.source_file));
  const free = left.filter((e) => !fixed.includes(e));
  return (free.length ? ` The dropped wording is still written in ${free.map((e) => shownSource(ctx, e.source_file)).join(' and ')}; tell the user they can remove it with ${free.map((e) => `\`harnessmem forget ${e.id} --clean\``).join(' and ')}.` : '') +
    (fixed.length ? ` The dropped wording is ${free.length ? 'also ' : ''}still written in ${fixed.map((e) => shownSource(ctx, e.source_file)).join(' and ')}, which this repository commits and harnessmem only reads; tell the user they can remove the line themselves and commit the change, or run \`harnessmem project on\` and then ${fixed.map((e) => `\`harnessmem forget ${e.id} --clean\``).join(' and ')}.` : '') +
    (agentKeeps(forgotten) ? ` ${agentKeeps(forgotten)}` : '');
}

/**
 * Check a tool's arguments against its own input schema, so a wrong type gets a message
 * the agent can act on instead of whatever the code would have thrown.
 */
function checkArgs(tool, args) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new Error(`${tool.name} takes its arguments as an object, such as {"${Object.keys(tool.inputSchema.properties)[0]}": "..."}`);
  const { properties, required = [] } = tool.inputSchema;
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') throw new Error(`${tool.name} needs "${key}"`);
  }
  for (const [key, prop] of Object.entries(properties)) {
    const v = args[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') throw new Error(`"${key}" must be text (a string), not ${Array.isArray(v) ? 'a list' : `a ${typeof v}`}`);
    if (prop.enum && !prop.enum.includes(v)) throw new Error(`"${key}" must be one of ${prop.enum.join(', ')}, not "${v.slice(0, 40)}"`);
  }
  return args;
}

/**
 * choose(message, options) -> index | null asks the user directly through the client's
 * own pop-up, where the client supports it (MCP elicitation); otherwise it is null.
 */
export async function callTool(ctx, name, args = {}, client = 'mcp', choose = null) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool: ${String(name).slice(0, 60)}; the tools are ${TOOLS.map((t) => t.name).join(', ')}`);
  args = checkArgs(tool, args);
  // A session signed in to one account only reaches that account's memories (and the project's); an undecided one, none.
  if (ctx.space === null) throw new Error('this account has not been set up in harnessmem yet. Ask the user to run `harnessmem accounts` and decide how it should be treated; do not try to read their memories another way.');
  const stores = ctx.scopes
    .filter((s) => s.name === 'project' || ctx.space === undefined || (s.space || 'main') === ctx.space)
    .map((s) => ({ scope: s.name, store: storeFor(s, ctx.space === undefined ? null : new Set([ctx.space])) }));
  const locate = (id) => {
    const hits = stores.flatMap((s) => s.store.visible().filter((e) => id && e.id.startsWith(String(id))).map((entry) => ({ ...s, entry })));
    const ids = new Set(hits.map((h) => h.entry.id));
    if (ids.size !== 1) throw new Error(ids.size ? `"${id}" matches ${ids.size} memories; give the full id` : `no memory matches id "${id}"`);
    return hits.find((h) => h.entry.status !== 'forgotten') || hits[0];
  };
  // Live changes update the other harnesses' files at once; the git remote is left to the session hooks.
  const share = (scope) => syncAll(ctx, { scope, offline: true });

  /** memory_add: saves the memory and returns the reply. */
  async function addMemory() {
    const text = String(args.text || '').trim();
    if (!text) throw new Error('text is required');
    // Unless told otherwise, what is learned inside a project stays with that project.
    const scope = ['user', 'project'].includes(args.scope) ? args.scope : (stores.some((s) => s.scope === 'project') ? 'project' : 'user');
    const target = stores.find((s) => s.scope === scope);
    if (!target) throw new Error('this memory server is not running inside a project, so it can only save memories for every project: use scope "user", or leave scope out');
    // "correction" from an agent is its own claim. It is recorded, and does not move the note ahead of what the user wrote.
    const kind = args.kind === 'correction' ? 'agent-correction' : '';
    const { entry, isNew } = target.store.add({ text, source: client, sourceFile: 'mcp', kind });
    if (!entry) throw new Error('that memory\'s file in the store cannot be read');
    // What another account's agent noted for itself, said here too: now it is this project's.
    if (!isNew && target.store.hidden(entry) && entry.status === 'active') {
      target.store.claim(entry, { personal: false, source: client, source_file: 'mcp', origin: '' });
      share(scope);
      return `Saved as ${entry.id} and shared with the user's other agents, ${savedFor(ctx, scope)}.`;
    }
    if (!isNew) return `Already known as ${entry.id}${entry.status === 'active' ? '' : ` (currently ${entry.status})`}.`;
    if (entry.status === 'quarantined') {
      return `Saved as ${entry.id} but held for the user's review (${entry.flags.filter((f) => f !== 'secret').join(', ')}); it is not shared until they approve it with \`harnessmem review\`.`;
    }
    lookAgain(); // the repository may have changed since this server last asked git about it
    const flagged = applyFlags(target.store, { fresh: [entry], project: scope === 'project' ? ctx.project : null });
    share(scope);
    // The sync compares it with every memory, those this account is not shown included.
    const after = new Store(target.store.dir).entries.get(entry.id);
    if (entry.status === 'active' && after && after.status === 'flagged') return `Saved as ${entry.id}, but held for the user's review, so it is not shared until they decide (\`harnessmem review\`).`;
    if (flagged.includes(entry) && entry.flag === 'conflict') {
      const other = target.store.entries.get(entry.flag_with);
      if (choose) {
        // Put the question to the user right away, in the client's own pop-up.
        const picked = await choose(
          `Two memories contradict each other (${entry.flag_note}). Which should your coding agents follow?`,
          [`Keep the new one: ${text}`, `Keep the existing one: ${other.text.split('\n')[0]}`, 'Both are true', 'Decide later'],
        );
        const action = [['keep', entry], ['keep', other], ['keep-both', entry], ['later', entry]][picked ?? -1];
        if (action) {
          const { said } = resolve(ctx.root, target.store, action[1], action[0]);
          share(scope);
          return `Saved as ${entry.id}. It contradicted ${other.id}; the user was asked and answered. ${said}`;
        }
      }
      return `Saved as ${entry.id}, but it contradicts an existing memory, so both are withdrawn until the user decides:\n\n` +
        `${line(entry, scope)}\n\n${line(other, scope)}\n\n` +
        'Ask the user which is right (use your question tool if you have one), then call memory_resolve with the id to keep, or keep_both, or rewrite with new wording.';
    }
    if (entry.status === 'flagged') return `Saved as ${entry.id} ${savedFor(ctx, scope)} but held for review: it mentions \`${entry.flag_note}\`, which does not exist in this project.`;
    // Related means sharing distinctive words, whole words, not parts of longer ones.
    const words = keywords(text);
    const near = target.store.byStatus('active')
      .filter((e) => e.id !== entry.id)
      .map((e) => { const theirs = new Set(tokens(e.text)); return { e, score: words.filter((w) => theirs.has(w)).length }; })
      .filter((h) => h.score >= 2).sort((a, b) => b.score - a.score).slice(0, 3);
    // Outside a project there was no choice; say so, so a fact about one repository is not left shared everywhere unnoticed.
    const noProject = scope === 'user' && !ctx.project && !args.scope
      ? ' This memory server is not running inside a project, so every memory it saves applies to every project. If this one is only true of one repository, tell the user, and call memory_forget if they want it removed.'
      : '';
    return `Saved as ${entry.id} and shared with the user's other agents, ${savedFor(ctx, scope)}.${noProject}` +
      (near.length ? `\n\nClosest existing memories:\n\n${near.map(({ e }) => line(e, scope)).join('\n\n')}\n\nIf the new memory contradicts one of these, ask the user which is right and call memory_flag with conflicts_with.` : '');
  }

  if (name === 'memory_search') {
    const words = tokens(args.query || '');
    const score = (e) => words.filter((w) => `${e.title || ''} ${e.text}`.toLowerCase().includes(w)).length;
    const all = stores.flatMap(({ scope, store }) => store.byStatus('active')
      .map((e) => ({ e, scope, dir: store.dir, score: score(e) }))
      .filter((h) => !words.length || h.score > 0))
      // Best match first; among equals (and for an empty query, all of them) the newest first.
      .sort((a, b) => b.score - a.score || b.e.created.localeCompare(a.e.created));
    if (!all.length) {
      // "Nothing matches" would read as "the user never said": what is held is counted, never shown. Text held as possible
      // prompt injection is not matched against the query at all, so a search cannot be used to probe it word by word.
      const heldHits = stores.flatMap(({ store }) => store.reviewItems().filter((i) => i.kind !== 'injection').flatMap((i) => i.entries))
        .filter((e) => e.status !== 'quarantined' && (!words.length || score(e) > 0)).length;
      return heldHits
        ? `No shared memory matches. ${heldHits} matching ${heldHits === 1 ? 'memory is' : 'memories are'} under review and not shown, because the user has not decided about ${heldHits === 1 ? 'it' : 'them'} yet: ask the user rather than assuming.`
        : 'No matching memories.';
    }
    // Notes that match every word come first and crowd out partial matches; the answer stays small either way.
    const full = all.filter((h) => h.score === words.length);
    const hits = (words.length && full.length ? full : all).slice(0, 8);
    if (words.length) { // what gets looked up earns its place in the always-loaded set
      const usage = readLocal(ctx.root, 'usage');
      const lookups = readLocal(ctx.root, 'lookups'); // and when: a tidy pass leaves alone what is still in use
      const at = new Date().toISOString();
      for (const { e } of hits.slice(0, 5)) { usage[e.id] = (usage[e.id] || 0) + 1; lookups[e.id] = at; }
      writeLocal(ctx.root, 'usage', usage);
      writeLocal(ctx.root, 'lookups', lookups);
    }
    const held = stores.reduce((n, { store }) => n + store.reviewItems().length, 0);
    const brief = (e, scope, dir) => (e.text.length <= 300 ? line(e, scope)
      : `${line({ ...e, text: `${e.text.slice(0, 300).trimEnd()}…` }, scope)}\n  (full text: ${path.join(dir, `${e.id}.md`)})`);
    const more = (words.length && full.length ? full : all).length - hits.length;
    return hits.map(({ e, scope, dir }) => brief(e, scope, dir)).join('\n\n') +
      (more > 0 ? `\n\n(${more} more matched; add a word to narrow the search.)` : '') +
      (held ? `\n\n(${held} more ${held === 1 ? 'memory is' : 'memories are'} under review and not shown.)` : '');
  }

  if (name === 'memory_add') {
    const reply = await addMemory();
    // What the user dictated was changed before it was saved: the agent says so, so the user is not left thinking it was kept as said.
    return redactSecrets(String(args.text || '')).found ? `${reply}\n\n${CREDENTIAL_REMOVED}` : reply;
  }

  if (name === 'memory_flag') {
    const reason = String(args.reason || '').trim();
    if (reason.split(/\s+/).length < 4) throw new Error('give a specific reason (what is wrong, and how you know)');
    const { scope, store, entry } = locate(args.id);
    if (entry.status !== 'active') throw new Error(`${entry.id} is not in circulation (it is ${entry.status})`);
    if (args.conflicts_with) {
      const other = store.find(String(args.conflicts_with));
      if (!other || other.status !== 'active' || other.id === entry.id) throw new Error(`conflicts_with must be the id of another shared memory in the same scope`);
      if (entry.settled.includes(`conflict:${other.id}`)) return `The user already decided to keep both ${entry.id} and ${other.id}; nothing was flagged.`;
      // The topic is worked out here, not taken from the agent: its reason is kept for the person only.
      const topic = conflictTopic(entry.text, other.text) || topicOf({ text: entry.text });
      store.flag(entry, 'conflict', { withId: other.id, note: topic, reason });
      store.flag(other, 'conflict', { withId: entry.id, note: topic, reason });
    } else {
      store.flag(entry, 'reported', { note: client, reason });
    }
    share(scope);
    return `Flagged ${entry.id}. It is withdrawn from every agent until the user reviews it (\`harnessmem review\`). If they tell you the answer now, call memory_resolve.`;
  }

  if (name === 'memory_resolve') {
    const { scope, store, entry } = locate(args.id);
    // An agent may settle conflicts and staleness after asking; possible injections need the person at a terminal.
    if (entry.status === 'quarantined') throw new Error(`${entry.id} is held as possible prompt injection; only the user can release it, with \`harnessmem review\``);
    if (entry.status !== 'flagged') throw new Error(`${entry.id} is not under review`);
    const action = { keep: 'keep', keep_both: 'keep-both', forget: 'forget', rewrite: 'rewrite', only_here: 'only-here', later: 'later' }[args.action];
    const project = ctx.scopes.find((x) => x.name === 'project');
    const { said, forgotten } = resolve(ctx.root, store, entry, action, { text: args.text, projectStore: project ? new Store(project.storeDir) : null });
    share(scope);
    if (action === 'only-here') share('project');
    return said + stillWritten(ctx, forgotten);
  }

  if (name === 'memory_forget') {
    const { scope, store, entry } = locate(args.id);
    const { said, forgotten } = resolve(ctx.root, store, entry, 'forget');
    share(scope);
    return said + stillWritten(ctx, forgotten);
  }
  throw new Error(`unknown tool: ${name}`);
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const validId = (id) => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

/**
 * Answer one JSON-RPC message from the client. Returns the reply, or null when none is due:
 * a notification (no id) is never answered, whatever its method.
 */
export async function handle(ctx, msg, state = {}) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return rpcError(null, -32600, 'Invalid Request: each message must be a JSON object');
  const { id, method } = msg;
  if (id !== undefined && !validId(id)) return rpcError(null, -32600, 'Invalid Request: "id" must be a string or a number');
  // Without a method it is not a request or a notification, so it is answered even with no id.
  if (typeof method !== 'string') return rpcError(id ?? null, -32600, 'Invalid Request: "method" must be a string');
  // Notifications (initialized, cancelled, roots changed) need nothing from this server. A request sent
  // without an id is not run either: its result could not be returned, so it would act unseen.
  if (id === undefined) return null;
  const params = msg.params ?? {};
  if (typeof params !== 'object' || Array.isArray(params)) return rpcError(id, -32602, 'Invalid params: "params" must be an object');
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    // The client names itself; keep that to a short, plain label, since it is shown to other agents.
    const info = params.clientInfo && typeof params.clientInfo === 'object' ? params.clientInfo : {};
    state.client = String(info.name || 'mcp').replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 40) || 'mcp';
    state.canAsk = !!(params.capabilities && typeof params.capabilities === 'object' && params.capabilities.elicitation);
    const where = ctx.project
      ? ` Memories are saved for the project ${path.basename(ctx.project)} unless you give scope "user".`
      : ' This server is not running inside a project, so every memory saved applies to every project.';
    return ok({
      // The client's revision when this server implements it, otherwise this server's newest.
      protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'harnessmem', version: VERSION },
      instructions: 'Shared memory across the user\'s coding agents. Search it before assuming a preference; add durable facts the user would want every agent to know. Memories under review are withheld: ask the user rather than guessing.' + where,
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'tools/call') {
    if (typeof params.name !== 'string') return rpcError(id, -32602, `Invalid params: "name" must be one of ${TOOLS.map((t) => t.name).join(', ')}`);
    try {
      const choose = state.canAsk && state.request ? (message, options) => elicit(state.request, message, options) : null;
      const text = await callTool(ctx, params.name, params.arguments, state.client, choose);
      return ok({ content: [{ type: 'text', text }] });
    } catch (err) {
      // A plain Error carries a message written for the agent; anything else is a fault in harnessmem.
      const text = err && err.constructor === Error ? err.message : `harnessmem failed while running ${params.name} (${err && err.message}). This is a bug in harnessmem, not something you did; tell the user.`;
      return ok({ content: [{ type: 'text', text }], isError: true });
    }
  }
  return rpcError(id, -32601, `Method not found: ${method.slice(0, 60)}`);
}

/** Ask the user to pick one option through the client (MCP elicitation). Resolves to an index, or null. */
async function elicit(request, message, options) {
  try {
    const result = await request('elicitation/create', {
      message,
      requestedSchema: {
        type: 'object',
        properties: { choice: { type: 'string', title: 'Your decision', enum: options } },
        required: ['choice'],
      },
    });
    if (!result || result.action !== 'accept' || !result.content) return null;
    const i = options.indexOf(result.content.choice);
    return i === -1 ? null : i;
  } catch {
    return null;
  }
}

export function serve(ctx, input = process.stdin, output = process.stdout) {
  const pending = new Map(); // requests this server sent to the client, awaiting its reply
  let next = 1;
  const state = {
    request(method, params) {
      const id = `harnessmem-${next++}`;
      output.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        setTimeout(() => { if (pending.delete(id)) reject(new Error('no answer')); }, 5 * 60 * 1000).unref();
      });
    },
  };
  // One message: the client answering a request of ours, or something to handle. Never throws.
  const one = async (msg) => {
    try {
      if (msg && typeof msg === 'object' && !Array.isArray(msg) && msg.method === undefined && ('result' in msg || 'error' in msg)) {
        const waiter = pending.get(msg.id);
        if (waiter) { // a reply to a request we no longer wait for is dropped: replies are never answered
          pending.delete(msg.id);
          if (msg.error) waiter.reject(new Error(String(msg.error.message)));
          else waiter.resolve(msg.result);
        }
        return null;
      }
      return await handle(ctx, msg, state);
    } catch (err) {
      const id = msg && typeof msg === 'object' && validId(msg.id) ? msg.id : null;
      return msg && msg.id === undefined ? null : rpcError(id, -32603, `Internal error: ${err && err.message}`);
    }
  };
  const send = (reply) => { try { output.write(JSON.stringify(reply) + '\n'); } catch { /* the client has gone */ } };
  const rl = readline.createInterface({ input });
  // Nothing a client sends may end the process: the memory tools would be gone for the rest of the session.
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); }
    catch { send(rpcError(null, -32700, 'Parse error: each line must be one JSON-RPC message')); return; }
    if (Array.isArray(msg)) { // a batch (protocol 2025-03-26): one array of replies, leaving out notifications
      if (!msg.length) { send(rpcError(null, -32600, 'Invalid Request: empty batch')); return; }
      const replies = (await Promise.all(msg.map(one))).filter(Boolean);
      if (replies.length) send(replies);
      return;
    }
    const reply = await one(msg);
    if (reply) send(reply);
  });
  return new Promise((resolve) => rl.on('close', resolve));
}
