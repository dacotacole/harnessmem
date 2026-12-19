// Does a memory name something only its owner would know? "Use pnpm", "never push to main",
// "the API lives in services/api" name a tool, a branch, a path: no model upgrade teaches those.
// "Write clean code" or "handle errors" name nothing, and a newer model may already do them
// unasked. Memories that name something are loaded first; the rest are what `harnessmem tidy`
// offers to set aside. It is a rough, explainable test, not a judgement: the person decides.

// Tools and places that are usually written in lower case, so the capital-letter test misses them.
// Words that are also everyday English ("make", "go", "next", "black") are left out on purpose.
const TOOLS = new Set(`
  npm pnpm yarn bun npx bunx deno nvm volta corepack pip pipx uv poetry conda pyenv cargo rustup
  gradle mvn maven cmake bazel docker podman kubectl helm terraform ansible git gh jest vitest mocha
  pytest playwright cypress eslint prettier biome ruff mypy pyright tsc webpack vite turbo nx lerna
  brew apt rake bundler rspec rubocop golangci-lint gofmt clippy rustfmt swiftlint xcodebuild
  main master trunk staging prod production localhost
`.split(/\s+/).filter(Boolean));

// Every test here takes time in proportion to the text, however it is made: a memory can be a
// 100 KB line from a repository file, and a pattern that retries a long run of word characters
// from each of its positions would stall every session start. So a word that must come before a
// "/" or a ".ext" is found from the "/" or the dot backwards, not by a pattern that starts anywhere.
const EXT = /\.(json|jsonc|ya?ml|toml|md|mdx|lock|[cm]?[jt]sx?|py|rb|go|rs|java|kts?|swift|sh|sql|css|scss|html|txt|cfg|ini|xml|env|tf|proto|gradle)\b/gi;
const DOMAIN = /\.(com|io|dev|net|org|app|ai|co)\b/gi;
const WORDISH = /[\w-]/;

/** The run of word characters and hyphens that ends just before `at`. */
function wordBefore(t, at) {
  let i = at;
  while (i > 0 && WORDISH.test(t[i - 1])) i--;
  return t.slice(i, at);
}

/** "name.ext": a dot and one of these endings, right after a word ("-" alone is not one). */
const named = (re) => (t) => {
  for (const m of t.matchAll(re)) if (/\w/.test(wordBefore(t, m.index))) return true;
  return false;
};

/** "dir/name": a "/" between a word and a name, but not "and/or". */
function slashed(t) {
  for (const m of t.matchAll(/\/(?=[\w.-])/g)) {
    const before = wordBefore(t, m.index);
    if (!/\w/.test(before)) continue;
    if (/^and$/i.test(before) && /^or\b/i.test(t.slice(m.index + 1, m.index + 4))) continue;
    return true;
  }
  return false;
}

const SIGNS = [
  ['code', /`[^`\n]+`/],
  ['path', [/(^|[\s("'])(~|\.{1,2})?\/[\w.-]/, slashed, named(EXT), /(^|\s)\.[\w-]+(rc)?\b/i]],
  ['link', [/\bhttps?:\/\//i, named(DOMAIN), /\S@\S/]],
  ['flag', /(^|\s)--?[a-z][\w-]*/i],
  ['number', /\d/],
  ['identifier', /\b[a-z]+_[a-z0-9_]+\b|\b[a-z]+[A-Z]\w*\b|\b[A-Z]{2,}_[A-Z0-9_]+\b|\w(::|\(\))/],
  // An opening curly quote cannot recur inside the quote, or a line of them is tried from each one.
  ['quoted', /"[^"\n]{2,}"|“[^“”\n]{2,}”|(^|\s)'[^'\n]{2,}'(\s|[.,;:]|$)/],
  // Your own preferences and what you want to be asked about are yours, however plainly worded.
  ['yours', /\bI\b|\b([Mm]y|[Mm]e|[Mm]ine|[Ww]e|[Oo]urs?|[Uu]s)\b/], // "I" only as a capital: "i.e." is not a person
  ['asks', /\b(ask|confirm|check with|permission|approval|approve)\b/i],
];
const shows = (t) => (test) => (Array.isArray(test) ? test.some((x) => shows(t)(x)) : test instanceof RegExp ? test.test(t) : test(t));

/** The names of the signs that a memory names something specific, in the order checked ([] when none). */
export function specificSigns(text) {
  const t = String(text || '');
  const hits = SIGNS.filter(([, test]) => shows(t)(test)).map(([name]) => name);
  // A capitalized word that does not start a sentence is a name: a product, a team, a person, a place.
  const named = t.split(/(?<=[.!?:;\n])\s+|\n/).some((sentence) => sentence.trim().split(/\s+/).slice(1)
    .some((w) => /^[A-Z][\w+#.-]*[a-z0-9+#]/.test(w.replace(/^[("'“]+/, '')) && !/^I('|$)/.test(w)));
  if (named) hits.push('name');
  if (t.toLowerCase().split(/[^\w-]+/).some((w) => TOOLS.has(w))) hits.push('tool');
  return hits;
}

/** True when a memory names a tool, path, command, branch, number, name or other thing only its owner would know. */
export const isSpecific = (text) => specificSigns(text).length > 0;

// Wording that ties a memory to a moment. What was true "for now" is the likeliest to have stopped being
// true, so among old memories the checkup asks about these first. It only orders the questions: nothing
// is held back or dropped because of it, and a standing rule that happens to say "until" loses nothing.
const DATED = [
  ['temporary', /\b(for now|for the moment|for the time being|at the moment|currently|temporar(y|ily)|interim|stopgap|workaround|until|not yet|so far|as of|in progress|wip|migrating|being (migrated|replaced|rewritten|moved)|deprecated|(this|next) (week|month|quarter|sprint|year|release))\b/i],
  ['date', /\b(19|20)\d\d-\d\d-\d\d\b|\b20[1-9]\d\b/],
  ['version', /(^|[\s("'`=@])v?\d+\.\d+(\.\d+)?\b|\bv\d+\b/],
];

/** The names of the signs that a memory is tied to a moment: temporary wording, a date, a version ([] when none). */
export const datedSigns = (text) => DATED.filter(([, re]) => re.test(String(text || ''))).map(([name]) => name);
