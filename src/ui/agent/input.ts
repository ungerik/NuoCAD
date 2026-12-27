// The tab's input endpoint (docs/plans/2026-12-18-agent-views.md, step V8; the tool is src/mcp/ui.ts): a person's
// input, sent as DOM events, so the app handles it as it handles a person's. Pointer events go to the element under the
// point (as the browser hit-tests), one an animation frame as upstream's harness sends one a frame; a drag's moves and
// release go to the element that took the press, as pointer capture sends them. Keys go to what has focus, which the
// app's window listeners hear too; typed text goes into a focused field through its native value setter, so React
// sees the change.
//
// Off unless the app runs in development mode or Preferences › Compute & MCP › MCP & Agent access › "Let the agent use the mouse
// and keyboard" is on (the plan's decision): input moves the user's focus and types into whatever has it.

import { toWorld } from "../../geom/frame.js";
import { UiRefused, type UiAnswer, type UiButton, type UiEndpoint, type UiInput, type UiModifiers, type UiPoint } from "../../mcp/ui.js";
import { start } from "../actions.js";
import { BY_ID } from "../commands.js";
import { useCompute } from "../compute.js";
import { useStore } from "../store.js";
import { HOLD_MS, isHeld, holdCancel } from "../viewport/selectOther.js";
import { toScreen } from "../viewport/view.js";

const BUTTON: Record<UiButton, { button: number; buttons: number }> = { left: { button: 0, buttons: 1 }, middle: { button: 1, buttons: 4 }, right: { button: 2, buttons: 2 } };
/** The pointer the agent's input is: the mouse's own id, so the app's pointer capture takes it. */
const POINTER_ID = 1;

/** Whether input is allowed now: development mode, or the user's preference. */
export function inputAllowed(dev: boolean = import.meta.env?.DEV === true): boolean {
  return dev || useCompute.getState().settings.agentInput;
}

const frame = () => new Promise<void>((r) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => r()) : setTimeout(r, 16)));

/** `tag#id.class` of an element, for the reply. */
function describe(el: Element | null): string | null {
  if (!el) return null;
  const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
  return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${cls}`;
}

/** A point in the window's CSS pixels: world and sketch points through the user's camera, offset by the viewport's
 *  place in the window. */
function windowPoint(p: UiPoint): { x: number; y: number } {
  if ("x" in p) {
    if (p.x < 0 || p.y < 0 || p.x >= innerWidth || p.y >= innerHeight) throw new UiRefused("BadParams", `(${p.x}, ${p.y}) is outside the window (${innerWidth} × ${innerHeight} CSS pixels)`, "give a point inside the window");
    return { x: p.x, y: p.y };
  }
  let world: readonly [number, number, number];
  if ("sketch" in p) {
    const snap = useStore.getState().snapshot;
    const open = snap?.sketches.find((k) => k.stepId === snap.state.activeSketch);
    if (!open) throw new UiRefused("BadParams", "a sketch point needs an open sketch, and none is open", "open one (sketch.create or sketch.edit), or give {world} or {x, y}");
    world = toWorld(open.frame, p.sketch);
  } else world = p.world;
  const s = toScreen([world[0], world[1], world[2]]);
  const vp = document.querySelector(".viewport");
  if (!s || !vp) throw new UiRefused("BadParams", `[${world.join(", ")}] is not in front of the user's camera`, "turn the user's view to it (view.fit with target \"user\"), or give {x, y}");
  const r = vp.getBoundingClientRect();
  const at = { x: r.left + s.x, y: r.top + s.y };
  if (at.x < r.left || at.y < r.top || at.x >= r.right || at.y >= r.bottom) throw new UiRefused("BadParams", `[${world.join(", ")}] falls outside the user's view, at (${Math.round(at.x)}, ${Math.round(at.y)})`, "fit the user's view to it first (view.fit with target \"user\")");
  return at;
}

