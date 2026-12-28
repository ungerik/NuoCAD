// SPDX-License-Identifier: MIT OR Apache-2.0
//
// What the kernel module noted in its debug area (kernel/occt/shim/debug.cpp has the layout). After a trap nothing in the
// instance runs any more, but its memory can still be read: the last notes and calls say how far it came.

const MAGIC = 0x524b554e;
const VERSION = 1;
const HEADER = 16;

export interface DebugNote {
  /** Counted from 1 since the instance started. */
  readonly order: number;
  /** Null where the slot was being written when the instance stopped. */
  readonly text: string | null;
  /** How many times in a row. */
  readonly repeats: number;
}

export interface DebugArea {
  /** What the operations said of themselves, and OCCT's warnings, oldest first. */
  readonly notes: readonly DebugNote[];
  /** The functions of the C interface that were called, oldest first. */
  readonly calls: readonly DebugNote[];
}

/** Reads the area of `length` bytes at `at`; null where there is none this code knows. */
export function readDebugArea(memory: ArrayBufferLike, at: number, length: number): DebugArea | null {
  if (length < HEADER || at + length > memory.byteLength) return null;
  // A copy: the text decoder takes no view of a memory that can grow.
  const bytes = new Uint8Array(memory, at, length).slice();
  const data = new DataView(bytes.buffer);
  const word = (i: number) => data.getUint32(i, true);
  const slots = word(8), size = word(12);
  if (word(0) !== MAGIC || word(4) !== VERSION || size <= HEADER || HEADER + 2 * slots * size > length) return null;
  const ring = (from: number): DebugNote[] => {
    const found: DebugNote[] = [];
    for (let i = 0; i < slots; i++) {
      const slot = from + i * size, order = word(slot), used = word(slot + 4);
      if (!order) continue;
      const whole = used <= size - HEADER && check(bytes, slot, used) === word(slot + 12);
      found.push({ order, text: whole ? new TextDecoder().decode(bytes.subarray(slot + HEADER, slot + HEADER + used)) : null, repeats: word(slot + 8) });
    }
    return found.sort((a, b) => a.order - b.order);
  };
  return { notes: ring(HEADER), calls: ring(HEADER + slots * size) };
}

/** FNV-1a over a slot's order, length and repeats, and its text. */
function check(bytes: Uint8Array, slot: number, used: number): number {
  let h = 2166136261;
  const eat = (from: number, n: number) => {
    for (let i = from; i < from + n; i++) h = Math.imul(h ^ bytes[i]!, 16777619) >>> 0;
  };
  eat(slot, 12);
  eat(slot + HEADER, used);
  return h;
}
