// The app's store over an in-process runtime, for UI tests outside tests/ui.test.ts (the same helpers it keeps for
// itself): a fresh connection per test, a mutation that must land, and screen positions of sketch points.

import { CadRuntime } from "../src/runtime/runtime.js";
import type { Envelope, OpCall, Request, Response } from "../src/runtime/protocol.js";
import type { OpResult } from "../src/ops/cadops.js";
import { useStore } from "../src/ui/store.js";
import { activeSketch, endTool, projector } from "../src/ui/sketch/tools.js";
import { syncCamera, view } from "../src/ui/viewport/view.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import type { Transport } from "../src/runtime/client.js";
import { kernel, solver } from "./support.js";

/** The worker transport in-process: each request answered by a CadRuntime on a later tick, as a worker would, and what
 *  the runtime pushes of other clients' changes. */
function inProcess(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      setTimeout(() => {
        const answer = (r: Response) => t.onmessage?.({ data: { nuocad: 1, id, body: r } });
        // What takes no turn among the design's requests is answered beside them, as the worker does (src/runtime/answer.ts).
        const aside = rt.aside(body, session);
        if (aside) void aside.then(answer);
        else answer(rt.handle(body, session));
      }, 0);
    },
  };
  const session = rt.connect((body) => t.onmessage?.({ data: { nuocad: 1, body } }));
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

/** A store connected to a fresh runtime, with no tool, dialog or selection left from an earlier test, and an 800 × 600
 *  view at the default camera 60 mm out. */
export async function connected(): Promise<CadRuntime> {
  const rt = new CadRuntime(kernel, solver);
  endTool();
  useStore.setState({ dialog: null, selection: [], hover: null, busy: false, messages: [], status: null, replay: null, overlay: null });
  await useStore.getState().connect(inProcess(rt));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, distance: 60 });
  syncCamera(camera.get());
  return rt;
}

export async function mutated(call: OpCall, intent: string): Promise<OpResult> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
}

/** A fresh store with a sketch open on XY. */
export async function sketchOnXY(): Promise<CadRuntime> {
  const rt = await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  return rt;
}

/** Screen position of a sketch point (a point id, or coordinates) of the open sketch. */
export function screenOf(p: string | readonly [number, number]): { x: number; y: number } {
  const sk = activeSketch()!;
  const pos = typeof p === "string" ? sk.points.find((q) => q.id === p)!.pos : p;
  return projector(sk)(pos)!;
}

/** The keydown listener installKeys adds, driven with stand-in events (no DOM in the unit lane): `key(k, {ctrl, shift})`;
 *  `inside` names a class the event's target sits in. */
export async function standInKeys(): Promise<(k: string, mods?: { ctrl?: boolean; shift?: boolean; timeStamp?: number; inside?: string }) => void> {
  const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown; innerWidth: number; innerHeight: number };
  const saved = [g.addEventListener, g.removeEventListener];
  const handlers = new Map<string, (e: unknown) => void>();
  g.addEventListener = (type: string, fn: (e: unknown) => void, capture?: boolean) => handlers.set(capture === true ? `${type}:capture` : type, fn);
  g.removeEventListener = () => undefined;
  g.innerWidth ??= 800;
  g.innerHeight ??= 600;
  const { installKeys } = await import("../src/ui/keys.js");
  installKeys();
  [g.addEventListener, g.removeEventListener] = saved;
  let clock = 100_000;
  return (k, m = {}) =>
    handlers.get("keydown")!({ key: k, repeat: false, ctrlKey: m.ctrl ?? false, metaKey: false, altKey: false, shiftKey: m.shift ?? false, timeStamp: m.timeStamp ?? (clock += 5000), target: m.inside ? { tagName: "DIV", closest: (sel: string) => (sel === `.${m.inside}` ? {} : null) } : { tagName: "DIV" }, preventDefault: () => undefined });
}
