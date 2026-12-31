// @vitest-environment happy-dom
// Preferences › Compute and "Vectorize with Unlimited-SVG..." in the app (src/ui/compute.ts, vectorize.ts,
// dialogs/ComputePage.tsx, dialogs/VectorizeDialog.tsx; docs/plans/2026-12-13-plan-scans.md, P6): the page's settings
// and where they are kept, pairing and Test connection over a stand-in fetch, the Preferences window's Cancel and
// Restore page defaults, the tokens kept out of everything a design or a session keeps, and the vectorize flow with a
// stand-in provider ending in the Insert SVG dialog placed on the canvas, then inserted.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Vec3 } from "../src/kernel/types";
import type { CanvasView } from "../src/ops/canvas";
import { toWorld } from "../src/geom/frame";
import { ComputeError } from "../src/compute/errors";
import type { ComputeHost, ComputeTask, Progress, RunOptions, SvgVectorizeOutput } from "../src/compute/types";
import { apply, MODEL_VIEW_SIDE, padGeometry } from "../src/compute/unlimitedSvg";
import { canvasById, canvasMenuItems } from "../src/ui/canvasActions";
import { COMPUTE_KEY, computeSettings, computeUnready, DEFAULT_COMPUTE, parseComputeSettings, setComputeEnv, setComputeSettings, testConnection, useCompute } from "../src/ui/compute";
import { ComputePage } from "../src/ui/dialogs/ComputePage";
import { DialogDock } from "../src/ui/dialogs/Dialogs";
import { useInsertSvgSource, type InsertSvgState } from "../src/ui/dialogs/insertSvg";
import { openPreferences, pressPrefsButton, usePrefsWindow } from "../src/ui/dialogs/prefsPages";
import { VectorizeDialog } from "../src/ui/dialogs/VectorizeDialog";
import { configurePrefsStorage, type PrefsStorage } from "../src/ui/prefs";
import { useStore } from "../src/ui/store";
import { recorder } from "../src/ui/track";
import { planeOf, setImagePreparer, setVectorizeHost, useVectorize, vectorizeCanvas } from "../src/ui/vectorize";
import { connected, mutated } from "./ui-support";
import { imageToModel } from "./unlimited-svg-support";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A made-up Hugging Face token, put together at run time so secret scanners do not take the source for a credential. */
const HF = ["hf", "TESTtokenABCDEFGHIJKLMNOPQRSTU"].join("_");
const BRIDGE_TOKEN = "bridgeTOKEN_0123456789abcdefghijklmnop";

function storage(): PrefsStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

let store = storage();
let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  store = storage();
  configurePrefsStorage({ storage: store });
  setComputeSettings(DEFAULT_COMPUTE);
  useCompute.setState({ check: { state: "idle" }, pairing: { state: "idle" } });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  document.body.innerHTML = "";
  setComputeEnv(null);
  setVectorizeHost(null);
  setImagePreparer(null);
  recorder.dispose();
  useVectorize.setState({ open: false, canvas: null, name: "", host: "", stage: "preparing", progress: null, startedAt: 0, error: null });
  usePrefsWindow.setState({ open: false, snapshot: null, compute: null });
});

function render(...els: Parameters<typeof createElement>[0][]): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(createElement("div", null, ...els.map((e, i) => createElement(e as never, { key: i })))));
  return host;
}

async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 0)));
  if (!ok()) throw new Error(`timed out waiting for ${what}`);
}

