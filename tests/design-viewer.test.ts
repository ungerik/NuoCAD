// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodePng } from "../src/image/png.js";
import { DesignViewer, DEFAULT_CAMERA, VISUAL_STYLES, type DesignViewerHandle, type DesignViewerProps } from "../src/lib/viewer.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { camera } from "../src/ui/viewport/camera.js";
import { useViewSettings } from "../src/ui/viewport/viewSettings.js";
import { box, kernel, meta, must, solver } from "./support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function design() {
  const runtime = new CadRuntime(kernel, solver);
  box(runtime.ops);
  const reply = runtime.handle({ kind: "snapshot" });
  if (reply.kind !== "snapshot") throw new Error(reply.kind);
  return reply.snapshot;
}

function mount(props: DesignViewerProps) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  const ref = createRef<DesignViewerHandle>();
  const render = (next: DesignViewerProps) => act(() => root.render(createElement(DesignViewer, { ref, width: 144, height: 90, ...next })));
  render(props);
  const click = (title: string) => act(() => host.querySelector<HTMLButtonElement>(`[title="${title}"]`)!.click());
  return { host, ref, click, render };
}

describe("nuocad/viewer", () => {
  it("fits each snapshot and keeps navigation, display changes and wheel history local", () => {
    const snapshot = design();
    const before = structuredClone(snapshot);
    const editorCamera = camera.get();
    const editorSettings = useViewSettings.getState();
    const first = mount({ snapshot });
    const second = mount({ snapshot, initialCamera: DEFAULT_CAMERA });
    expect(first.ref.current!.getCamera().target).toEqual([20, 15, 10]);
    expect(second.ref.current!.getCamera()).toEqual(DEFAULT_CAMERA);
    first.click("Perspective / orthographic");
    first.click("Display settings");
    act(() => first.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(first.ref.current!.getSettings()).toMatchObject({ perspective: true, showGrid: false });
    expect(first.ref.current!.getCamera().perspective).toBe(true);
    expect(second.ref.current!.getSettings()).toMatchObject({ perspective: false, showGrid: true });

    const wheel = (host: HTMLElement, deltaY: number) => {
      const event = new WheelEvent("wheel", { deltaY, cancelable: true, bubbles: true });
      act(() => { host.querySelector("canvas")!.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
    };
    wheel(first.host, 2);
    expect(first.ref.current!.getCamera().target).not.toEqual([20, 15, 10]);
    wheel(second.host, 100);
    expect(second.ref.current!.getCamera().distance).toBeGreaterThan(DEFAULT_CAMERA.distance);
    expect(second.ref.current!.getCamera().target).toEqual(DEFAULT_CAMERA.target);
    expect(camera.get()).toBe(editorCamera);
    expect(useViewSettings.getState()).toBe(editorSettings);
    expect(snapshot).toEqual(before);
  });

  it("keeps the editor's undo and file shortcuts out of a focused viewer", async () => {
    const { installKeys } = await import("../src/ui/keys.js");
    const { host, ref } = mount({ snapshot: design() });
    const uninstall = installKeys();
    try {
      const viewport = host.querySelector<HTMLElement>('[role="group"]')!;
      viewport.focus();
      for (const key of ["z", "s"]) {
        const event = new KeyboardEvent("keydown", { key, ctrlKey: true, cancelable: true, bubbles: true });
        viewport.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      const start = ref.current!.getCamera();
      act(() => { viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", ctrlKey: true, bubbles: true })); });
      expect(ref.current!.getCamera().target).not.toEqual(start.target);
      act(() => {
        for (const [type, x] of [["pointerdown", 10], ["pointermove", 40], ["pointerup", 40]] as const) {
          viewport.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: 10, bubbles: true }));
        }
      });
      expect(ref.current!.getCamera().yaw).not.toBe(start.yaw);
    } finally {
      uninstall();
    }
  });

  it("looks at the active sketch and switches to orthographic on a standard view", () => {
    const runtime = new CadRuntime(kernel, solver);
    must(runtime.ops.sketch.create({ plane: "XY" }, meta(runtime.ops, "look at the XY plane")));
    const response = runtime.handle({ kind: "snapshot" });
    if (response.kind !== "snapshot") throw new Error(response.kind);
    const { ref, click } = mount({ snapshot: response.snapshot, initialSettings: { autoOrthoFaces: true } });
    expect(ref.current!.getCamera().perspective).toBe(true);
    const next = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    click("Look At the open sketch");
    act(() => next.mock.calls[0]![0](performance.now() + 2000));
    expect(ref.current!.getCamera().pitch).toBeCloseTo(Math.PI / 2, 3);
    expect(ref.current!.getCamera().perspective).toBe(false);
  });

  it("draws the model into the canvas and captures all four styles without controls", async () => {
    const putImageData = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData,
    } as unknown as CanvasRenderingContext2D);
    const snapshot = design();
    const { host, ref, click, render } = mount({ snapshot, initialSettings: { showGrid: false } });
    click("Display settings");
    const style = host.querySelector("select")!;
    expect([...style.options].map((o) => o.textContent)).toEqual(VISUAL_STYLES.map((s) => s.label));
    const frames = new Set<string>();
    for (const i of VISUAL_STYLES.keys()) {
      act(() => {
        style.value = String(i);
        style.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const png = await ref.current!.capturePng();
      const { rgba, width, height } = decodePng(png!);
      expect([width, height]).toEqual([144, 90]);
      expect(Buffer.compare(rgba, new Uint8Array(putImageData.mock.lastCall![0].data.buffer))).toBe(0);
      frames.add(Buffer.from(png!).toString("base64"));
    }
    expect(frames.size).toBe(4);
    render({ snapshot, hiddenBodies: new Set(["Box"]) });
    const hidden = decodePng((await ref.current!.capturePng(90, 60))!);
    expect(hidden.width).toBe(90);
    expect(new Set(new Uint32Array(hidden.rgba.buffer)).size).toBe(1);
    expect(host.querySelector(".timeline, .toolbar, .sketch-palette")).toBeNull();
  });
});
