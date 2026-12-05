// Minimal PBO reader: reads the header and returns the entries a filter selects, decompressing LZSS
// ("Cprs") entries. Only the selected entries are read, so large asset PBOs cost little.
import { closeSync, openSync, readSync } from 'node:fs';

const VERS = 0x56657273;
const CPRS = 0x43707273;

/** Reads a PBO and returns { properties, entries: [{ name, data: Buffer }] } for entries where filter(name). */
export function readPbo(path, filter = () => true) {
  const fd = openSync(path, 'r');
  try {
    const read = (pos, len) => {
      const b = Buffer.alloc(len);
      const n = readSync(fd, b, 0, len, pos);
      return b.subarray(0, n);
    };
    // The header is at most a few MiB; read in growing chunks until it is complete.
    let head = read(0, 1 << 16);
    let pos = 0;
    const need = (n) => {
      while (pos + n > head.length) {
        const more = read(head.length, head.length);
        if (!more.length) throw new Error(`${path}: truncated header`);
        head = Buffer.concat([head, more]);
      }
    };
    const cstring = () => {
      for (;;) {
        const end = head.indexOf(0, pos);
        if (end >= 0) {
          const s = head.toString('latin1', pos, end);
          pos = end + 1;
          return s;
        }
        need(head.length - pos + 1);
      }
    };
    const properties = {};
    const headers = [];
    for (;;) {
      const name = cstring();
      need(20);
      const method = head.readUInt32LE(pos);
      const originalSize = head.readUInt32LE(pos + 4);
      const dataSize = head.readUInt32LE(pos + 16);
      pos += 20;
      if (name === '' && method === VERS) {
        for (let key = cstring(); key !== ''; key = cstring()) properties[key] = cstring();
        continue;
      }
      if (name === '') break;
      headers.push({ name: name.replaceAll('\\', '/'), method, originalSize, dataSize });
    }
    const entries = [];
    let dataPos = pos;
    for (const h of headers) {
      if (filter(h.name)) {
        const raw = read(dataPos, h.dataSize);
        const compressed = h.method === CPRS || (h.originalSize !== 0 && h.originalSize !== h.dataSize);
        entries.push({ name: h.name, data: compressed ? lzss(raw, h.originalSize) : raw });
      }
      dataPos += h.dataSize;
    }
    return { properties, entries };
  } finally {
    closeSync(fd);
  }
}

/** BI's LZSS variant: 4 KiB window, one flag byte per 8 tokens, 2-byte back references of length 3 to 18. */
function lzss(input, outSize) {
  const out = Buffer.alloc(outSize);
  let i = 0;
  let o = 0;
  while (o < outSize && i < input.length) {
    const flags = input[i++];
    for (let bit = 0; bit < 8 && o < outSize; bit++) {
      if (flags & (1 << bit)) {
        out[o++] = input[i++];
      } else {
        const b1 = input[i++];
        const b2 = input[i++];
        const rpos = o - (b1 + ((b2 & 0xf0) << 4));
        const rlen = (b2 & 0x0f) + 3;
        for (let k = 0; k < rlen && o < outSize; k++) {
          const src = rpos + k;
          out[o++] = src < 0 ? 0x20 : out[src];
        }
      }
    }
  }
  return out;
}
