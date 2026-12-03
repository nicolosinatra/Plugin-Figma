// Tokenizzatore e utilità geometriche per i content stream PDF, con offset dei byte
// per poter riscrivere parti del flusso senza toccare il resto.

export type Mat = [number, number, number, number, number, number];
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export const mul = (m: Mat, c: Mat): Mat => [
  m[0] * c[0] + m[1] * c[2], m[0] * c[1] + m[1] * c[3],
  m[2] * c[0] + m[3] * c[2], m[2] * c[1] + m[3] * c[3],
  m[4] * c[0] + m[5] * c[2] + c[4], m[4] * c[1] + m[5] * c[3] + c[5],
];

export function invert(m: Mat): Mat | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(m[4] * a + m[5] * c), -(m[4] * b + m[5] * d)];
}

export const apply = (m: Mat, x: number, y: number): [number, number] => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];

export interface Box { x0: number; y0: number; x1: number; y1: number }
export const emptyBox = (): Box => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
export function addPt(b: Box, x: number, y: number) {
  if (x < b.x0) b.x0 = x;
  if (y < b.y0) b.y0 = y;
  if (x > b.x1) b.x1 = x;
  if (y > b.y1) b.y1 = y;
}
export function boxOf(m: Mat, x0: number, y0: number, x1: number, y1: number): Box {
  const b = emptyBox();
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) addPt(b, ...apply(m, x, y));
  return b;
}

// ---------------------------------------------------------------------------
// Token
// ---------------------------------------------------------------------------
export type Tok =
  | { t: 'num'; v: number; s: number; e: number }
  | { t: 'name'; v: string; s: number; e: number }
  | { t: 'str'; v: Uint8Array; s: number; e: number }
  | { t: 'arr'; v: Tok[]; s: number; e: number }
  | { t: 'other'; s: number; e: number } // dizionari, booleani, null…
  | { t: 'op'; v: string; s: number; e: number };

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DL = new Uint8Array(256);
for (const c of '()<>[]{}/%') DL[c.charCodeAt(0)] = 1;

function decodeLiteral(b: Uint8Array, s: number, e: number): Uint8Array {
  // s punta dopo '(' ed e alla ')' finale
  const out: number[] = [];
  for (let i = s; i < e; i++) {
    let c = b[i];
    if (c !== 92) { out.push(c); continue; }
    c = b[++i];
    if (c >= 48 && c <= 55) {
      let v = c - 48;
      for (let k = 0; k < 2 && b[i + 1] >= 48 && b[i + 1] <= 55; k++) v = v * 8 + (b[++i] - 48);
      out.push(v & 255);
    } else if (c === 110) out.push(10);
    else if (c === 114) out.push(13);
    else if (c === 116) out.push(9);
    else if (c === 98) out.push(8);
    else if (c === 102) out.push(12);
    else if (c === 13) { if (b[i + 1] === 10) i++; } // a capo di continuazione
    else if (c === 10) { /* continuazione */ }
    else out.push(c);
  }
  return Uint8Array.from(out);
}

function decodeHex(b: Uint8Array, s: number, e: number): Uint8Array {
  const digits: number[] = [];
  for (let i = s; i < e; i++) {
    const c = b[i];
    const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (v >= 0) digits.push(v);
  }
  if (digits.length % 2) digits.push(0);
  const out = new Uint8Array(digits.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = digits[2 * i] * 16 + digits[2 * i + 1];
  return out;
}

/**
 * Scorre il content stream e chiama onOp(operatore, operandi). Gli array vengono
 * restituiti come token 'arr'. Le immagini inline (BI…EI) sono saltate in blocco.
 */
export function interpret(b: Uint8Array, onOp: (op: Tok & { t: 'op' }, args: Tok[]) => void) {
  const n = b.length;
  let i = 0;
  const stack: Tok[] = [];
  const arrStarts: number[] = [];

  const regular = () => {
    const s = i;
    while (i < n && !WS[b[i]] && !DL[b[i]]) i++;
    return s;
  };

  while (i < n) {
    const c = b[i];
    if (WS[c]) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
    const s = i;
    if (c === 40) {
      let depth = 0;
      for (; i < n; i++) {
        if (b[i] === 92) { i++; continue; }
        if (b[i] === 40) depth++;
        else if (b[i] === 41 && --depth === 0) break;
      }
      stack.push({ t: 'str', v: decodeLiteral(b, s + 1, i), s, e: ++i });
      continue;
    }
    if (c === 60) {
      if (b[i + 1] === 60) {
        let depth = 0;
        while (i < n) {
          if (b[i] === 60 && b[i + 1] === 60) { depth++; i += 2; }
          else if (b[i] === 62 && b[i + 1] === 62) { depth--; i += 2; if (!depth) break; }
          else if (b[i] === 40) {
            let d2 = 0;
            for (; i < n; i++) { if (b[i] === 92) { i++; continue; } if (b[i] === 40) d2++; else if (b[i] === 41 && --d2 === 0) { i++; break; } }
          } else i++;
        }
        stack.push({ t: 'other', s, e: i });
      } else {
        while (i < n && b[i] !== 62) i++;
        stack.push({ t: 'str', v: decodeHex(b, s + 1, i), s, e: ++i });
      }
      continue;
    }
    if (c === 91) { arrStarts.push(stack.length); stack.push({ t: 'other', s, e: s + 1 }); i++; continue; }
    if (c === 93) {
      i++;
      const at = arrStarts.pop();
      if (at === undefined) continue;
      const items = stack.splice(at);
      stack.push({ t: 'arr', v: items.slice(1), s: items[0].s, e: i });
      continue;
    }
    if (c === 123 || c === 125) { i++; continue; }
    if (c === 47) {
      i++;
      const st = regular();
      stack.push({ t: 'name', v: String.fromCharCode(...b.subarray(st, i)), s, e: i });
      continue;
    }
    regular();
    if (i === s) { i++; continue; }
    const word = String.fromCharCode(...b.subarray(s, i));
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
      const v = Number(word);
      if (!Number.isNaN(v)) { stack.push({ t: 'num', v, s, e: i }); continue; }
    }
    if (word === 'true' || word === 'false' || word === 'null') { stack.push({ t: 'other', s, e: i }); continue; }
    if (arrStarts.length) { stack.push({ t: 'other', s, e: i }); continue; }
    if (word === 'BI') {
      while (i < n && !(WS[b[i - 1]] && b[i] === 69 && b[i + 1] === 73 && (i + 2 >= n || WS[b[i + 2]]))) i++;
      i += 2;
      stack.length = 0;
      continue;
    }
    onOp({ t: 'op', v: word, s, e: i }, stack.splice(0));
  }
}

/** Numero in formato compatto per il content stream */
export const fmtNum = (v: number) => {
  if (Math.abs(v) < 1e-7) return '0';
  const s = v.toFixed(5).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};

/** Stringa PDF letterale per byte arbitrari */
export function pdfLiteral(bytes: Uint8Array | number[]): string {
  let out = '(';
  for (const c of bytes) {
    if (c === 40 || c === 41 || c === 92) out += '\\' + String.fromCharCode(c);
    else if (c < 32 || c > 126) out += '\\' + c.toString(8).padStart(3, '0');
    else out += String.fromCharCode(c);
  }
  return out + ')';
}