function pointerInit(at: { x: number; y: number }, b: UiButton, pressed: boolean, m: UiModifiers): PointerEventInit {
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: at.x,
    clientY: at.y,
    screenX: at.x,
    screenY: at.y,
    button: BUTTON[b].button,
    buttons: pressed ? BUTTON[b].buttons : 0,
    pointerId: POINTER_ID,
    pointerType: "mouse",
    isPrimary: true,
    shiftKey: m.shift,
    ctrlKey: m.ctrl,
    altKey: m.alt,
    metaKey: m.meta,
  };
}

/** A pointer event and its mouse twin at `el`. */
function fire(el: Element, type: "down" | "move" | "up", at: { x: number; y: number }, b: UiButton, pressed: boolean, m: UiModifiers): void {
  const init = pointerInit(at, b, pressed, m);
  // A move reports no changed button (button -1), as the browser's does.
  const i = type === "move" ? { ...init, button: -1 } : init;
  el.dispatchEvent(new PointerEvent(`pointer${type}`, i));
  el.dispatchEvent(new MouseEvent(`mouse${type}`, i));
}

const hit = (at: { x: number; y: number }) => document.elementFromPoint(at.x, at.y) ?? document.body;

/** Pointer capture of a synthetic event's pointer fails where the browser has no such pointer down (a headless one):
 *  the app's gesture goes on without it, as a drag here sends its moves to the pressed element anyway. */
function patchCapture(): void {
  const proto = Element.prototype as Element & { __nuocadInput?: true };
  if (proto.__nuocadInput) return;
  proto.__nuocadInput = true;
  for (const name of ["setPointerCapture", "releasePointerCapture"] as const) {
    const orig = proto[name];
    proto[name] = function (this: Element, id: number) {
      try {
        orig.call(this, id);
      } catch {
        // no active pointer by that id: nothing to capture
      }
    };
  }
}

/** Points from `a` to `b`, `steps` moves, `b` the last. */
function between(a: { x: number; y: number }, b: { x: number; y: number }, steps: number): { x: number; y: number }[] {
  return Array.from({ length: steps }, (_, i) => ({ x: a.x + ((b.x - a.x) * (i + 1)) / steps, y: a.y + ((b.y - a.y) * (i + 1)) / steps }));
}

/** The key's code, as a person's keyboard gives it, for the app's code-keyed shortcuts. */
function codeOf(key: string): string {
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (key === " ") return "Space";
  return key;
}

function keyEvent(type: "keydown" | "keyup", key: string, m: UiModifiers): KeyboardEvent {
  return new KeyboardEvent(type, { key, code: codeOf(key), bubbles: true, cancelable: true, composed: true, shiftKey: m.shift, ctrlKey: m.ctrl, altKey: m.alt, metaKey: m.meta });
}

const NO_MODS: UiModifiers = { shift: false, ctrl: false, alt: false, meta: false };

/** Types `ch` into `el` as a person's key would: the key down, the text inserted (unless the down was cancelled), the
 *  key up. */
function typeChar(el: Element, ch: string): void {
  const down = keyEvent("keydown", ch, NO_MODS);
  const go = el.dispatchEvent(down);
  if (go && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
    const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? el.value.length;
    setter.call(el, el.value.slice(0, s) + ch + el.value.slice(e));
    try {
      el.setSelectionRange(s + 1, s + 1);
    } catch {
      // a number field has no selection
    }
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
  } else if (go && el instanceof HTMLElement && el.isContentEditable) {
    document.execCommand?.("insertText", false, ch);
  }
  el.dispatchEvent(keyEvent("keyup", ch, NO_MODS));
}

export interface TabUiOptions {
  /** Development mode (tests set it); default the build's. */
  readonly dev?: boolean;
}

