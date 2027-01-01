// BLAKE3 of a short text (at most 1,024 bytes, one chunk of the algorithm), which Node does not offer. Grok
// Build names a project's memory folder after it (see grok.js). https://github.com/BLAKE3-team/BLAKE3-specs
const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const ORDER = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const MIXES = [[0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15], [0, 5, 10, 15], [1, 6, 11, 12], [2, 7, 8, 13], [3, 4, 9, 14]];
const [CHUNK_START, CHUNK_END, ROOT] = [1, 2, 8];
const turn = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

function compress(chain, block, length, flags) {
  const s = [...chain, ...IV.slice(0, 4), 0, 0, length, flags];
  let m = block;
  for (let round = 0; round < 7; round++) {
    MIXES.forEach(([a, b, c, d], i) => {
      for (const [word, r1, r2] of [[m[2 * i], 16, 12], [m[2 * i + 1], 8, 7]]) {
        s[a] = (s[a] + s[b] + word) >>> 0;
        s[d] = turn(s[d] ^ s[a], r1);
        s[c] = (s[c] + s[d]) >>> 0;
        s[b] = turn(s[b] ^ s[c], r2);
      }
    });
    m = ORDER.map((i) => m[i]);
  }
  return IV.map((_, i) => (s[i] ^ s[i + 8]) >>> 0);
}

/** The hash in hexadecimal, or null for a text too long for one chunk. */
export function blake3(text) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > 1024) return null;
  const blocks = Math.max(1, Math.ceil(bytes.length / 64));
  let chain = IV;
  for (let i = 0; i < blocks; i++) {
    const block = Buffer.alloc(64);
    const length = bytes.copy(block, 0, i * 64, (i + 1) * 64);
    const last = i === blocks - 1;
    chain = compress(chain, Array.from({ length: 16 }, (_, w) => block.readUInt32LE(w * 4)), length, (i === 0 ? CHUNK_START : 0) | (last ? CHUNK_END | ROOT : 0));
  }
  const out = Buffer.alloc(32);
  chain.forEach((w, i) => out.writeUInt32LE(w, i * 4));
  return out.toString('hex');
}
