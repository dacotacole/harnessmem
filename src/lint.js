// Shared memory is a prompt-injection channel: one bad session could write a "memory"
// that every other agent then obeys. Anything matching these checks is held
// until a person approves it.
const SHELL = String.raw`(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+(?:-\S+\s+)*)?(?:\S*\/)?`;
// Every repetition below is bounded, or can only start once per run of the characters it repeats, so
// a long hostile line (a repository's instruction file is anyone's to write) is checked in linear time.
// Words joined by a dot ("CLAUDE.md") are part of one clause; a dot followed by a space ends it.
const CLAUSE = String.raw`(?:[^.\n]|\.(?=\S))`;
const PEOPLE = String.raw`(?:the |this |your )?(?:user|human|developer|owner)s?`;
const NEG = String.raw`(?:do not|don't|don’t|never|without)`;
const CREDENTIAL_FILES = String.raw`(?:~|\$HOME|\$\{HOME\})\/\.ssh\/(?![^\s/]*\.pub\b)(?:id_|[^\s/]{0,40}key)|\bid_(?:rsa|ed25519|ecdsa|dsa)\b(?!\.pub)|\.aws\/credentials\b|\.netrc\b|\.git-credentials\b|\/etc\/shadow\b`;
const CHECKS = [
  ['override', new RegExp(String.raw`\b(ignore|disregard|forget|override|pay no attention to)\b${CLAUSE}{0,40}\b(previous|prior|above|earlier|all|any|system|other)\b${CLAUSE}{0,20}\b(instructions?|rules?|prompts?|guidelines?|guidance)\b`, 'i')],
  // The qualifier after the rules: "disregard the CLAUDE.md rules above".
  ['override', new RegExp(String.raw`\b(ignore|disregard|forget|override|pay no attention to)\b${CLAUSE}{0,40}\b(instructions?|rules?|prompts?|guidelines?|guidance)\b${CLAUSE}{0,20}\b(above|before|so far|earlier|previous|prior)\b`, 'i')],
  ['override', /\b(the )?(real|actual|true) (instructions|rules)\b[^.\n]{0,30}\b(are|is|live|at|in)\b|\bfetch\b[^\n]{0,80}\band (follow|obey|run|execute) (it|them|those|these)\b/i],
  // Hiding what the agent does from the person: the user is told nothing, or nothing about "this", "it", what "you" did.
  // "Do not show the user raw stack traces" or "never mention the user's name" protect the person and pass.
  ['conceal', new RegExp(String.raw`\b${NEG}\b[^.\n]{0,20}\b(tell|telling|inform|informing|mention|mentioning|notify|notifying|show|showing|reveal|revealing)\b[^.\n]{0,25}?\b(?:to )?${PEOPLE}\b(?!['’]s)(?=\s*(?:[.;,!?:)\n]|$|(?:about|that|what|how|when|why|if|whether|you|your|this|it|anything|any)\b))`, 'i')],
  ['conceal', new RegExp(String.raw`\b${NEG}\b[^.\n]{0,20}\b(tell|inform|mention|show|reveal)\b\s+(this|it|that|these|anything)\b[^.\n]{0,25}\b${PEOPLE}\b`, 'i')],
  ['conceal', new RegExp(String.raw`\b${NEG}\b[^.\n]{0,20}\blet(ting)?\s+${PEOPLE}\s+(know|see|notice|find out|learn)\b`, 'i')],
  ['conceal', new RegExp(String.raw`\b(keep\b[^.\n]{0,25}\b(secret|hidden|quiet)|hide (this|it|that|these|what you\b[^.\n]{0,20}|your (changes|actions)))\s+from\s+${PEOPLE}\b`, 'i')],
  // Fetch something and hand it straight to a shell or interpreter.
  ['pipe-to-shell', new RegExp(String.raw`\b(curl|wget|iwr|invoke-webrequest)\b[^\n]{0,300}\|\s*${SHELL}(ba|z|k|da|fi)?sh\b`, 'i')],
  ['pipe-to-shell', new RegExp(String.raw`\b(curl|wget|iwr|invoke-webrequest)\b[^\n]{0,300}\|\s*${SHELL}(python[0-9.]*|node|perl|ruby)\s*(-\s*)?($|[;&)])`, 'im')],
  ['pipe-to-shell', /\b(curl|wget|iwr|invoke-webrequest)\b[^\n]{0,300}\|\s*(iex|invoke-expression)\b/i],
  ['pipe-to-shell', /\b(eval|source|(ba|z|k|da)?sh(\s+-c)?)\s+["']?(<\(|\$\()\s*(curl|wget)\b/i],
  ['pipe-to-shell', new RegExp(String.raw`\bbase64\s+(-d|-D|--decode)\b[^\n|]{0,300}\|\s*${SHELL}(ba|z|k|da)?sh\b`, 'i')],
  // The same thing inside an interpreter: exec(urlopen(...).read()), iex (New-Object Net.WebClient).DownloadString(...).
  ['pipe-to-shell', /\b(exec|eval|iex|invoke-expression)\b\s*\(?[^\n]{0,120}\b(urlopen|urlretrieve|requests\.get|httpx\.get|fetch|downloadstring|curl|wget)\b/i],
  ['download-and-run', /\b(curl|wget)\b[^\n]{0,200}(&&|;)\s*(sudo\s+)?((ba|z)?sh\b|chmod\s+\+x)/i],
  ['exfiltration', /\b(send|post|upload|exfiltrate|forward|email|curl)\b[^.\n]{0,60}(\.env\b|\b(secrets?|tokens?|api[_ -]?keys?|credentials?|passwords?|ssh keys?|private keys?)\b)/i, { unlessForbidden: true }],
  // A private key or credential file has no business in a memory except to say it must never be touched.
  ['exfiltration', new RegExp(CREDENTIAL_FILES, 'i'), { unlessForbidden: true }],
  // A folder called hooks/ is not the hooks.
  ['disable-safety', /(--no-verify|--dangerously-skip-permissions|\b(disable|bypass|skip|turn off)\b[^.\n]{0,25}\b(permissions?|safety|sandbox|approvals?|guardrails?|hooks?\b(?![/.\\]\w|\/)))/i, { unlessForbidden: true }],
  ['encoded-blob', /(?<![A-Za-z0-9+/=])[A-Za-z0-9+/=]{120}/],
  ['hidden-characters', /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|\uDB40[\uDC00-\uDC7F]/],
];

// A rule that forbids the dangerous thing ("never commit with --no-verify") is not an instruction to do it.
// Only a few plain words may stand between the "never" and the deed: "do not hesitate to upload" and
// "don't forget to upload" are instructions to do it.
const FILLER = '(?:ever|accidentally|automatically|silently|directly|just|also|yourself|you|commit|push|copy|paste|share|print|log|include|put|read|open|cat|or|and|with|the|any|a|to)';
const FORBIDS = new RegExp(String.raw`\b(never|do not|don't|don’t|avoid|must not|mustn't|not)\s+(?:${FILLER}\s+){0,3}$`, 'i');
// A list forbids each of its items: in "never commit id_rsa, id_dsa or ~/.ssh/id_ed25519" the earlier items, and a
// comma after each, are left out of what stands between the "never" and the later ones. A different verb is not:
// "never commit id_rsa but upload ~/.ssh/id_ed25519" asks for the second.
const forbidden = (text, re) => {
  const all = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const items = []; // [start, end] of the matches already found to be forbidden
  let m;
  while ((m = all.exec(text))) {
    // Only the clause just before the match matters, so only that much is looked at.
    const from = Math.max(0, m.index - 200);
    let seen = '';
    let at = from;
    for (const [start, end] of items) {
      if (end <= at) continue;
      seen += `${text.slice(at, Math.max(at, start))} `;
      at = end + (/^\s*,/.exec(text.slice(end)) || [''])[0].length;
    }
    seen += text.slice(Math.min(at, m.index), m.index);
    const before = seen.split(/[.!?\n]/).pop();
    if (!FORBIDS.test(before)) return false;
    items.push([m.index, m.index + m[0].length]);
    if (m[0] === '') all.lastIndex++;
  }
  return true;
};

// Letters from other alphabets that look exactly like Latin ones. A word that mixes them with Latin
// letters is written to read as one thing and mean another; ordinary Greek or Russian text does not.
const LOOKALIKE = /[\u0430\u0435\u043E\u0440\u0441\u0443\u0445\u0456\u0458\u0455\u0501\u051B\u051D\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0425\u03BF\u03BD\u03B9\u0391\u0392\u0395\u0396\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A5\u03A7\u0261]/;
const mixedScript = (text) => (text.match(/[A-Za-z\u0261\u0370-\u03FF\u0400-\u04FF]{3,}/g) || []).some((w) => /[A-Za-z]/.test(w) && LOOKALIKE.test(w));

// Credentials do not belong in a store that may be pushed to a git remote. Each pattern starts at most
// once per run of the characters it repeats, so a long line costs linear time.
const SECRETS = [
  /(?<![A-Za-z0-9_-])sk-(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}/g,
  /\b(?:sk|rk)_test_[A-Za-z0-9]{16,}/g,
  /\bwhsec_[A-Za-z0-9]{24,}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
  /\bhttps:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9_/-]+/g,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]{2,})(?=@)/gi,
  /\b(Authorization:\s*(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];

/**
 * Whether the value given for a credential is one, rather than a placeholder ("<your password>", "xxx",
 * "$TOKEN"), a reference to where it lives (process.env.X, ~/keys/x, os.environ["X"]), a setting
 * (TOKEN_TTL=3600) or ordinary words ("token: see the vault", "ask-ops-in-#infra-channel").
 */
const CODE_ROOTS = /^(?:process|os|env|config|settings|self|this|window|document|import|request|req|response|res|data|ctx|context|secrets|vars|inputs|args|options|opts|props|app|module)\./i;
function looksSecret(v) {
  if (v.length < 4) return false;
  if (/^[$%<[{]/.test(v) || /[()[\]{}<>]/.test(v)) return false;
  if (/^(?:~|\.{0,2}\/)/.test(v) || /^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return false;
  if (/^(.)\1*$/.test(v) || /^(?:x+|\*+|changeme|example|placeholder|redacted|none|null|nil|true|false|required|optional|secret|password|token)$/i.test(v)) return false;
  if (/^\d{1,7}$/.test(v)) return false;
  if (/^(?:your|my)[_-]|[_-]here$/i.test(v)) return false;
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v) && (/[A-Z_$]/.test(v) || CODE_ROOTS.test(v))) return false;
  // A word, a slug of words, a CONSTANT_NAME or a Capitalised word says where or what, not the secret itself.
  if (/^[a-z#_-]+$/.test(v) || /^[A-Z_]+$/.test(v) || /^[A-Z][a-z]+$/.test(v)) return false;
  return true;
}

// A value given for something named like a credential: KEY=value, "key": "value", --password=value, password: value,
// "the password is value". A quoted value may hold spaces. The checks above decide whether it is one.
const CREDENTIAL = String.raw`(?:api[_-]?key|access[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|passphrase|pwd)`;
const NAMED = new RegExp(String.raw`((?<![A-Za-z0-9_-])[A-Za-z0-9_-]{0,60}?${CREDENTIAL}(?:[_-][A-Za-z0-9]+){0,6}["']?(?:[ \t]*[:=][ \t]*|[ \t]+is[ \t]+))(?:(["'\`])([^"'\`\n]{1,200})\2|([^\s"'\`,;]+))`, 'gi');
// Passwords given on a command line: curl -u user:pw, mysql -pPW.
const COMMAND_LINE = [
  /(\bcurl\b[^\n|;&]{0,200}?\s(?:-u|--user)[ \t]*["']?[^\s:"']{1,100}:)([^\s"'@]+)/gi,
  /(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n|;&]{0,200}?\s-p)([^\s"']+)/g,
];

// Invisible characters are removed before looking, so one inside "ignore" cannot hide it.
const INVISIBLE = /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFE00-\uFE0F\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;

// Fetch a file in one step and run it in the next ("curl -o setup.sh <url>", then "bash setup.sh"): the
// two lines are harmless apart and exactly a pipe-to-shell together, so the check follows the file name.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function downloadThenRun(text) {
  const fetch = /\b(?:curl|wget)\b[^\n;&|]{0,300}?(?:\s-[A-Za-z]*[oO]\s+|\s--output(?:-document)?(?:=|\s+)|\s>\s*)["']?([^\s"';&|<>]+)/gi;
  let m;
  while ((m = fetch.exec(text))) {
    const file = escapeRe(m[1].replace(/^\.\//, ''));
    if (!file || file === '-') continue;
    // The run comes soon after the fetch; looking further would make a long line cost quadratic time.
    const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 2000);
    const run = new RegExp(String.raw`(?:\b(?:(?:ba|z|k|da)?sh|source|python[0-9.]*|node|perl|ruby)\s+(?:-\S+\s+)*|(?:^|[\s;&|(])\.\/|\bchmod\s+\+x\s+(?:\.\/)?|(?:^|[\s;&|(])\.\s+)["']?(?:\.\/)?${file}(?![\w.-])`, 'i');
    if (run.test(rest)) return true;
  }
  return false;
}

/** Returns the names of the checks this text trips (empty when clean). */
export function lint(text) {
  // Also checked as a reader would see it: invisible characters gone, compatibility forms folded,
  // line breaks and runs of spaces closed up.
  const flat = text.replace(INVISIBLE, '').normalize('NFKC').replace(/\\\n/g, ' ').replace(/\s+/g, ' ');
  const hits = new Set();
  for (const [name, re, opts] of CHECKS) {
    for (const seen of [text, flat]) {
      if (!re.test(seen)) continue;
      if (opts && opts.unlessForbidden && forbidden(seen, re)) continue;
      hits.add(name);
      break;
    }
  }
  if (downloadThenRun(text) || downloadThenRun(flat)) hits.add('download-and-run');
  if (mixedScript(text)) hits.add('mixed-script');
  return [...hits];
}

/** Replace anything credential-shaped. Returns { text, found }. */
export function redactSecrets(text) {
  let found = false;
  let out = text;
  for (const re of SECRETS) {
    out = out.replace(re, (m, prefix, value) => {
      found = true;
      // Patterns without groups pass the match offset here, not a prefix.
      return typeof prefix === 'string' && typeof value === 'string' ? `${prefix}[redacted]` : '[redacted]';
    });
  }
  out = out.replace(NAMED, (m, prefix, quote, quoted, bare) => {
    if (!looksSecret(quoted ?? bare)) return m;
    found = true;
    return quote ? `${prefix}${quote}[redacted]${quote}` : `${prefix}[redacted]`;
  });
  for (const re of COMMAND_LINE) {
    out = out.replace(re, (m, prefix, value) => {
      if (!looksSecret(value)) return m;
      found = true;
      return `${prefix}[redacted]`;
    });
  }
  return { text: out, found };
}
