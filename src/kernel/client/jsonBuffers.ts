// SPDX-License-Identifier: MIT OR Apache-2.0
//
// What JSON cannot carry, on the way into the kernel module and out of it (docs/kernel-api.md, "What JSON cannot carry").
// Arrays of numbers and bytes lie beside the text, which says `{"buffer": n}` where the n-th belongs. A number that is not
// finite would be written as null; only the points an edge is picked by may hold one, since the operation itself answers
// that no edge is there. `-0`, which JSON.stringify writes as 0, is written as -0: a wall's angles are told from the signs of
// a frame's zeros. Where a whole number belongs it stays 0, as Rust reads -0 as no whole number. Text that is no Unicode (half of a surrogate pair) gets U+FFFD in that place.

import type { BodyId, Request } from "../generated/api.js";

export type Part = Uint8Array | Float32Array | Float64Array | Uint32Array;

/** A request as the module takes it. */
export interface Written {
  readonly text: string;
  readonly buffers: readonly Uint8Array[];
}

/** The fields whose points pick edges by their midpoints (kernel/api/src/request.rs, `places`). */
const PICKED = /^(?:from\.|to\.)?(?:edges|holes)\.\d+\.\d+$/;
/** The fields that hold a whole number, wherever they are; tests/kernel-api.test.ts holds them to the schema. */
export const WHOLE = /(?:^|\.)(?:root|product|face|other|index|iterations|across|samples|session|serial|buffer|(?:faces|aFaces|bFaces|open)\.\d+|faces\.\d+\.0)$/;

/** `request` as text and buffers, or the place of a number in it that is not finite. */
export function written(request: Request): Written | { readonly broken: string } {
  const buffers: Uint8Array[] = [];
  let broken = false, negativeZero = false;
  const plain = (x: unknown): unknown => {
    if (typeof x === "number") {
      if (!Number.isFinite(x)) broken = true;
      if (Object.is(x, -0)) negativeZero = true;
      return x;
    }
    if (typeof x !== "object" || x === null) return x;
    if (Array.isArray(x)) return x.map(plain);
    if (ArrayBuffer.isView(x)) {
      if ((x instanceof Float64Array || x instanceof Float32Array) && !x.every(Number.isFinite)) broken = true;
      return { buffer: buffers.push(new Uint8Array(x.buffer, x.byteOffset, x.byteLength)) - 1 };
    }
    const out: Record<string, unknown> = {};
    for (const k in x) out[k] = plain((x as Record<string, unknown>)[k]);
    return out;
  };
  const value = plain(request);
  const at = broken ? firstBroken(request, "") : null;
  if (at !== null) return { broken: at };
  const text = JSON.stringify(value);
  // JSON.stringify escapes half a pair and nothing else of that range.
  const halves = /\\ud[89a-f]/.test(text);
  if (!halves && !negativeZero) return { text, buffers };
  // A text no string of the request holds, in the place of each -0 until the rest is written.
  let mark = "-0";
  while (text.includes(mark)) mark += "~";
  const exactly = (x: unknown, at: string): unknown => {
    if (Object.is(x, -0)) return WHOLE.test(at) ? 0 : mark;
    if (halves && typeof x === "string") return x.replace(/\p{Surrogate}/gu, "\u{fffd}");
    if (typeof x !== "object" || x === null) return x;
    if (Array.isArray(x)) return x.map((v, i) => exactly(v, `${at}.${i}`));
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, exactly(v, at ? `${at}.${k}` : k)]));
  };
  const exact = JSON.stringify(exactly(value, ""));
  return { text: negativeZero ? exact.replaceAll(`"${mark}"`, "-0") : exact, buffers };
}

function firstBroken(x: unknown, at: string): string | null {
  if (typeof x === "number") return Number.isFinite(x) || PICKED.test(at) ? null : at;
  if (typeof x !== "object" || x === null) return null;
  if (ArrayBuffer.isView(x) && !(x instanceof Float64Array || x instanceof Float32Array)) return null;
  for (const [k, v] of Object.entries(x)) {
    const found = firstBroken(v, at ? `${at}.${k}` : k);
    if (found !== null) return found;
  }
  return null;
}

/** `value`, which nobody else holds yet, with each `{buffer: n}` in it exchanged for the n-th of `buffers`. */
export function withBuffers<T>(value: T, buffers: readonly Part[]): T {
  let left = buffers.length;
  const filled = (x: unknown): unknown => {
    if (!left || typeof x !== "object" || x === null) return x;
    const n = (x as { buffer?: unknown }).buffer;
    if (typeof n === "number") {
      left--;
      return buffers[n];
    }
    for (const k in x) {
      const own = x as Record<string, unknown>;
      own[k] = filled(own[k]);
    }
    return x;
  };
  return filled(value) as T;
}

/** The ids of bodies in a request or an answer, in the order they stand there, each once. */
export function bodiesIn(value: unknown): BodyId[] {
  const found = new Map<string, BodyId>();
  const look = (x: unknown): void => {
    if (typeof x !== "object" || x === null || ArrayBuffer.isView(x)) return;
    const { session, serial } = x as Partial<BodyId>;
    if (typeof session === "number" && typeof serial === "number") found.set(keyOf({ session, serial }), { session, serial });
    else for (const k in x) look((x as Record<string, unknown>)[k]);
  };
  look(value);
  return [...found.values()];
}

export const keyOf = (id: BodyId): string => `${id.session}:${id.serial}`;