/** The input endpoint of this tab. */
export function tabUiEndpoint(o: TabUiOptions = {}): UiEndpoint {
  patchCapture();
  const state = (): Omit<UiAnswer, "points" | "target"> => {
    const s = useStore.getState();
    return { tool: s.tool, dialog: s.dialog?.kind ?? null, selected: s.selection.length, revision: s.snapshot?.state.revision ?? null };
  };
  return {
    async input(i: UiInput): Promise<UiAnswer> {
      if (!inputAllowed(o.dev)) {
        throw new UiRefused("Disabled", "the user does not let the agent use the mouse and keyboard", "use execute for the change, or ask the user to turn input on", 'Preferences › Compute & MCP › MCP & Agent access › "Let the agent use the mouse and keyboard"');
      }
      switch (i.id) {
        case "ui.click": {
          const at = windowPoint(i.at);
          const el = hit(at);
          fire(el, "move", at, i.button, false, i);
          await frame();
          for (let n = 0; n < (i.double ? 2 : 1); n++) {
            fire(el, "down", at, i.button, true, i);
            // Until the hold is over: a stalled page answers it later than its time.
            if (i.hold) for (let ms = 0; ms < HOLD_MS + 100 || (isHeld() && ms < 4 * HOLD_MS); ms += 50) await new Promise((r) => setTimeout(r, 50));
            else holdCancel();
            await frame();
            fire(el, "up", at, i.button, false, i);
            if (i.button === "left") el.dispatchEvent(new MouseEvent("click", { ...pointerInit(at, i.button, false, i), detail: n + 1 }));
            else if (i.button === "right") el.dispatchEvent(new MouseEvent("contextmenu", pointerInit(at, i.button, false, i)));
            else el.dispatchEvent(new MouseEvent("auxclick", pointerInit(at, i.button, false, i)));
            await frame();
          }
          if (i.double && i.button === "left") el.dispatchEvent(new MouseEvent("dblclick", { ...pointerInit(at, i.button, false, i), detail: 2 }));
          await frame();
          return { points: [at], target: describe(el), ...state() };
        }
        case "ui.drag": {
          const stops = [i.from, ...i.via, i.to].map(windowPoint);
          const from = stops[0]!;
          const el = hit(from);
          fire(el, "move", from, i.button, false, i);
          await frame();
          fire(el, "down", from, i.button, true, i);
          // A frame may take longer than a hold does: only `hold` holds.
          holdCancel();
          await frame();
          let last = from;
          for (const stop of stops.slice(1)) {
            for (const q of between(last, stop, i.steps)) {
              fire(el, "move", q, i.button, true, i);
              await frame();
            }
            last = stop;
          }
          fire(el, "up", last, i.button, false, i);
          await frame();
          return { points: stops, target: describe(el), ...state() };
        }
        case "ui.key": {
          const el = document.activeElement ?? document.body;
          // A printable key into a field types its character, as a person's would; any other key goes down and up.
          if (i.key.length === 1 && !i.ctrl && !i.meta && !i.alt && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) typeChar(el, i.key);
          else {
            el.dispatchEvent(keyEvent("keydown", i.key, i));
            el.dispatchEvent(keyEvent("keyup", i.key, i));
          }
          await frame();
          return { points: [], target: describe(el), ...state() };
        }
        case "ui.text": {
          const el = document.activeElement;
          if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable))) {
            throw new UiRefused("BadParams", `nothing that takes text has focus (${describe(el) ?? "nothing"} has)`, "click the field first (ui.click), or use ui.key for a shortcut");
          }
          for (const ch of i.text) {
            typeChar(el, ch);
            await frame();
          }
          return { points: [], target: describe(el), ...state() };
        }
        case "ui.intent": {
          if (!BY_ID.has(i.command)) throw new UiRefused("UnknownCommand", `no command ${i.command} on NuoCAD's toolbar`, "call list_commands for the ids");
          await start(i.command);
          await frame();
          return { points: [], target: null, ...state() };
        }
      }
    },
  };
}