const button = (el: HTMLElement, text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text))!;
const field = (el: HTMLElement, label: string) => el.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
function type(input: HTMLInputElement, text: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

describe("Preferences › Compute", () => {
  // Value: protects=the page as a person fills it in: the provider's own fields, tokens in password fields, every
  // change stored at once under nuocad.compute (never in the preferences, which a host may sync elsewhere);
  // fails_when=a token is shown in clear, written under the preferences' key, or a field does not reach the settings;
  // why_new=new; seam=ComputePage, setComputeSettings.
  it("shows each provider's fields, and keeps them under their own key", () => {
    const el = render(ComputePage);
    expect(el.querySelector('[role="radiogroup"][aria-label="Compute provider"]')).not.toBeNull();
    expect(field(el, "Hugging Face token")).toBeNull();
    act(() => button(el, "HF Space").click());
    expect(computeSettings().provider).toBe("hfSpace");
    expect(field(el, "Space").value).toBe("akhaliq/Unlimited-SVG-ZeroGPU");
    const token = field(el, "Hugging Face token");
    expect(token.type).toBe("password");
    type(token, ` ${HF} `);
    expect(computeSettings().hfToken).toBe(HF);
    act(() => button(el, "HF Endpoint").click());
    type(field(el, "Endpoint URL"), "https://abc.endpoints.huggingface.cloud");
    expect(field(el, "Model name").value).toBe("baidu/Unlimited-SVG");
    expect(field(el, "Hugging Face token").value).toBe(HF);
    act(() => button(el, "Local bridge").click());
    expect(field(el, "Bridge address").value).toBe("http://127.0.0.1:8765");
    expect(field(el, "Pairing code")).not.toBeNull();
    expect(JSON.parse(store.data.get(COMPUTE_KEY)!)).toMatchObject({ provider: "bridge", hfToken: HF, endpointUrl: "https://abc.endpoints.huggingface.cloud" });
    expect(store.data.get("nuocad.prefs") ?? "").not.toContain(HF);
    expect(el.textContent).toContain("never in a design file, the log, a recorded session or a session track");
  });

  // Value: protects=pairing from the page (the code sent once, the token kept, then Forget) and Test connection's
  // answer, with a server that echoes the token shown redacted; fails_when=a pairing token is lost, or an error text
  // shows a token; why_new=new; seam=pairWithBridge, testConnection.
  it("pairs with the bridge, tests the connection, and never shows a token", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    setComputeEnv({
      fetch: (async (u: RequestInfo | URL, init: RequestInit = {}) => {
        sent.push({ url: String(u), init });
        if (String(u).endsWith("/v1/pair")) return JSON.parse(String(init.body)).code === "ABCD-EFGH" ? json({ token: BRIDGE_TOKEN }) : json({ error: { code: "auth", message: "That is not the pairing code the bridge printed." } }, 401);
        if (String(u).endsWith("/v1/health")) return json({ ok: true, name: "nuocad-bridge", version: "1", paired: true, adapters: [{ name: "unlimited-svg", type: "openai-chat", kinds: ["svg.vectorize"], status: "ready", queued: 0, running: 0 }] });
        return json({ error: `Invalid token ${HF}` }, 401);
      }) as typeof fetch,
    });
    setComputeSettings({ provider: "bridge" });
    const el = render(ComputePage);
    type(field(el, "Pairing code"), "WXYZ-WXYZ");
    act(() => button(el, "Pair").click());
    await until(() => useCompute.getState().pairing.state === "error", "the refusal");
    expect(el.querySelector('[role="alert"]')!.textContent).toMatch(/not the pairing code/);
    type(field(el, "Pairing code"), "ABCD-EFGH");
    act(() => button(el, "Pair").click());
    await until(() => computeSettings().bridgeToken !== "", "the token");
    expect(computeSettings().bridgeToken).toBe(BRIDGE_TOKEN);
    expect(el.textContent).toContain("Paired");
    expect(el.textContent).not.toContain(BRIDGE_TOKEN);
    act(() => button(el, "Test Connection").click());
    await until(() => useCompute.getState().check.state === "ok", "the check");
    expect(el.textContent).toContain("nuocad-bridge 1 answers. Adapters: unlimited-svg (svg.vectorize): ready.");
    expect((sent.at(-1)!.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer ${BRIDGE_TOKEN}`);
    act(() => button(el, "Forget").click());
    expect(computeSettings().bridgeToken).toBe("");
    expect(computeUnready()).toMatch(/local bridge needs/);

    setComputeSettings({ provider: "hfEndpoint", endpointUrl: "https://abc.endpoints.huggingface.cloud", hfToken: HF });
    await testConnection();
    const shown = useCompute.getState().check;
    expect(shown).toMatchObject({ state: "error" });
    expect((shown as { text: string }).text).toMatch(/refused the token/);
    expect((shown as { text: string }).text).not.toContain(HF);
  });

  // Value: protects=the Preferences window's buttons on this page: Cancel puts the settings back (the pairing token
  // apart, since its code is used up), Restore page defaults resets the fields but keeps the tokens;
  // fails_when=Cancel leaves a half-typed provider, or Restore deletes a token; why_new=new; seam=pressPrefsButton.
  it("puts settings back on Cancel, keeping a pairing, and Restore keeps the tokens", () => {
    setComputeSettings({ provider: "hfSpace", hfToken: HF, temperature: 0.2 });
    openPreferences("Compute");
    setComputeSettings({ provider: "bridge", bridgeUrl: "http://127.0.0.1:9000", bridgeToken: BRIDGE_TOKEN });
    pressPrefsButton("cancel");
    expect(computeSettings()).toMatchObject({ provider: "hfSpace", bridgeUrl: "http://127.0.0.1:8765", bridgeToken: BRIDGE_TOKEN, temperature: 0.2 });
    openPreferences("Compute");
    pressPrefsButton("defaults");
    expect(computeSettings()).toEqual({ ...DEFAULT_COMPUTE, hfToken: HF, bridgeToken: BRIDGE_TOKEN });
    pressPrefsButton("ok");
    expect(parseComputeSettings('{"provider":"gpu","temperature":9,"hfToken":5,"space":"o/s"}')).toEqual({ ...DEFAULT_COMPUTE, space: "o/s" });
    expect(parseComputeSettings("not json")).toEqual(DEFAULT_COMPUTE);
  });

  // Value: protects=a token removed with Forget Token stays removed when the window is then cancelled, as a pairing
  // made in it stays made; fails_when=Cancel puts the forgotten token back into the settings and the browser's
  // storage; why_new=review finding; seam=restoreComputeSettings.
  it("keeps a forgotten HF token forgotten on Cancel", () => {
    setComputeSettings({ provider: "hfSpace", hfToken: HF });
    openPreferences("Compute");
    const el = render(ComputePage);
    act(() => button(el, "Forget Token").click());
    expect(computeSettings().hfToken).toBe("");
    act(() => pressPrefsButton("cancel"));
    expect(computeSettings()).toMatchObject({ provider: "hfSpace", hfToken: "" });
    expect(store.data.get(COMPUTE_KEY)).not.toContain(HF);
  });

  // Value: protects=Cancel still undoes a token edit (a field cleared by hand comes back), while a token removed with
  // Forget Token never comes back, even after another was typed; fails_when=Cancel judges by whether the field is
  // empty now; why_new=review of the Forget-then-Cancel fix 2026-12-14; seam=restoreComputeSettings, forgetToken.
  it("puts back a token cleared by hand on Cancel, and never a forgotten one", () => {
    const other = ["hf", "OTHERtokenABCDEFGHIJKLMNOPQR"].join("_");
    setComputeSettings({ provider: "hfSpace", hfToken: HF });
    openPreferences("Compute");
    act(() => setComputeSettings({ hfToken: "" })); // the field cleared by hand
    act(() => pressPrefsButton("cancel"));
    expect(computeSettings().hfToken).toBe(HF);
    openPreferences("Compute");
    const el = render(ComputePage);
    act(() => button(el, "Forget Token").click());
    act(() => setComputeSettings({ hfToken: other }));
    act(() => pressPrefsButton("cancel"));
    expect(computeSettings().hfToken).toBe("");
    expect(store.data.get(COMPUTE_KEY)).not.toContain(HF);
  });
});

// ---- the vectorize flow ---------------------------------------------------------------------------------------------

/** A PNG's header (canvas.insert reads only that). */
function png(w: number, h: number): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, Math.floor(Math.random() * 255));
  return new Uint8Array(b);
}

const W = 400, H = 200;
/** A square outline round picture pixel (120, 60), 40 px across, in the model's 1024 square, with its background. */
const BOX: readonly [number, number][] = [[100, 40], [140, 40], [140, 80], [100, 80]];
function answer(): string {
  const toModel = imageToModel([0, 0, MODEL_VIEW_SIDE, MODEL_VIEW_SIDE], padGeometry(W, H), W, H);
  const d = BOX.map((p, i) => `${i ? "L" : "M"}${apply(toModel, p).join(" ")}`).join(" ") + " Z";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><g id="background"><path fill="#fff" d="M0 0H1024V1024H0Z"/></g><path stroke="#000" fill="none" stroke-width="2" d="${d}"/></svg>`;
}

/** A provider that answers `answer()` when `release` is called, reporting progress meanwhile. */
function standIn(fail?: ComputeError) {
  let release: () => void = () => undefined;
  const calls: { task: ComputeTask; opts: RunOptions }[] = [];
  const h: ComputeHost = {
    describe: () => "a stand-in",
    check: async () => "ok",
    run: (async (task: ComputeTask, opts: RunOptions = {}) => {
      calls.push({ task, opts });
      opts.onProgress?.({ phase: "streaming", message: "Drawing…", tokens: 12 } satisfies Progress);
      await new Promise<void>((ok, no) => {
        release = ok;
        opts.signal?.addEventListener("abort", () => no(new ComputeError("cancelled", "Cancelled.")));
      });
      if (fail) throw fail;
      return { svg: answer(), meta: { provider: "hfSpace", model: "m", tokens: 99, takes: 2, elapsedMs: 61_000 } } satisfies SvgVectorizeOutput;
    }) as ComputeHost["run"],
  };
  return { host: h, calls, release: () => release() };
}

/** A 400 × 200 px canvas on XZ, moved, turned and flipped. */
async function aCanvas(): Promise<CanvasView> {
  await connected();
  const added = await useStore.getState().addAsset(png(W, H));
  if (!added.ok) throw new Error(added.error.what);
  const r = await mutated({ op: "execute", id: "canvas.insert", params: { path: added.value.asset, plane: "XZ", offset: 4, center: [12, 7], width: 80, angle: 25, flip: true, name: "Floor plan" } }, "a canvas");
  return canvasById(r.canvas!)!;
}

const dialog = () => useStore.getState().dialog as InsertSvgState | null;

describe("Vectorize with Unlimited-SVG...", () => {
  // Value: protects=the canvas menu item, and with no provider a window that says so and opens Preferences › Compute;
  // fails_when=the item calls nothing, or a click without a provider fails silently; why_new=new;
  // seam=canvasMenuItems, vectorizeCanvas's setup stage.
  it("with no provider, says so and links to the Compute page", async () => {
    const v = await aCanvas();
    const item = canvasMenuItems(v).find((i) => typeof i === "object" && "label" in i && i.label === "Vectorize with Unlimited-SVG...");
    expect(item).toBeDefined();
    const el = render(VectorizeDialog);
    await act(async () => (item as { run: () => void }).run());
    await until(() => useVectorize.getState().open, "the window");
    expect(useVectorize.getState().stage).toBe("setup");
    expect(el.querySelector('[role="dialog"]')!.textContent).toContain("No compute provider is set up.");
    act(() => button(el, "Open Compute Preferences").click());
    expect(useVectorize.getState().open).toBe(false);
    const w = usePrefsWindow.getState();
    expect(w.open).toBe(true);
    expect(w.page).toBe((await import("../src/ui/dialogs/prefsPages")).PAGES.findIndex((p) => p.id === "Compute"));
  });

  // Value: protects=the whole flow: progress and elapsed time while the provider works, then Insert SVG pre-filled
  // with the drawing placed on the canvas (its plane, at, scale, angle, viewbox sizing, the background switched off),
  // and OK inserting it so the outline lands on its pixels; the log holds the SVG, never the model call or a token;
  // fails_when=the dialog opens on another plane, a field is rounded off the picture, the background is inserted, or
  // a token reaches the log, the track or a message; why_new=new; seam=vectorizeCanvas, vectorizedDialog.
  it("ends in Insert SVG placed on the picture, and OK lands the drawing on it", async () => {
    setComputeSettings({ provider: "hfSpace", hfToken: HF, bridgeToken: BRIDGE_TOKEN });
    const v = await aCanvas();
    recorder.start();
    const p = standIn();
    setVectorizeHost(() => p.host);
    setImagePreparer(async (bytes) => ({ png: new Uint8Array([bytes.length, 1, 2, 3, 4, 5, 6, 7]), width: W, height: H }));
    const el = render(VectorizeDialog, DialogDock);
    await act(async () => void vectorizeCanvas(v.id));
    await until(() => useVectorize.getState().stage === "running" && p.calls.length === 1, "the call");
    const win = el.querySelector('[role="dialog"][aria-label="Vectorize with Unlimited-SVG"]')!;
    expect(win.textContent).toContain("Floor plan");
    expect(win.textContent).toContain("a stand-in");
    expect(win.textContent).toContain("Drawing…");
    expect(win.querySelector(".elapsed")!.textContent).toMatch(/^0:0\d$/);
    expect(p.calls[0]!.task).toMatchObject({ kind: "svg.vectorize", input: { temperature: 0 } });
    p.release();
    await until(() => dialog()?.kind === "insertSvg", "Insert SVG");
    expect(useVectorize.getState().open).toBe(false);
    const d = dialog()!;
    expect(d).toMatchObject({ file: "Floor plan (Unlimited-SVG).svg", plane: planeOf(v.frame), align: "center", sizeFrom: "viewbox" });
    expect(Object.values(d.filter.picks)).toEqual([false]); // the background
    expect(useInsertSvgSource.getState().source!.text).toContain("<g transform=");
    expect(useStore.getState().status?.text).toMatch(/Unlimited-SVG drew Floor plan in 61 s \(2 calls\)/);

    await until(() => dialog()?.auto !== null && ![...el.querySelectorAll("button")].find((b) => b.textContent === "OK")?.disabled, "OK");
    act(() => [...el.querySelectorAll("button")].find((b) => b.textContent === "OK")!.click());
    await until(() => dialog() === null, "the insert");
    const snap = useStore.getState().snapshot!;
    const steps = snap.steps.slice(-2);
    expect(steps.map((s) => s.command)).toEqual(["sketch.create", "sketch.insert_svg"]);
    expect(steps[1]!.params["text"]).toEqual(expect.stringContaining("<path"));
    expect(steps[1]!.params["text"]).not.toContain("M0 0H1024V1024H0Z");
    // The outline's corners land on the canvas's pixels.
    const sk = snap.sketches.find((k) => k.stepId === steps[0]!.stepId)!;
    const world = sk.points.map((q) => toWorld(sk.frame, q.pos));
    const c = canvasById(v.id)!;
    const [bl, br, , tl] = c.corners;
    for (const [x, y] of BOX) {
      const s = x / W, t = 1 - y / H;
      const want = [0, 1, 2].map((k) => bl[k]! + (br[k]! - bl[k]!) * s + (tl[k]! - bl[k]!) * t) as unknown as Vec3;
      const best = Math.min(...world.map((q) => Math.hypot(q[0] - want[0], q[1] - want[1], q[2] - want[2])));
      expect(best, `corner ${x},${y}`).toBeLessThan(1e-6 * 80);
    }

    // Nothing a design or a session keeps holds a token or the model call.
    const kept = [JSON.stringify(snap.steps), JSON.stringify(recorder.recorded()), JSON.stringify(useStore.getState().messages), store.data.get("nuocad.prefs") ?? ""].join("\n");
    for (const secret of [HF, BRIDGE_TOKEN]) expect(kept).not.toContain(secret);
    expect(kept).not.toContain("svg.vectorize");
    expect(JSON.stringify(recorder.recorded())).not.toContain("Unlimited-SVG drew"); // a status, not a refusal
  });

  // Value: protects=Cancel aborts the provider's call and closes the window with nothing opened; a failure shows its
  // redacted message with a way to Preferences and to try again; fails_when=Cancel leaves the call running, an
  // error shows the token, or a failure reaches the session track; why_new=new; seam=cancelVectorize, fail().
  it("cancels, and shows a failure without the token", async () => {
    setComputeSettings({ provider: "hfSpace", hfToken: HF });
    const v = await aCanvas();
    setImagePreparer(async () => ({ png: new Uint8Array(8), width: W, height: H }));
    const p = standIn();
    setVectorizeHost(() => p.host);
    const el = render(VectorizeDialog);
    await act(async () => void vectorizeCanvas(v.id));
    await until(() => p.calls.length === 1, "the call");
    act(() => button(el, "Cancel").click());
    await until(() => !useVectorize.getState().open, "closed");
    expect(p.calls[0]!.opts.signal!.aborted).toBe(true);
    expect(dialog()).toBeNull();

    recorder.start();
    const bad = standIn(new ComputeError("auth", `The HF Space refused the token ${HF} (HTTP 401).`));
    setVectorizeHost(() => bad.host);
    await act(async () => void vectorizeCanvas(v.id));
    await until(() => bad.calls.length === 1, "the call");
    bad.release();
    await until(() => useVectorize.getState().stage === "failed", "the failure");
    const shown = el.querySelector('[role="dialog"]')!.textContent!;
    expect(shown).toContain("refused the token [redacted]");
    expect(shown).not.toContain(HF);
    expect(button(el, "Compute Preferences")).toBeDefined();
    expect(button(el, "Try Again")).toBeDefined();
    expect(JSON.stringify(recorder.recorded())).not.toContain(HF);
    expect(dialog()).toBeNull();
  });
});
