// The kernel gate's frozen set (frozen-set.json, written by scripts/kernel/frozen-set.ts): every test and recorded session
// that calls the kernel and calls only the slice's methods. A run with KERNEL_SET=frozen runs these and skips the rest
// (tests/support.ts).

import fs from "node:fs";
import path from "node:path";
import type { Method } from "./methods.js";
import { isRecordedPart } from "../shards.js";

export interface FrozenSet {
  /** The commit of `main` whose tests and sessions were listed. */
  readonly commit: string;
  readonly slice: readonly Method[];
  /** What the measuring's branch added so that each method has a test and a session: test files and session names. */
  readonly added: readonly string[];
  /** Tests that call only the slice's methods and are not in the set, with the reason. */
  readonly left_out: readonly { readonly file: string; readonly name: string; readonly reason: string }[];
  /** By test file, each test's title with the methods it calls. */
  readonly tests: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** By name, the methods all checks of the recorded session call. */
  readonly sessions: Readonly<Record<string, string>>;
  /** By session, its checks: by test file, their titles. */
  readonly checks: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

export const FROZEN_FILE = path.join(import.meta.dirname, "frozen-set.json");
export const frozenSet = (): FrozenSet => JSON.parse(fs.readFileSync(FROZEN_FILE, "utf8")) as FrozenSet;

/** The recording a test of a recorded-session file (tests/sessions-<part>.test.ts) checks, from its title: `recorded
 *  sessions (<kinds>) > <recording> > <check>`; null for the file's other tests. */
export const recordingOf = (file: string, name: string): string | null => (isRecordedPart(`/${file}`) ? (name.split(" > ").length > 2 ? name.split(" > ")[1]! : null) : null);

/** Whether the set holds the test `name` of `file`. */
export function inFrozenSet(set: FrozenSet, file: string, name: string): boolean {
  const recording = recordingOf(file, name);
  return recording ? recording in set.sessions : set.tests[file]?.[name] !== undefined;
}

/** The test files a run of the set needs. */
export const frozenFiles = (set: FrozenSet, recordedParts: readonly string[]): string[] => [...Object.keys(set.tests), ...recordedParts];
