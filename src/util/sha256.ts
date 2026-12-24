// SHA-256 (FIPS 180-4) over the UTF-8 bytes of a string, synchronous and dependency-free: replay keys its memo
// with it, and replay must run where node:crypto does not (a browser) and where Web Crypto is async only.
// tests/replay.test.ts checks it against node:crypto.

const PRIMES: number[] = [];
for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every((p) => n % p !== 0)) PRIMES.push(n);
/** The first 32 bits of the fractional parts of the square roots (H) and cube roots (K) of the first primes. */
const frac32 = (x: number): number => ((x - Math.floor(x)) * 2 ** 32) >>> 0;
const H0 = PRIMES.slice(0, 8).map((p) => frac32(Math.sqrt(p)));
const K = Int32Array.from(PRIMES, (p) => frac32(Math.cbrt(p)));
/** The message schedule of the block at hand. */
const W = new Int32Array(64);

export function sha256(text: string): string {
  return sha256Bytes(new TextEncoder().encode(text));
}

/** SHA-256 over bytes (a project file's asset is named by it). */
export function sha256Bytes(bytes: Uint8Array): string {
  const whole = bytes.length - (bytes.length % 64);
  const h = Int32Array.from(H0);
  for (let off = 0; off < whole; off += 64) block(h, bytes, off);
  // The rest, the closing bit and the length in bits: one block more, or two.
  const tail = new Uint8Array(bytes.length - whole + 9 <= 64 ? 64 : 128);
  tail.set(bytes.subarray(whole));
  tail[bytes.length - whole] = 0x80;
  const view = new DataView(tail.buffer);
  const bits = bytes.length * 8;
  view.setUint32(tail.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(tail.length - 4, bits >>> 0);
  for (let off = 0; off < tail.length; off += 64) block(h, tail, off);
  let out = "";
  for (const x of h) out += (x >>> 0).toString(16).padStart(8, "0");
  return out;
}

/** One block of 64 bytes at `off` into the state `h`, in 32-bit integers throughout (`| 0`): a number past 2³¹ is a
 *  float to the engine, and with those the same sums took several times as long. */
function block(h: Int32Array, bytes: Uint8Array, off: number): void {
  for (let i = 0; i < 16; i++, off += 4) W[i] = (bytes[off]! << 24) | (bytes[off + 1]! << 16) | (bytes[off + 2]! << 8) | bytes[off + 3]!;
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15]!, b = W[i - 2]!;
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) | 0;
  }
  let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]!;
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (k + s1 + ((e & f) ^ (~e & g)) + K[i]! + W[i]!) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    k = g, g = f, f = e, e = (d + t1) | 0, d = c, c = b, b = a, a = (t1 + t2) | 0;
  }
  h[0] = h[0]! + a, h[1] = h[1]! + b, h[2] = h[2]! + c, h[3] = h[3]! + d, h[4] = h[4]! + e, h[5] = h[5]! + f, h[6] = h[6]! + g, h[7] = h[7]! + k;
}
