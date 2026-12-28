// Written by `cargo run -p xtask -- types` from the crate kernel/api. Do not edit.
// SPDX-License-Identifier: MIT OR Apache-2.0
/* eslint-disable */

/**
 * What the kernel says is at fault, with the parts it names.
 */
export type Alert = { code: string, parts: ReadonlyArray<string>, };

/**
 * For developers and agents. No sentence depends on it.
 */
export type DebugRecord = { 
/**
 * The call into the C++ side that failed.
 */
call: FailedCall | null, 
/**
 * The panic that was caught.
 */
panic: Panic | null, stages: ReadonlyArray<StageTime>, 
/**
 * Every way that was tried, with what came of it.
 */
attempts: ReadonlyArray<Tried>, 
/**
 * Every check, with its result.
 */
checks: ReadonlyArray<Tried>, 
/**
 * What OCCT wrote to its messenger.
 */
messages: ReadonlyArray<string>, memoryBytes: number, 
/**
 * How many bodies the session holds. None where the instance has ended and cannot be asked.
 */
liveBodies: number | null, build: string, };

/**
 * What an operation made, where it came from and what it took.
 */
export type Done<T> = { value: T, history: History, 
/**
 * What was built with a reservation.
 */
notices: ReadonlyArray<Notice>, spent: Spent, };

export type FaceOrigin = { 
/**
 * The face of what was made.
 */
face: number, 
/**
 * The input body, counted from 0 in the order of the request.
 */
input: number, 
/**
 * The input's face.
 */
from: number, };

export type FailedCall = { function: string, step: string, exception: string, message: string, };

/**
 * A failure as a value: the sentence NuoCAD shows, and apart from it what a developer or an agent needs.
 */
export type Failure = { 
/**
 * What failed: the request's `op`, or a basic solid's kind.
 */
operation: string, kind: FailureKind, 
/**
 * The sentence a user reads.
 */
detail: string, 
/**
 * What it was given, in short.
 */
input: string, debug: DebugRecord, };

export type FailureKind = { "type": "refused", refusal: Refusal, } | { "type": "notBuilt", alerts: ReadonlyArray<Alert>, } | { "type": "stopped", stage: string, afterMs: number, } | { "type": "crashed", retried: boolean, } | { "type": "outOfMemory" } | { "type": "internal", unusable: boolean, };

/**
 * Where the parts of what was made came from.
 */
export type History = { generated: Known, modified: Known, deleted: Known, 
/**
 * The faces that came from a face of an input. One that is not listed is new.
 */
faces: ReadonlyArray<FaceOrigin>, };

/**
 * How much is known of where parts came from.
 */
export type Known = "exact" | "inferred" | "unknown";

export type Notice = { code: string, detail: string, };

export type Panic = { message: string, place: string, };

export type Refusal = "input" | "unsupported" | "missing" | "request" | "restarting";

/**
 * What an operation took.
 */
export type Spent = { ms: number, stages: ReadonlyArray<StageTime>, 
/**
 * How often the kernel looked at the deadline; 0 where it could not have stopped. Null without a deadline.
 */
asked: number | null, };

export type StageTime = { stage: string, ms: number, };

export type Tried = { what: string, outcome: string, };
