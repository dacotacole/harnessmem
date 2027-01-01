// Just enough TOML to look up plain values (a word, a number, true or false) in an agent's settings file.
import fs from 'node:fs';

/** Every `table.key` of a TOML text with a plain value, as [[name, value]], the value without quotes. A dot inside a quoted name reads as "·". */
export function tomlValues(text) {
  const out = [];
  let i = 0;
  const skip = (chars) => { while (i < text.length && chars.includes(text[i])) i++; };
  const toLineEnd = () => { const at = text.indexOf('\n', i); i = at === -1 ? text.length : at; };
  /** Past spaces, line ends and comments, as they may stand inside an array. */
  const gap = () => { for (;;) { skip(' \t\r\n'); if (text[i] !== '#') return; toLineEnd(); } };
  /** A string, whichever of TOML's four kinds. */
  const string = () => {
    const q = text[i];
    const long = text.startsWith(q.repeat(3), i);
    const end = long ? q.repeat(3) : q;
    const from = i += end.length;
    while (i < text.length && !text.startsWith(end, i)) {
      if (!long && text[i] === '\n') break; // never closed
      i += q === '"' && text[i] === '\\' ? 2 : 1;
    }
    const s = text.slice(from, i);
    if (text.startsWith(end, i)) i += end.length;
    return s;
  };
  const bare = (stop) => { const from = i; while (i < text.length && !stop.includes(text[i])) i++; return text.slice(from, i).trim(); };
  /** A name, its parts joined by dots. */
  const name = () => {
    const parts = [];
    for (;;) {
      skip(' \t');
      parts.push(text[i] === '"' || text[i] === "'" ? string().replaceAll('.', '·') : bare('.=]#\n"\''));
      skip(' \t');
      if (text[i] !== '.') return parts.join('.');
      i++;
    }
  };
  /** A value. Those of an array are passed over; `deep` is how many arrays and tables it stands in. */
  const value = (at, deep = 0) => {
    const c = text[i];
    if (c === '"' || c === "'") { const s = string(); if (at) out.push([at, s]); return; }
    if ((c !== '[' && c !== '{') || deep > 50) { const s = bare(deep ? ',]}#\n' : '#\n'); if (at) out.push([at, s]); return; }
    i++;
    for (gap(); i < text.length && text[i] !== ']' && text[i] !== '}'; gap()) {
      const before = i;
      if (c === '{') {
        const key = name();
        if (text[i] === '=') { i++; skip(' \t'); value(at && `${at}.${key}`, deep + 1); }
      } else value('', deep + 1);
      gap();
      if (text[i] === ',') i++;
      if (i === before) i++;
    }
    i++;
  };
  let table = '';
  while (i < text.length) {
    gap();
    if (text[i] === '[') {
      skip('[');
      table = `${name()}.`;
    } else if (i < text.length) {
      const key = name();
      if (text[i] === '=') { i++; skip(' \t'); value(`${table}${key}`); }
    }
    toLineEnd();
  }
  return out;
}

/** The text of a settings file: '' when there is none, null when it is there and cannot be read. */
export function settingsText(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (err) { return ['ENOENT', 'ENOTDIR'].includes(err.code) ? '' : null; }
}

/** One value of a settings file, or '' when it is not there or the file cannot be read. */
export const tomlValue = (file, name) => (tomlValues(settingsText(file) || '').find(([k]) => k === name) || [])[1] || '';
