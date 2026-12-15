// Small, exact edits to a JSON settings file that belongs to someone else. Reading the file and writing
// JSON.stringify back would reflow it: its indentation, its inline arrays, how it spells each character.
// Here only the part that changes is rewritten, and taking an entry out removes exactly the text that
// adding it put in, so install followed by uninstall gives back the same bytes.

/** Parse valid JSON text into nodes that know where they sit: { type, start, end, members | items, value }. */
export function parseTree(text) {
  JSON.parse(text); // the authority on validity; what follows only has to find positions in valid JSON
  let i = 0;
  const ws = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i++; };
  const string = () => {
    const start = i;
    for (i++; text[i] !== '"'; i++) if (text[i] === '\\') i++;
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = () => {
    ws();
    const start = i;
    if (text[i] === '{' || text[i] === '[') {
      const object = text[i] === '{';
      const close = object ? '}' : ']';
      const list = [];
      i++;
      ws();
      while (text[i] !== close) {
        ws();
        if (object) {
          const at = i;
          const key = string();
          ws();
          i++; // the colon
          const v = value();
          list.push({ key, start: at, end: v.end, value: v });
        } else {
          const v = value();
          list.push({ start: v.start, end: v.end, value: v });
        }
        ws();
        if (text[i] === ',') i++;
        ws();
      }
      i++;
      return object ? { type: 'object', start, end: i, members: list } : { type: 'array', start, end: i, items: list };
    }
    if (text[i] === '"') { const v = string(); return { type: 'string', start, end: i, value: v }; }
    const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
    i += m[0].length;
    return { type: 'literal', start, end: i, value: JSON.parse(m[0]) };
  };
  return value();
}

/** The member of an object node with this key (the last one, as JSON.parse would have it). */
export function member(node, key) {
  if (!node || node.type !== 'object') return null;
  for (let k = node.members.length - 1; k >= 0; k--) if (node.members[k].key === key) return node.members[k];
  return null;
}

/** How the file is laid out: its line ending and one level of indentation. */
function layout(text) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const m = /\n([ \t]+)\S/.exec(text);
  return { nl, unit: m ? m[1] : '  ' };
}

const lineIndent = (text, at) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1))[0];

/** A value as text, laid out like the file around it (or on one line, where its neighbours are). */
function render(value, indent, { nl, unit }) {
  if (indent === null) return JSON.stringify(value);
  return JSON.stringify(value, null, unit).split('\n').join(nl + indent);
}

const splice = (text, from, to, insert = '') => text.slice(0, from) + insert + text.slice(to);

/** Add an entry at the end of an object (key given) or an array (key null). */
export function append(text, container, key, value) {
  const fmt = layout(text);
  const list = container.members || container.items;
  const head = key === null ? '' : `${JSON.stringify(key)}: `;
  if (list.length) {
    const last = list[list.length - 1];
    let s = last.start;
    while (s > 0 && ' \t\n\r'.includes(text[s - 1])) s--;
    const gap = text.slice(s, last.start); // the whitespace that separates entries here
    const indent = gap.includes('\n') ? gap.slice(gap.lastIndexOf('\n') + 1) : null;
    return splice(text, last.end, last.end, `,${gap || ' '}${head}${render(value, indent, fmt)}`);
  }
  const own = lineIndent(text, container.start);
  const inner = own + fmt.unit;
  return splice(text, container.start + 1, container.end - 1, `${fmt.nl}${inner}${head}${render(value, inner, fmt)}${fmt.nl}${own}`);
}

/** Take entry `k` out of an object or array, with the separator that came with it. */
export function remove(text, container, k) {
  const list = container.members || container.items;
  if (list.length === 1) return splice(text, container.start + 1, container.end - 1);
  if (k > 0) return splice(text, list[k - 1].end, list[k].end);
  return splice(text, list[0].start, list[1].start);
}

/** Replace a value in place, laid out like the line it is on. */
export function replace(text, node, value) {
  const fmt = layout(text);
  const indent = lineIndent(text, node.start);
  return splice(text, node.start, node.end, render(value, indent, fmt));
}
