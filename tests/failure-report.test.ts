// @vitest-environment happy-dom
// What the kernel says of something it did not build, as data: in the error, in the state, through inspect.failure_report
// and the agents' tools, and in the app's window. The report file fails the same way again.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { FailureReport } from "../src/ops/commands/inspect.failure_report.js";
import { reproduce } from "../src/kernel/client/reproduction.js";
import type { Reproduction } from "../src/kernel/generated/api.js";
import { initKernel } from "../src/kernel/load-module.js";
import { restartsOf } from "../src/kernel/restarts.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers } from "../src/lib/mcp-server.js";
import { DesignOps } from "../src/ops/cadops.js";
import { heldBodies } from "../src/ops/held.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { FailureReportWindow } from "../src/ui/dialogs/FailureReportWindow.js";
import { openFailureReport, useFailureReport } from "../src/ui/failureReport.js";
import * as files from "../src/ui/file.js";
import { useStore } from "../src/ui/store.js";
import { kernel, meta, must, solver } from "./support.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-failure-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A box with one edge rounded, and one rounded more than it can be. */
function design() {
  const ops = new DesignOps(kernel, solver);
  const box = must(ops.execute("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "B" }, meta(ops, "a box"))).feature;
  const round = (role: string, radius: number) => must(ops.execute("solid.fillet", { edges: [{ step: box, role }], radius }, meta(ops, "a round")));
  round("+x|+y", 2);
  return { ops, box, round };
}
const report = (ops: DesignOps, params = {}) => must(ops.read("inspect.failure_report", params)) as FailureReport;

describe("a step the kernel does not build", () => {
  it("says why as data in its error and the state, and its report fails the same way again", async () => {
    const { ops, round } = design();
    const r = round("+x|-y", 30), error = r.evaluation.error!;
    const record = { operation: "fillet", kind: "notBuilt", alerts: ["ChFiDS_StartsolFailure"], tried: [expect.stringContaining("30 mm")] };
    expect(error.context["kernel"]).toMatchObject(record);
    expect(ops.getState().steps.at(-1)).toMatchObject({ status: "failed", kernel: "notBuilt" });
    expect(JSON.stringify(ops.getState()), "no body leaves the design").not.toContain("serial");

    const found = report(ops);
    expect(found).toMatchObject({ failures: [{ step: r.feature, command: "solid.fillet", kernel: record }], step: r.feature, again: true });
    const file = JSON.parse(found.file!) as Reproduction, again = reproduce((await initKernel()).instance, file);
    expect(file.request.json).toMatchObject({ op: "fillet", radius: 30 });
    expect(again.ok ? null : { ...again.failure, debug: null }).toEqual({ ...file.failure, debug: null });
  });

  it("keeps the bodies its request names, and lets them go with the step", () => {
    const { ops, round } = design(), before = heldBodies([ops], [kernel]).size;
    round("+x|-y", 30);
    must(ops.execute("solid.box", { corner: [20, 0, 0], length: 1, width: 1, height: 1, name: "C" }, meta(ops, "something else")));
    expect(heldBodies([ops], [kernel]).size).toBeGreaterThanOrEqual(before);
    expect(report(ops).again).toBe(true);
  });
});

describe("a change the kernel refuses", () => {
  it("is kept until the next one, though nothing of it is in the log", () => {
    const { ops } = design(), { revision } = ops;
    const shell = (thickness: number) => ops.execute("solid.shell", { body: "B", thickness }, meta(ops, "hollow"));
    const r = shell(6);
    expect(!r.ok && r.error.context["kernel"]).toMatchObject({ operation: "shell", kind: "notBuilt" });
    expect(ops.revision).toBe(revision);
    expect(report(ops)).toMatchObject({ failures: [{ step: null, command: "solid.shell", what: expect.stringContaining("walls of 6 mm") }], step: null, again: true });
    must(shell(1));
    expect(JSON.parse(report(ops).file!).request.json).toMatchObject({ options: { thickness: 6 } });
    // A refusal the kernel has no part in says nothing of it, and does not take its place.
    expect(ops.execute("solid.shell", { body: "None", thickness: 1 }, meta(ops, "no such body")).ok).toBe(false);
    expect(report(ops).failures[0]!.what).toContain("walls of 6 mm");
  });

  it("is kept of a preview too", () => {
    const { ops, box } = design();
    ops.preview((m) => ops.execute("solid.fillet", { edges: [{ step: box, role: "+x|-y" }], radius: 30 }, m));
    expect(report(ops)).toMatchObject({ failures: [{ step: null, command: "solid.fillet", kernel: { kind: "notBuilt" } }], again: true });
  });

  it("leaves the design and the call in the report where the kernel crashed on it", async () => {
    const own = await initKernel(), ops = new DesignOps(own, solver);
    must(ops.execute("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "B" }, meta(ops, "a box")));
    const run = own.run.bind(own);
    own.run = ((request, budget) => {
      if (request.op === "primitive" && request.solid.kind === "sphere") own.request({ op: "fail", how: "trap" });
      return run(request, budget);
    }) as typeof own.run;
    const r = ops.execute("solid.sphere", { radius: 3, center: [0, 0, 0], name: "S" }, meta(ops, "a ball"));
    expect(!r.ok && r.error.code).toBe("KernelFailed");
    // The crash ended the instance, which the tests' own kernel runs on too.
    await Promise.all([own.restart(), restartsOf(kernel)!.restart()]);
    ops.rebuild();
    const found = report(ops), file = JSON.parse(found.file!);
    expect(found).toMatchObject({ failures: [{ step: null, command: "solid.sphere", kernel: { kind: "crashed" } }], again: false });
    expect(file).toMatchObject({ format: "nuocad-failure-report", version: 1, kernel: own.build, step: null, call: { command: "solid.sphere", params: { radius: 3 } }, assets: {} });
    expect(file.log).toContain("solid.box");
    expect(file.log).not.toContain("solid.sphere");
    expect(file.crash).toBeTruthy();
  });

  /** A design on a kernel of its own that ends on the requests `on` picks, and is built anew after that. */
  async function crashing(on: (request: Parameters<typeof kernel.run>[0]) => boolean) {
    const own = await initKernel(), ops = new DesignOps(own, solver), run = own.run.bind(own);
    own.run = ((request, budget) => {
      if (on(request)) own.request({ op: "fail", how: "trap" });
      return run(request, budget);
    }) as typeof own.run;
    return { ops, again: async () => (await Promise.all([own.restart(), restartsOf(kernel)!.restart()]), ops.rebuild()) };
  }

  it("reports the crash of a later step, not what the changed step came to before it", async () => {
    let armed = false;
    const { ops, again } = await crashing((r) => armed && r.op === "boolean");
    const box = must(ops.execute("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "B" }, meta(ops, "a box"))).feature;
    const round = must(ops.execute("solid.fillet", { edges: [{ step: box, role: "+x|+y" }], radius: 2 }, meta(ops, "a round"))).feature;
    must(ops.execute("solid.sphere", { radius: 2, center: [0, 0, 10], name: "S" }, meta(ops, "a ball")));
    must(ops.execute("solid.combine", { operation: "cut", target: "B", tools: ["S"] }, meta(ops, "a hollow")));
    armed = true;
    // A round that can't be made, so the cut is built anew on the box without it.
    const r = ops.amend(round, { radius: 30 }, meta(ops, "a round too large"));
    armed = false;
    expect(!r.ok && r.error.what).toContain("crashed");
    await again();
    const found = report(ops), file = JSON.parse(found.file!);
    expect(found.failures[0]).toMatchObject({ step: null, kernel: { kind: "crashed" } });
    expect(file).toMatchObject({ format: "nuocad-failure-report" });
    expect(file.crash).toBeTruthy();
  });

  it("holds the design and the files as they were when the kernel crashed, whatever happens after", async () => {
    const { ops, again } = await crashing((r) => r.op === "readStep");
    must(ops.execute("solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "B" }, meta(ops, "a box")));
    const bytes = fs.readFileSync("tests/fixtures/step/cylinder_twice.step"), { asset } = must(ops.addAsset(new Uint8Array(bytes)));
    expect(ops.execute("file.insert_step", { path: asset }, meta(ops, "a part")).ok).toBe(false);
    await again();
    expect(ops.dropAsset(asset)).toBe(true);
    must(ops.execute("solid.box", { corner: [20, 0, 0], length: 1, width: 1, height: 1, name: "Later" }, meta(ops, "another box")));
    const file = JSON.parse(report(ops).file!);
    expect(file.call).toMatchObject({ command: "file.insert_step", params: { path: asset } });
    expect(Buffer.from(file.assets[asset], "base64").equals(bytes)).toBe(true);
    expect(file.log).toContain("solid.box");
    expect(file.log).not.toContain("Later");
  });

  it("is kept where the kernel cannot read a STEP file", () => {
    const { ops } = design(), { asset } = must(ops.addAsset(new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n")));
    const r = ops.execute("file.insert_step", { path: asset }, meta(ops, "a part"));
    expect(!r.ok && r.error).toMatchObject({ code: "BadParams", context: { kernel: { operation: "readStep" } } });
    expect(report(ops).failures).toMatchObject([{ step: null, command: "file.insert_step", kernel: { operation: "readStep" } }]);
  });
});

describe("the report", () => {
  it("is null where the kernel has built everything, and refuses a step that it built", () => {
    const { ops, box } = design();
    expect(report(ops)).toEqual({ failures: [], step: null, again: false, file: null });
    const r = ops.read("inspect.failure_report", { step: box });
    expect(!r.ok && r.error).toMatchObject({ code: "BadParams" });
  });

  it("is there for agents, who can have it written to a file", async () => {
    const ctx = toolContext(new CadRuntime(kernel, solver)), tools = nuocadTools({ files: nodeFileHandlers({ root: dir }) });
    const call = async (tool: string, args: Record<string, unknown>) => (await callTool(tools, tool, args, ctx)).structured as Record<string, unknown>;
    const id = "inspect.failure_report";
    expect(await call("file", { id, params: { path: "none.json" } })).toMatchObject({ error: { what: expect.stringContaining("nothing to report") } });
    await call("execute", { id: "solid.box", params: { length: 10, width: 10, height: 10, name: "B" }, intent: "a box", expected_revision: 0 });
    const refused = await call("execute", { id: "solid.shell", params: { body: "B", thickness: 6 }, intent: "hollow", expected_revision: 1 });
    expect(refused).toMatchObject({ error: { context: { kernel: { operation: "shell", kind: "notBuilt" } } } });
    expect(await call("file", { id, params: { path: "shell.json" } })).toMatchObject({ path: "shell.json", again: true });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "shell.json"), "utf8"))).toMatchObject({ format: "nuocad-kernel-reproduction", request: { json: { op: "shell" } } });
  });

  it("is shown in the app's window, which saves the file", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const { ops, round } = design(), { read, say } = useStore.getState(), said: string[] = [];
    const save = vi.spyOn(files, "saveExport").mockResolvedValue({ name: "kernel-failure-report.json", design: 0 });
    const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
    useStore.setState({ read: async (id, params) => ({ ...ops.read(id, params), revision: 0 }) as never, say: (text) => void said.push(text) });
    try {
      await openFailureReport();
      expect(said).toEqual([expect.stringContaining("nothing to report")]);
      const step = round("+x|-y", 30).feature;
      await act(async () => root.render(createElement(FailureReportWindow)));
      await act(() => openFailureReport(step));
      expect(host.textContent).toContain("Tried, without a sound result");
      expect(host.textContent).toContain("ChFiDS_StartsolFailure");
      await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes("Save Report"))!.click());
      expect(new TextDecoder().decode(save.mock.calls[0]![1])).toBe(useFailureReport.getState().shown!.file);
      expect(said.at(-1)).toContain("sent it nowhere");
    } finally {
      useStore.setState({ read, say });
      useFailureReport.setState({ shown: null });
      await act(async () => root.unmount());
      save.mockRestore();
    }
  });
});
