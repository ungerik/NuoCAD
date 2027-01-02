// CadRuntime: the document, kernel and solver behind the UI (docs/design.md "shared UI runtime"). It answers protocol
// requests with values and never throws; a Web Worker (src/runtime/worker.ts) carries it in the browser, and tests
// call it in-process. It knows no UI, and the UI knows no OCCT.

import type { Kernel } from "../kernel/kernel.js";
import type { Body, DisplayTessellation, FaceSurface, Topology, Vec3 } from "../kernel/types.js";
import { isMeshBody } from "../kernel/meshbody.js";
import { keepsBodies, type BodyLedger, type KeepsBodies } from "../kernel/keeps.js";
import { KernelStopped, limitsOf, unlessStopped } from "../kernel/limits.js";
import { crashesOf, crashOf, restartsOf } from "../kernel/restarts.js";
import { heldBodies } from "../ops/held.js";
import { ASSET_COMMANDS, bodySteps, loadableCommands, loadedParamsError, DesignOps, replaySteps, type DisplayBody, type DisplayPlacements, type Meta, type AxisView, type PlaneView, type PointView, type SketchView, type OpResult, type OpsOptions, type State } from "../ops/cadops.js";
import { badParams, designNotBuilt, disabled, internal, kernelCrashed, stoppedAtLimit, type ErrorBase, type Result } from "../ops/errors.js";
import { parseLog, serializeLog } from "../log/file.js";
import { type EntityRef, type Entry, REVERT_COMMAND, revertedFrom, ROOT_COMPONENT } from "../log/document.js";
import { historyOf, isHistory, LogPlayer, type History } from "../ops/player.js";
import type { SketchSolver } from "../sketch/solver.js";
import { onRegistered, registeredImporters } from "../ops/commands/index.js";
import { AssetStore, DESIGN_ASSET, MESH_ASSET, STEP_ASSET } from "../ops/assets.js";
import { checkCommand, describeCommand, listCommandSummaries, registryCount } from "./commands.js";
import type { BodyView, Mutation, OpCall, PickRef, PreviewSnapshot, Pushed, ReplayEntry, Request, Response, Snapshot } from "./protocol.js";
import { errorText } from "../util/error.js";
import { besides, namesBefore, toldBy, withTwice, type Built, type BuiltBody, type Told } from "../view/names.js";
import { MESH_TOLERANCE, namedFace, type StepResult } from "../ops/replay.js";
import { EDGE_BLENDS } from "../ops/edgeRefs.js";
import { SOLID_PATTERNS } from "../ops/bodyPattern.js";
import { PRIMITIVES } from "../ops/primitives.js";
import { WALL_COMMANDS } from "../ops/rib.js";
import { makerStep, POSITIONAL_ROLE } from "../ops/roles.js";
import { DESIGN_BODY } from "../ops/linkedDesign.js";
import { importSource } from "../ops/sources.js";
import { BODY_STEPS } from "../ops/bodySteps.js";
import type { Look } from "../ops/appearance.js";
import type { Frame } from "../kernel/types.js";
import { convertFile } from "../formats/convert.js";
import { gltfImage } from "../mesh/read/gltfFile.js";
import { applyDir, applyPoint, IDENTITY_MAT, isIdentityMat, placeFrame, placeTessellation, type Mat34 } from "../geom/placement.js";

/** The commands whose step results name the faces and edges of the bodies they build (views: pick references). */
const NAMING_COMMANDS: ReadonlySet<string> = new Set(["solid.extrude", "solid.combine", "solid.emboss", "solid.engrave", "solid.hole", "solid.move", "solid.mirror", ...SOLID_PATTERNS, "solid.pipe", "solid.sweep", "solid.coil", ...WALL_COMMANDS, ...PRIMITIVES, "solid.thread", "solid.shell", ...BODY_STEPS.keys(), "solid.split_body", "solid.split_piece", "file.import_body", "mesh.convert", "solid.revolve", "surface.revolve", "surface.sweep", "solid.loft", "surface.loft", "surface.extrude", "surface.thicken", "surface.stitch", "surface.unstitch", "surface.reverse_normal", "surface.offset", "surface.patch", "surface.trim", "surface.untrim", "surface.extend", "surface.ruled", "surface.blend", "surface.boundary", "surface.fillet", "surface.chamfer", "surface.fair", "surface.match"]);

/** When the runtime looks for bodies to free (CadRuntime.tidy): with this many more than twice what the last look left, or
 *  this much more memory taken. A look at a demo takes less than half a millisecond, and grows with the design. */
const SPARE_BODIES = 32;
const SPARE_BYTES = 64 * 2 ** 20;

/** How often in a row the kernel may crash where nothing can be blamed for it, before it is no longer started again. */
const BLAMELESS_CRASHES = 3;
/** Requests that only show the design, which can be built however many of its steps crash (CadRuntime.request). */
const SHOWS_DESIGN: ReadonlySet<unknown> = new Set(["snapshot", "state", "history", "log", "open", "new", "replay.show", "replay.end"] satisfies Request["kind"][]);
/** Requests that change the design. */
const CHANGES: ReadonlySet<unknown> = new Set(["mutate", "apply"] satisfies Request["kind"][]);
/** Requests that put another design in place of the open one. */
const REPLACES: ReadonlySet<unknown> = new Set(["open", "new"] satisfies Request["kind"][]);
/** Requests for something passing, asked again with every move of the mouse: no second try. */
const PASSING: ReadonlySet<unknown> = new Set(["preview", "drag", "replay.grow"] satisfies Request["kind"][]);

/** One client of a runtime: the meshes it holds (a snapshot sends only the others), and where the runtime tells it what
 *  another client changed. The UI and an agent's server beside it are two sessions of one runtime. */
export class RuntimeSession {
  /** Mesh ids the client holds: those of the last committed snapshot sent to it (the client drops the rest). */
  held = new Set<string>();
  /** This client's active component (session state, isolated from other connected clients). */
  activeComponent: string = ROOT_COMPONENT;
  /** The look this client's appearance.copy kept for its appearance.paste (upstream's clipboard is the app's). */
  lookClipboard: Look | null = null;
  /** The assets this client added (asset.add) and has not let go (asset.drop), with the document they went into:
   *  let go when the client disconnects, so a client gone mid-call leaves no add counted (AssetStore.release). */
  readonly adds: { readonly asset: string; readonly document: number }[] = [];
  constructor(readonly push?: (p: Pushed) => void) {}
}

/** Whether two sets of files hold the same names and bytes. */
function sameFiles(a: Readonly<Record<string, Uint8Array>>, b: Readonly<Record<string, Uint8Array>> = {}): boolean {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((n) => Object.hasOwn(b, n) && a[n]!.length === b[n]!.length && a[n]!.every((x, i) => x === b[n]![i]));
}

export class CadRuntime {
  private _ops: DesignOps;
  private readonly meshes = new WeakMap<Body, BodyMesh>();
  private readonly placedMeshes = new WeakMap<Body, Map<string, { id: string; mesh: DisplayTessellation }>>();
  /** Each Body's pick references, with the name, step and extrude they were matched for (refsOf). */
  private readonly refs = new WeakMap<Body, { key: string; faces: PickRef[]; edges: PickRef[]; vertices: (PickRef & { point: Vec3 })[] }>();
  /** The session of handle() called without one (tests, a host calling the runtime in process). */
  private readonly primary = new RuntimeSession();
  /** Sessions told what another changed (connect). */
  private readonly sessions = new Set<RuntimeSession>();
  /** Counts the documents opened (Open, New), so a replacement at the same revision is still a change. */
  private documents = 0;
  /** Per step that ever built a body of the open document, what it built (Snapshot.built): a view still knows what a
   *  reference of an undone step named (builtOf). */
  private readonly built = new Map<string, readonly BuiltBody[]>();
  /** Per body a step left, which of its names had another before the step (names.ts namesBefore), read once per `key`: the
   *  step and what it built the body from. */
  private readonly wasOf = new WeakMap<Body, { readonly key: string; readonly told: Told; readonly was?: NonNullable<BuiltBody["was"]> }>();
  private nextMesh = 0;
  private nextOp = 0;
  /** Prefixes the operationIds the UI's mutations get (from the options' randomness, so a recording is reproducible). */
  private readonly opPrefix: string;
  /** The replay running, if any: the session that began it (the only one shown its prefix), its histories, the player
   *  whose memo serves every prefix, the prefix shown, and which file it plays (null: the open document's own log). */
  private replay: { session: RuntimeSession; histories: Record<History, Entry[]>; player: LogPlayer; shown: DesignOps; at: { readonly history: History; readonly upTo: number }; file: number | null; readonly nth: number } | null = null;
  /** The design last converted (design.convert), its log and its assets: opening that log with those takes the design as it
   *  was built. */
  private converted: { readonly log: string; readonly assets: Readonly<Record<string, Uint8Array>>; readonly ops: DesignOps } | null = null;
  /** Counts the files watched in replays. */
  private watched = 0;
  /** Counts the replays, so that one can be told from another. */
  private replays = 0;
  /** The kernel's bodies made for this runtime, once it has loaded, and what the last look at them left (tidy). */
  private bodies: { readonly ledger: BodyLedger; left: number; memory: number; document: number } | null = null;
  /** The requests that wait for the kernel to start again, or were sent after one that does (request); null while none. */
  private queue: Promise<unknown> | null = null;
  /** The kernel starting again (recover), for everyone who needs it. */
  private recovering: Promise<boolean> | null = null;
  /** The design that crashes the kernel whenever it is built, with nothing to blame for it: it is not tried again. */
  private hopeless: string | null = null;
  /** The crash that the clients are told of once the design is built again. */
  private untold: string | null = null;

  constructor(
    private readonly kernel: Kernel,
    private readonly solver: SketchSolver,
    private readonly options: OpsOptions = {},
  ) {
    this._ops = new DesignOps(kernel, solver, options);
    this.opPrefix = (options.random ?? Math.random)().toString(36).slice(2, 8);
    // An extension registered in this process (after the runtime started) is told to every client, so a server's tool
    // descriptions refresh. Held weakly: the registry outlives runtimes a host drops, and must not keep them alive.
    const self = new WeakRef(this);
    const stop = onRegistered((registry) => {
      const rt = self.deref();
      if (!rt) return stop();
      for (const s of rt.sessions) {
        try {
          s.push?.({ kind: "commands.changed", registry });
        } catch {
          // a client gone
        }
      }
    });
  }

  /** The open document (Open and New Design replace it). */
  get ops(): DesignOps {
    return this._ops;
  }

  /** What snapshots, state, measures and reads answer `session` for: the prefix its own replay shows, else the open
   *  document. Another client (an agent's server beside the replaying UI) keeps seeing the open document, which the
   *  replay locks against changes but does not replace. */
  private viewFor(session: RuntimeSession): DesignOps {
    return this.replay?.session === session ? this.replay.shown : this._ops;
  }

  /** Whether a replay is running (the document is locked). */
  get replaying(): boolean {
    return this.replay !== null;
  }

  /** A further client: its own held meshes, and `push` told when another session changes or replaces the document. */
  connect(push?: (p: Pushed) => void): RuntimeSession {
    const session = new RuntimeSession(push);
    this.sessions.add(session);
    return session;
  }

  /** Stops telling a session what changed (its port closed, or it said goodbye); a replay it was running ends, and its
   *  adds of the open document's assets are let go (one a step names stays). */
  disconnect(session: RuntimeSession): void {
    this.sessions.delete(session);
    if (this.replay?.session === session) this.replay = null;
    for (const a of session.adds.splice(0)) if (a.document === this.documents) this._ops.dropAsset(a.asset);
  }

  /** The open document's revision and how many documents were opened: what a pushed revision carries. `section`: how many
   *  changes its Section Analysis has seen, which move no revision; absent before the first. */
  get changeKey(): { readonly revision: number; readonly document: number; readonly section?: number } {
    const section = this._ops.sectionOnShow.changes;
    return { revision: this._ops.revision, document: this.documents, ...(section ? { section } : {}) };
  }

  /** Changes with what a snapshot draws (also when the kernel started again: a step that crashes it may be left out), so that a view which asks every second need not have one built to learn that
   *  nothing changed. Null while a replay runs, whose steps are no revisions. Of every session's active component, as the
   *  document has that of the session it answered last, which need not be the view's. */
  get drawnKey(): string | null {
    return this.replay ? null : JSON.stringify([this.changeKey, restartsOf(this.kernel)?.restarted ?? 0, this._ops.chosenPath, [this.primary, ...this.sessions].map((s) => s.activeComponent)]);
  }

  /** The answer to a request that leaves the open design alone and waits for something (a decompressor that loads, a foreign
   *  file's reader): it takes no turn among the others, which are answered while it waits and wait while it works. Null for
   *  every other request, which handle() answers. */
  aside(req: Request, session: RuntimeSession = this.primary): Promise<Response> | null {
    if (req?.kind === "design.convert") return this.convertDesign(req, session);
    return req?.kind === "file.convert" ? convertFile(req, registeredImporters()).then((c) => ({ kind: "file.converted", ...c })) : null;
  }

  /**
   * Answers a request as handle() does, and gets over a crash of the kernel, which handle() cannot: a new instance of the
   * module takes a moment to start. The answer is there at once unless the kernel crashed, and then a promise; whatever is
   * asked meanwhile is answered after it, in order.
   *
   * After a crash the kernel starts again and the design is built anew from its log, which the crash did not touch. The
   * request is then run once more, since what ran before it can have been at fault. If the kernel crashes again, the
   * request is refused, and the design is as it was before it. A design whose steps crash the kernel still opens: each of
   * those steps fails, as one does that the kernel refuses (restarts.ts Crashes).
   */
  request(req: Request, session: RuntimeSession = this.primary): Response | Promise<Response> {
    const given = this.withOperation(req), before = this.changeKey;
    if (this.queue || !this.sound) return this.inTurn(session, async () => ((await this.recoverFor(given, session)), this.answered(given, session)));
    const res = this.handle(given, session);
    return this.crash === null ? res : this.inTurn(session, () => this.afterCrash(given, session, before, res));
  }

  private inTurn(session: RuntimeSession, answer: () => Response | Promise<Response>): Promise<Response> {
    const turn = (this.queue ?? Promise.resolve())
      .then(answer)
      .catch((e: unknown): Response => {
        this.forgetHeld(session);
        return { kind: "failed", error: internal(errorText(e)) };
      })
      // Its client left while it waited: what the request started for it (a replay, an added asset) ends as it did then.
      .finally(() => {
        if (session !== this.primary && !this.sessions.has(session)) this.disconnect(session);
      });
    this.queue = turn;
    void turn.then(() => {
      if (this.queue === turn) this.queue = null;
    });
    return turn;
  }

  private answered(req: Request, session: RuntimeSession): Response | Promise<Response> {
    // What could not be put right before the request is no fault of the request's.
    const broken = this.crash !== null, before = this.changeKey, res = this.handle(req, session);
    return broken || this.crash === null ? res : this.afterCrash(req, session, before, res);
  }

  /** `req` with the operationId its change would get, so that asking for it again never makes it twice. */
  private withOperation(req: Request): Request {
    if ((req?.kind !== "mutate" && req?.kind !== "apply") || !req.mutation || req.mutation.operationId) return req;
    return { ...req, mutation: { ...req.mutation, operationId: this.operationId() } };
  }

  /** How the kernel crashed; null while it runs, or when it is one that cannot start again. */
  private get crash(): string | null {
    return crashOf(this.kernel);
  }

  /** Whether the bodies of what is open are another kernel start's. */
  private get outdated(): boolean {
    return this._ops.outdated || this.replay?.shown.outdated === true;
  }

  private get sound(): boolean {
    return this.crash === null && !this.outdated;
  }

  /** The answer to `req`, after the kernel crashed on it and `res` came of that. `before`: the design it found. */
  private async afterCrash(req: Request, session: RuntimeSession, before: CadRuntime["changeKey"], res: Response): Promise<Response> {
    const nothingToBlame = this.blameless();
    for (let tried = 1; ; tried++) {
      const crash = this.crash!;
      if (!(await this.recover())) return res;
      // A change lands only when nothing crashed as it was made (DesignOps.mutate), and a file is opened with whatever it
      // builds: the crash came as the design was drawn. So did that of a change which was refused for another reason.
      const now = this.changeKey, landed = now.document !== before.document || now.revision !== before.revision;
      const refused = res.kind === "mutated" && !res.ok && res.error.code !== "KernelFailed";
      if ((landed || refused) && res.kind !== "failed") return sayingCrashed(await this.redrawn(res, session));
      if (!landed && (PASSING.has(req.kind) || (tried > 1 && !SHOWS_DESIGN.has(req.kind)))) return this.crashRefusal(req, kernelCrashed(nameOfRequest(req), crash), session);
      // Of a file that is open already, what it was to replace is no longer there to compare.
      if (landed && req.kind === "open") req = { kind: "open", log: req.log, ...(req.assets ? { assets: req.assets } : {}) };
      res = this.handle(req, session);
      if (this.crash === null) return sayingCrashed(res);
      nothingToBlame();
    }
  }

  /** `req` refused as its caller expects a refusal. */
  private async crashRefusal(req: Request, error: ErrorBase, session: RuntimeSession): Promise<Response> {
    switch (req.kind) {
      case "mutate": return { kind: "mutated", ok: false, error, snapshot: await this.drawn(session) };
      case "apply": return { kind: "applied", ok: false, error, revision: this._ops.revision };
      case "preview": return { kind: "preview", ok: false, error };
      case "drag": return { kind: "dragged", ok: false, error };
      case "replay.grow": return { kind: "replay.grown", ok: false, error };
      case "read": return { kind: "read", ok: false, error };
      case "measure": return { kind: "measured", ok: false, error };
      case "sketch.inspect": return { kind: "sketch.inspected", ok: false, error };
      default: return { kind: "failed", error };
    }
  }

  private async redrawn(res: Response, session: RuntimeSession): Promise<Response> {
    return "snapshot" in res ? { ...res, snapshot: await this.drawn(session) } : res;
  }

  /** The design as `session` is shown it, with every mesh: what the client holds of an answer it never got is not known. A
   *  body that crashes the kernel is drawn as nothing in the end (meshOf). */
  private async drawn(session: RuntimeSession): Promise<Snapshot> {
    const nothingToBlame = this.blameless();
    for (;;) {
      this.forgetHeld(session);
      const snapshot = this.forDesign(() => this.snapshot(session));
      if (this.crash === null) return snapshot;
      nothingToBlame();
      if (!(await this.recover())) return snapshot;
    }
  }

  /** Counts the crashes in a row for which nothing can be left out the next time (Crashes): the one that makes too many
   *  marks the design as hopeless, so whoever tries again and again comes to an end. Call it after each crash. */
  private blameless(): () => void {
    const crashes = crashesOf(this.kernel);
    let { blamed } = crashes, inARow = 0;
    return () => {
      inARow = crashes.blamed === blamed ? inARow + 1 : 0;
      ({ blamed } = crashes);
      if (inARow === BLAMELESS_CRASHES) this.hopeless = this.shownKey;
    };
  }

  /** Runs `f`; the bodies it makes are this runtime's. */
  private forDesign<T>(f: () => T): T {
    const keeper = keepsBodies(this.kernel);
    return keeper ? keeper.madeFor(this.ledgerOf(keeper), f) : f();
  }

  /** recover() before `req`. A design that was given up is tried anew for each change, or it could only be opened again;
   *  and one that takes its place needs only the kernel. */
  private async recoverFor(req: Request, session: RuntimeSession): Promise<void> {
    if (CHANGES.has(req?.kind)) this.hopeless = null;
    // Its steps may be what crashes the kernel.
    if (req?.kind === "replay.end" && this.replay?.session === session) this.replay = null;
    if ((await this.recover()) || !REPLACES.has(req?.kind) || this.replay) return;
    await restartsOf(this.kernel)?.restart().catch(() => undefined); // it then refuses, and the answer says so
  }

  /** Tells the clients once of a crash, when what is open is built on the kernel that started after it. */
  private tellRestarted(): void {
    const crash = this.untold;
    if (!this.sound) return;
    this.untold = null;
    if (crash !== null) for (const s of this.sessions) this.tell(s, { kind: "kernel.restarted", crash });
  }

  /** Starts the kernel again if it crashed, and builds what is open anew; false when that cannot be done. Then the kernel
   *  goes on refusing, and the design can still be read and saved. */
  private recover(): Promise<boolean> {
    return (this.recovering ??= this.startAgain().finally(() => (this.recovering = null)));
  }

  private async startAgain(): Promise<boolean> {
    const kernel = restartsOf(this.kernel), nothingToBlame = this.blameless();
    while (!this.sound) {
      this.untold ??= this.crash;
      if (this.isHopeless) return false;
      try {
        await kernel?.restart();
      } catch {
        return false;
      }
      try {
        this.rebuild();
      } catch {
        // Still the bodies of before (DesignOps.outdated): tried again, up to the limit.
      }
      // Each step that crashes it is laid to that step, and left out when it did so twice.
      if (!this.sound) nothingToBlame();
    }
    this.tellRestarted();
    return true;
  }

  private get isHopeless(): boolean {
    return this.hopeless === this.shownKey;
  }

  /** The open design and, while one runs, how far its replay is: either can be what crashes the kernel. */
  private get shownKey(): string {
    return JSON.stringify([this.changeKey, this.replay && [this.replay.nth, this.replay.at]]);
  }

  /** Builds what is open anew where the kernel has started again since. The clients keep their meshes: a body that is
   *  built again gets a new number, so it is sent again. */
  private rebuild(): void {
    if (!this.outdated) return;
    this.untold ??= "in another design";
    this.bodies = null;
    this.converted = null;
    this.forDesign(() => {
      if (this._ops.outdated) this._ops.rebuild();
      const { replay } = this;
      if (!replay?.shown.outdated) return;
      replay.player.rebuild();
      replay.shown = replay.player.at(replay.histories[replay.at.history], replay.at.upTo);
    });
  }

  /** Answers a request of `session` (the primary one when absent); a defect anywhere (the ops, a snapshot, a malformed
   *  request) comes back as `failed`. When the request changed or replaced the document, every other connected session
   *  is pushed the new revision. After a crash of the kernel it answers `failed` or a refusal for whatever needs a solid;
   *  request() gets over one. */
  handle(req: Request, session: RuntimeSession = this.primary): Response {
    const before = this.changeKey;
    // The session's clipboard on the documents that answer it, and what a copy left there kept as its own.
    const given = session.lookClipboard;
    try {
      // Started again by another runtime on the same kernel, or given up before: each change tries that anew.
      if (this.crash === null && this.outdated && (CHANGES.has(req?.kind) || !this.isHopeless)) {
        this.rebuild();
        if (this.sound) this.hopeless = null;
      }
    } catch (e) {
      // A change is still answered: one that landed before is told so, and any other is refused (DesignOps.mutate). So
      // is what opens another design, and a replay ends.
      if (!CHANGES.has(req?.kind) && !REPLACES.has(req?.kind) && req?.kind !== "replay.end") return this.defect(req, session, e);
    }
    const views = [this._ops, this.viewFor(session)];
    for (const o of views) o.lookClipboard = given;
    let res: Response;
    try {
      res = this.forDesign(() => this.answer(req, session));
    } catch (e) {
      res = this.defect(req, session, e);
    }
    const copied = views.find((o) => o.lookClipboard !== given);
    if (copied) session.lookClipboard = copied.lookClipboard;
    // After the answer: whoever is told may ask for something at once.
    this.tellRestarted();
    const after = this.changeKey;
    if (after.revision !== before.revision || after.document !== before.document || after.section !== before.section) this.pushExcept(session, { kind: "revision", ...after });
    this.tidy();
    return res;
  }

  /** The answer to `req`, which threw `e`: a defect, or a design whose bodies are gone and could not be built anew. */
  private defect(req: Request, session: RuntimeSession, e: unknown): Response {
    this.forgetHeld(session); // what the client holds is unknown now
    return { kind: "failed", error: this._ops.outdated ? designNotBuilt(nameOfRequest(req), errorText(e)) : internal(errorText(e)) };
  }

  private ledgerOf(keeper: KeepsBodies): BodyLedger {
    return (this.bodies ??= { ledger: keeper.ledger(), left: 0, memory: this.kernel.memoryBytes(), document: this.documents }).ledger;
  }

  /** Frees the bodies that nothing of this runtime reaches any more: at once after another document took the open one's
   *  place, else when many came or the kernel's memory grew. A body lies in the module's memory, where the garbage collector
   *  does not see how much it stands for, so waiting for its finalizer can be far too long. `now`: whatever came. What a
   *  request answered holds no body, so between two requests everything held is reached from here. */
  tidy(now = false): void {
    const keeper = keepsBodies(this.kernel), had = this.bodies;
    if (!keeper || !had) return;
    const { live } = had.ledger, memory = this.kernel.memoryBytes();
    if (!now && had.document === this.documents && live.size <= 2 * had.left + SPARE_BODIES && memory - had.memory < SPARE_BYTES) return;
    keeper.letGo(had.ledger, heldBodies([this._ops, this.replay, this.converted], [this.kernel, this.solver]));
    Object.assign(had, { left: live.size, memory, document: this.documents });
  }

  /** Puts another document in place of the open one, for `session`. */
  private replaceWith(ops: DesignOps, session: RuntimeSession): void {
    this._ops = ops;
    this.documents++;
    this.built.clear();
    this.primary.activeComponent = ROOT_COMPONENT;
    for (const s of this.sessions) s.activeComponent = ROOT_COMPONENT;
    session.held.clear();
  }

  /** Answers a `design.convert` request: the design in a solidcraft file as a NuoCAD log, with what was left out or came out
   *  different. The open document is neither read nor changed. The converter is loaded only here, for few files need it. */
  private async convertDesign(req: Extract<Request, { kind: "design.convert" }>, session: RuntimeSession): Promise<Response> {
    const over = { document: this.documents, revision: this._ops.revision };
    try {
      const [{ readSolidcraftFile }, { convertSolidcraft }] = await Promise.all([import("../solidcraftImport/file.js"), import("../solidcraftImport/convert.js")]);
      const read = readSolidcraftFile(req.bytes);
      if (!read.ok) return { kind: "design.converted", ok: false, error: fileRefused("E_SOLIDCRAFT", read.what) };
      const ops = new DesignOps(this.kernel, this.solver, this.options);
      const report = await convertSolidcraft(read.file, ops, this.kernel, (done, features) => session.push?.({ kind: "design.converting", done, features }));
      const log = serializeLog(ops.entries(), new Date((this.options.now ?? Date.now)()).toISOString());
      const assets = Object.fromEntries(ops.assets.pick(ops.assetNames()));
      this.converted = { log, assets, ops };
      // Made between other requests, so for none: they go with this design from here on.
      const keeper = keepsBodies(this.kernel);
      keeper?.takeOver(this.ledgerOf(keeper), heldBodies([ops], [this.kernel, this.solver]));
      return { kind: "design.converted", ok: true, log, assets, report, over };
    } catch (e) {
      return { kind: "failed", error: internal(errorText(e)) };
    }
  }

  private pushExcept(from: RuntimeSession, p: Pushed): void {
    for (const s of this.sessions) if (s !== from) this.tell(s, p);
  }

  private tell(s: RuntimeSession, p: Pushed): void {
    try {
      s.push?.(p);
    } catch {
      // A client gone (a closed port) must not fail the request that changed the document.
    }
  }

  private answer(req: Request, session: RuntimeSession): Response {
    // Sync this session's active component onto the open document before handling any request,
    // so concurrent clients (UI + agent) keep independent active components.
    this._ops.setActiveComponent(session.activeComponent);
    session.activeComponent = this._ops.activeComponent;
    // A replay is view-only: nothing that changes the construction runs until it ends (the UI refuses first).
    if (this.replay && (req.kind === "mutate" || req.kind === "apply" || req.kind === "preview" || req.kind === "drag" || req.kind === "open" || req.kind === "new" || req.kind === "replay.begin")) {
      const error = this.replay.session === session ? disabled(req.kind, "a replay is running", "replay.end") : replayLocked(req.kind);
      if (req.kind === "mutate") return { kind: "mutated", ok: false, error, snapshot: this.snapshot(session) };
      if (req.kind === "apply") return { kind: "applied", ok: false, error, revision: this._ops.revision };
      if (req.kind === "preview") return { kind: "preview", ok: false, error };
      if (req.kind === "drag") return { kind: "dragged", ok: false, error };
      if (req.kind === "replay.begin") return { kind: "replay.begun", ok: false, error };
      return { kind: "opened", ok: false, error };
    }
    switch (req.kind) {
      case "snapshot":
        if (!req.refresh) session.held.clear(); // a fresh client holds nothing
        return { kind: "snapshot", snapshot: this.snapshot(session) };
      case "state":
        return { kind: "state", state: this.viewFor(session).getState() };
      case "history": {
        const h = this.viewFor(session).history(typeof req.since === "number" ? req.since : 0, typeof req.limit === "number" ? req.limit : undefined);
        return { kind: "history", ...h };
      }
      case "operation":
        return { kind: "operation", operation: typeof req.operationId === "string" ? this._ops.getOperation(req.operationId) : { status: "unknown" } };
      case "mutate": {
        const r = this.within(req, req.mutation.limitMs, () => this.mutation(req.mutation));
        session.activeComponent = this._ops.activeComponent;
        const snapshot = this.snapshot(session);
        return r.ok ? { kind: "mutated", ok: true, result: r.value, snapshot } : { kind: "mutated", ok: false, error: r.error, snapshot };
      }
      case "apply": {
        const r = this.within(req, req.mutation.limitMs, () => this.mutation(req.mutation));
        session.activeComponent = this._ops.activeComponent;
        const revision = this._ops.revision;
        return r.ok ? { kind: "applied", ok: true, result: r.value, revision } : { kind: "applied", ok: false, error: r.error, revision };
      }
      case "preview": {
        const drawn = this.within(req, req.limitMs, () => {
          const r = this.guard(() => this.ops.preview((m) => this.invoke(req.call, m)));
          return r.ok ? { ok: true, value: { made: r.value, views: this.views(r.value.bodies, session, false, r.value.placements) } } : r;
        });
        if (!drawn.ok) return { kind: "preview", ok: false, error: drawn.error };
        const r = { value: drawn.value.made };
        const { bodies, meshes } = drawn.value.views;
        const preview: PreviewSnapshot = { ...(r.value.mirrorMeets !== undefined ? { mirrorMeets: r.value.mirrorMeets } : {}), ...(r.value.broken ? { broken: r.value.broken } : {}), result: r.value.result, sketches: placedSketches(r.value.sketches, r.value.placements), ...placedDatums(r.value, r.value.placements), bodies, meshes };
        return { kind: "preview", ok: true, preview };
      }
      case "drag": {
        const r = this.guard(() => this._ops.tryDrag(req.params));
        return r.ok ? { kind: "dragged", ok: true, drag: r.value } : { kind: "dragged", ok: false, error: r.error };
      }
      case "measure": {
        const r = this.viewFor(session).inspect.measure(req.body ? { body: req.body } : {});
        return r.ok ? { kind: "measured", ok: true, bodies: r.value.bodies } : { kind: "measured", ok: false, error: r.error };
      }
      case "sketch.inspect": {
        const r = this.viewFor(session).sketch.inspect(req.sketch ? { sketch: req.sketch } : {});
        return r.ok ? { kind: "sketch.inspected", ok: true, report: r.value } : { kind: "sketch.inspected", ok: false, error: r.error };
      }
      case "read": {
        const r = this.within(req, req.limitMs, () => this.guard(() => this.viewFor(session).read(req.id, req.params)));
        return r.ok ? { kind: "read", ok: true, value: r.value, revision: this._ops.revision } : { kind: "read", ok: false, error: r.error };
      }
      case "commands":
        return { kind: "commands", registry: registryCount(), list: listCommandSummaries(Array.isArray(req.filter) ? req.filter.filter((f) => typeof f === "string") : undefined) };
      case "describe": {
        const r = describeCommand(req.id);
        return r.ok ? { kind: "described", ok: true, command: r.value } : { kind: "described", ok: false, error: r.error };
      }
      case "check": {
        const r = checkCommand(req.id, req.params);
        return r.ok ? { kind: "checked", ok: true, params: r.value } : { kind: "checked", ok: false, error: r.error };
      }
      case "log":
        return { kind: "log", log: serializeLog(this.ops.entries(), new Date((this.options.now ?? Date.now)()).toISOString()), revision: this.ops.revision, document: this.documents, assets: req.assets === false ? {} : Object.fromEntries(this.ops.assets.pick(this.ops.assetNames())) };
      case "asset.add": {
        const r = this._ops.addAsset(req.bytes);
        if (r.ok) session.adds.push({ asset: r.value.asset, document: this.documents });
        return r.ok ? { kind: "asset.added", ok: true, asset: r.value } : { kind: "asset.added", ok: false, error: r.error };
      }
      case "asset.drop": {
        // Only an add of this client's in the open document is let go: another client's add of the same file stays.
        const k = session.adds.findIndex((a) => a.asset === req.name && a.document === this.documents);
        if (k < 0) return { kind: "asset.dropped", dropped: false };
        return { kind: "asset.dropped", dropped: this._ops.dropAsset(session.adds.splice(k, 1)[0]!.asset, req.afterRead === true) };
      }
      case "asset": {
        // The design the session is shown: a replay's canvases show the replayed file's images.
        const bytes = typeof req.name === "string" ? this.viewFor(session).assets.get(req.name) : undefined;
        if (!bytes) return { kind: "asset", ok: false, error: badParams("asset", "/name", "an asset of the open design (a canvas's `asset`)", req.name) };
        return { kind: "asset", ok: true, name: req.name, bytes };
      }
      case "formats":
        return { kind: "formats", formats: registeredImporters().map(({ importer: x, by }) => ({ format: x.format, title: x.title, extensions: x.extensions, by })) };
      case "file.convert":
      case "design.convert":
        // Whoever serves this runtime answers it (CadRuntime.aside), as it takes no turn among the design's requests.
        return { kind: "failed", error: badParams("runtime", "/kind", `a request answered in its turn: ${req.kind} is answered by the runtime's server (CadRuntime.aside)`, req.kind) };
      case "asset.image": {
        const bytes = typeof req.name === "string" ? this.viewFor(session).assets.meshBytes(req.name) : undefined;
        const image = bytes && Number.isInteger(req.image) ? gltfImage(bytes, req.image) : null;
        if (!image) return { kind: "asset.image", ok: false, error: badParams("asset.image", "/image", "the number of an image in a glTF mesh asset of the open design", [req.name, req.image]) };
        return { kind: "asset.image", ok: true, bytes: image.bytes, mime: image.mime };
      }
      case "open": {
        if (req.over && (req.over.document !== this.documents || req.over.revision !== this._ops.revision)) return { kind: "opened", ok: false, error: { code: "Conflict", what: "the open design changed meanwhile; it was not replaced", recovery: "read the design (get_state), save it if it is to be kept, and open the file again", sideEffects: "none", context: {} } };
        const converted = this.converted;
        this.converted = null;
        if (converted?.log === req.log && !converted.ops.outdated && sameFiles(converted.assets, req.assets)) {
          this.replaceWith(converted.ops, session);
          return { kind: "opened", ok: true, snapshot: this.snapshot(session), warnings: [] };
        }
        const parsed = parseLog(req.log, loadableCommands(), loadedParamsError);
        if (!parsed.ok) return { kind: "opened", ok: false, error: fileRefused(parsed.error.code, parsed.error.what, parsed.error.line) };
        const { assets, warnings } = loadAssets(req.assets, parsed.log.entries.map((r) => r.entry), parsed.log.warnings);
        // A fresh document on the same kernel and solver, adopted only once it has replayed.
        this.replaceWith(DesignOps.fromEntries(this.kernel, this.solver, parsed.log.entries.map((r) => r.entry), { ...this.options, assets }), session);
        return { kind: "opened", ok: true, snapshot: this.snapshot(session), warnings };
      }
      case "new":
        this.replaceWith(new DesignOps(this.kernel, this.solver, this.options), session);
        return { kind: "snapshot", snapshot: this.snapshot(session) };
      case "replay.begin": {
        let entries = this._ops.entries();
        let warnings: readonly string[] = [];
        // The canvas images the prefixes show: the open document's for its own replay, a watched file's for that file's.
        let assets = this._ops.assets;
        if (req.log !== undefined) {
          const parsed = parseLog(req.log, loadableCommands(), loadedParamsError);
          if (!parsed.ok) return { kind: "replay.begun", ok: false, error: fileRefused(parsed.error.code, parsed.error.what, parsed.error.line) };
          entries = parsed.log.entries;
          ({ assets, warnings } = loadAssets(req.assets, entries.map((r) => r.entry), parsed.log.warnings));
        }
        const player = new LogPlayer(this.kernel, this.solver, assets);
        const histories = { everything: historyOf(entries, "everything"), path: historyOf(entries, "path") };
        this.replay = { session, histories, player, shown: player.at(histories.everything, 0), at: { history: "everything", upTo: 0 }, file: req.log !== undefined ? ++this.watched : null, nth: ++this.replays };
        const index = new Map(entries.map((r) => [r.entry, r.index]));
        const list = (h: Entry[]): ReplayEntry[] => h.map((e) => ({ index: index.get(e)!, kind: e.kind, intent: e.intent, at: e.at, ...(e.kind === "op" ? { command: e.command } : revertedFrom(e) !== undefined ? { command: REVERT_COMMAND } : {}) }));
        return { kind: "replay.begun", ok: true, histories: { everything: list(histories.everything), path: list(histories.path) }, warnings };
      }
      case "replay.show": {
        if (this.replay?.session !== session) return { kind: "replay.shown", ok: false, error: disabled("replay.show", "this client runs no replay", "replay.begin") };
        const list = isHistory(req.history) ? this.replay.histories[req.history] : undefined;
        if (!list || !Number.isInteger(req.upTo) || req.upTo < 0 || req.upTo > list.length) return { kind: "replay.shown", ok: false, error: badParams("replay.show", "/upTo", `an entry count from 0 to ${list?.length ?? 0} of history everything or path`, [req.history, req.upTo]) };
        this.replay.shown = this.replay.player.at(list, req.upTo);
        this.replay.at = { history: req.history, upTo: req.upTo };
        return { kind: "replay.shown", ok: true, history: req.history, upTo: req.upTo, snapshot: this.snapshot(session) };
      }
      case "replay.grow": {
        const rp = this.replay?.session === session ? this.replay : null;
        const list = isHistory(req.history) ? rp?.histories[req.history] : undefined;
        const e = list?.[req.upTo - 1];
        if (!rp || !e || !(req.fraction > 0 && req.fraction <= 1)) return { kind: "replay.grown", ok: false, error: badParams("replay.grow", "/upTo", "a running replay, an entry of its history and a fraction in (0, 1]", [req.history, req.upTo, req.fraction]) };
        const call = growCall(e, req.fraction);
        if (!call) return { kind: "replay.grown", ok: false, error: badParams("replay.grow", "/upTo", "an extrude, fillet or chamfer entry", e.kind === "op" ? e.command : e.kind) };
        const before = rp.player.at(list!, req.upTo - 1);
        const stepComp = e.kind === "op" ? (e.component ?? ROOT_COMPONENT) : ROOT_COMPONENT;
        before.setActiveComponent(stepComp);
        const r = this.guard(() => before.preview((m) => (call.op === "execute" ? before.execute(call.id, call.params, m) : call.op === "solid.extrude" ? before.solid.extrude(call.params, m) : before.solid.fillet(call.params, m))));
        if (!r.ok) return { kind: "replay.grown", ok: false, error: r.error };
        const { bodies, meshes } = this.views(r.value.bodies, session, false, r.value.placements);
        return { kind: "replay.grown", ok: true, preview: { result: r.value.result, sketches: placedSketches(r.value.sketches, r.value.placements), ...placedDatums(r.value, r.value.placements), bodies, meshes } };
      }
      case "replay.end":
        // Only the client that began a replay ends it; another one's end answers the open document, which it sees anyway.
        if (this.replay?.session === session) this.replay = null;
        session.held.clear();
        return { kind: "snapshot", snapshot: this.snapshot(session) };
      case "disconnect":
        this.disconnect(session);
        return { kind: "disconnected" };
      default:
        return { kind: "failed", error: badParams("runtime", "/kind", "snapshot, state, history, operation, mutate, apply, preview, measure, read, commands, describe, check, log, asset.add, asset.drop, asset, asset.image, formats, file.convert, open, new, replay.* or disconnect", (req as { kind?: unknown }).kind) };
    }
  }

  /** Forget which meshes a client holds (an answer it never received): its next snapshot sends every mesh. */
  forgetHeld(session: RuntimeSession = this.primary): void {
    session.held.clear();
  }

  /** The committed design as a client draws it. Meshes the client already holds are not sent again. */
  snapshot(session: RuntimeSession = this.primary): Snapshot {
    const shown = this.viewFor(session);
    if (shown === this._ops) {
      this._ops.setActiveComponent(session.activeComponent);
      session.activeComponent = this._ops.activeComponent;
    }
    const state: State = shown.getState();
    const steps = shown.foldedSteps();
    const placements = shown.displayPlacements();
    const sketches = placedSketches(shown.sketches(), placements);
    const datums = placedDatums({ planes: shown.planes(), axes: shown.axes(), points: shown.points() }, placements);
    const undoRedo = shown.nextUndoRedo();
    // Last, so the held set changes only once everything else in the snapshot is built.
    const usedUp = shown.usedUpBodies();
    const { bodies, meshes } = this.views(shown.displayBodies(), session, true, placements);
    const moved = [...placements.bodies].filter(([, worlds]) => !worlds.every((w) => isIdentityMat(w)));
    return { document: this.documents, state, steps, sketches, ...datums, bodies, ...(usedUp.length ? { usedUp } : {}), meshes, undoRedo, built: this.builtOf(shown, steps), design: this.designOf(session), ...(moved.length ? { placements: Object.fromEntries(moved.map(([c, at]) => [c, { at, first: placements.first.get(c) ?? at[0]!, drawn: placements.sketches.get(c) ?? at[0]! }])) } : {}) };
  }

  /** Snapshot.design: what `session` is shown, the open document or a file it watches a replay of. */
  private designOf(session: RuntimeSession): string {
    const file = this.replay?.session === session ? this.replay.file : null;
    return `${this.opPrefix}-${file !== null ? `replay${file}` : this.documents}`;
  }

  /** Snapshot.built of `shown`. */
  private builtOf(shown: DesignOps, folded: Snapshot["steps"]): Built {
    const steps = bodySteps(shown);
    const sources = new Map(folded.map((s) => [s.stepId, s.command === DESIGN_BODY ? String(s.params["path"]) : importSource(s)]));
    // A replay may show another file's steps: those are not this document's.
    const known = shown === this._ops ? this.built : new Map(this.built);
    const isStep = (id: string) => steps.has(makerStep(id)) || known.has(makerStep(id));
    const left = (b: { readonly step: string; readonly maker: string }) => steps.get(b.step)?.find((p) => p.maker === b.maker);
    // Each body as the steps so far left it, by its maker, with the steps its names tell of.
    const last = new Map<string, { readonly step: string; readonly maker: string; readonly told: Told }>();
    for (const [step, parts] of steps) {
      const now = parts.map(({ maker, body, topology, from, read: kept, moved }): { readonly built: BuiltBody; readonly told: Told } => {
        const was = last.get(maker);
        if (moved && was) return { built: { maker, from, ...withTwice(undefined, was.told) }, told: was.told };
        // The same Body from the same steps has the same names.
        const read = kept.flatMap((m) => last.get(m) ?? []);
        const before = [...from, ...(from.length ? read : [])];
        const key = JSON.stringify([step, before.map((b) => [b.step, b.maker])]);
        let names = this.wasOf.get(body);
        if (names?.key !== key) {
          // The tools a combine kept count among what the body was built from: their names may be the body's already.
          const had = namesBefore(topology, maker, before.flatMap((b) => left(b) ?? []), isStep);
          this.wasOf.set(body, (names = { key, told: toldBy(topology, maker, isStep), ...(had ? { was: had } : {}) }));
        }
        const others = besides({ step, maker }, names.told, from.flatMap((b) => last.get(b.maker) ?? []), read, [...last.values()]);
        const source = sources.get(step) ?? null;
        return { built: { maker, from, ...others, ...withTwice(names.was, names.told), ...(source !== null ? { source } : {}) }, told: names.told };
      });
      known.set(step, now.map((x) => x.built));
      for (const { built, told } of now) last.set(built.maker, { step, maker: built.maker, told });
    }
    return Object.fromEntries(known);
  }

  /** Runs a mutation with its meta (the runtime mints the operationId the caller did not send). */
  private mutation(m: Mutation): Result<OpResult> {
    if (m.document !== undefined && m.document !== this.documents) {
      return { ok: false, error: { code: "Conflict", what: "another design was opened meanwhile", recovery: "look at the design that is open now, then retry", sideEffects: "none", context: { document: m.document, current: this.documents } } };
    }
    if (m.designId !== undefined && m.designId !== this.ops.documentId) {
      return { ok: false, error: { code: "Conflict", what: "another design is open than the one this change was decided on (`expected_document`)", recovery: "look at the design that is open now (get_state), and decide anew", sideEffects: "none", context: { pointer: "/expected_document", expected: m.designId, current: this.ops.documentId } } };
    }
    const given = m.operationId;
    const meta: Meta = { intent: m.intent, expected_revision: m.expectedRevision, operationId: typeof given === "string" && given ? given : this.operationId() };
    return this.guard(() => this.invoke(m.call, meta));
  }

  private invoke(call: OpCall, meta: Meta): Result<OpResult> {
    const ops = this.ops;
    switch (call.op) {
      case "sketch.create": return ops.sketch.create(call.params, meta);
      case "sketch.edit": return ops.execute(call.command, call.params as Record<string, unknown>, meta);
      case "sketch.finish": return ops.sketch.finish(call.params, meta);
      case "sketch.cancel": return ops.sketch.cancel(call.params, meta);
      case "solid.extrude": return ops.solid.extrude(call.params, meta);
      case "solid.fillet": return ops.solid.fillet(call.params, meta);
      case "solid.combine": return ops.solid.combine(call.params, meta);
      case "execute": return ops.execute(call.id, call.params, meta);
      case "batch": return ops.batch(call.steps, meta);
      case "amend": return ops.amend(call.stepId, call.params, meta, call.current_names === true ? { current_names: true } : {});
      case "retract": return ops.retract(call.stepId, meta, call.weaken);
      case "resolve": return ops.resolve(call.conflictKey, call.choice, meta);
      case "undo": return ops.undo(meta);
      case "redo": return ops.redo(meta);
      default: return { ok: false, error: badParams("mutate", "/call/op", "an op the runtime carries (sketch.create, sketch.edit, ..., undo, redo)", (call as { op?: unknown }).op) };
    }
  }

  /** Runs `run`, which answers `req`, for at most `ms` (Limited). */
  private within<T>(req: Request, ms: number | undefined, run: () => Result<T>): Result<T> {
    const limits = ms !== undefined && ms > 0 ? limitsOf(this.kernel) : null;
    if (!limits) return run();
    try {
      return limits.within(ms!, run);
    } catch (e) {
      if (!(e instanceof KernelStopped)) throw e;
      return { ok: false, error: stoppedAtLimit(nameOfRequest(req), e.limit) };
    }
  }

  /** A bug in the runtime or the ops must not kill the worker: it comes back as an Internal error value. */
  private guard<T>(run: () => Result<T>): Result<T> {
    try {
      return run();
    } catch (e) {
      return { ok: false, error: internal(errorText(e)) };
    }
  }

  private operationId(): string {
    return `ui-${this.opPrefix}-${++this.nextOp}`;
  }

  /** Bodies with their mesh ids and pick references; `commit` makes the sent meshes the session's held set. */
  private views(display: readonly DisplayBody[], session: RuntimeSession, commit: boolean, placements: DisplayPlacements): { bodies: BodyView[]; meshes: Record<string, DisplayTessellation> } {
    // The last extrude, combine, emboss or engrave that built each body: its roles are what a fillet references, on
    // whichever body is current (a join or a combine names the faces of every body it took in). A step that changed
    // several bodies (a cut across two) names each body's faces and edges in its part of its topology.
    const builtBy = new Map<string, StepResult>();
    // The fillets and chamfers of each body since then: they name the edges they made.
    const blends = new Map<string, NamedStep[]>();
    for (const s of replaySteps(this.viewFor(session))) {
      if (EDGE_BLENDS.has(s.command) && s.status === "ok" && s.topology && s.bodyName !== undefined) blends.set(s.bodyName, [...(blends.get(s.bodyName) ?? []), { step: s.stepId, topology: s.topology }]);
      if (!NAMING_COMMANDS.has(s.command) || s.status !== "ok" || !s.topology) continue;
      for (const name of [...(s.bodyName !== undefined ? [s.bodyName] : []), ...(s.bodies ?? []).map((x) => x.name)]) builtBy.set(name, s), blends.delete(name);
    }
    const meshes: Record<string, DisplayTessellation> = {};
    const ids = new Set<string>();
    const bodies = display.flatMap((b) => {
      const own = this.meshOf(b.body);
      const extrude = builtBy.get(b.name);
      const topology = extrude?.bodies?.find((x) => x.name === b.name)?.topology ?? extrude?.topology;
      const { faces, edges, vertices } = this.refsOf(b, own, extrude?.stepId, topology, blends.get(b.name) ?? [], commit);
      // A component's body once per place it stands in the world (step A1): the mesh and the points a pick reads moved
      // there; what a pick names (the body, its faces and edges) is the same in every place.
      const worlds = (b.component !== undefined ? placements.bodies.get(b.component) : undefined) ?? [IDENTITY_MAT];
      return worlds.map((world, k): BodyView => {
        const { id, mesh } = isIdentityMat(world) ? own : this.placedMeshOf(b.body, own.mesh, world, worlds.length);
        ids.add(id);
        if (!session.held.has(id)) meshes[id] = mesh;
        const placed = isIdentityMat(world)
          ? { faces, edges, vertices }
          : { faces: faces.map((f) => placedRef(f, world)), edges, vertices: vertices.map((v) => ({ ...v, point: applyPoint(world, v.point) })) };
        return { name: b.name, step: b.step, maker: b.maker, meshId: id, ...placed, ...(isMeshBody(b.body) ? { mesh: true as const } : {}), ...(b.open ? { open: true as const } : {}), ...(b.component !== undefined ? { component: b.component } : {}), ...(k > 0 ? { placement: k } : {}), ...(b.looks ? { looks: b.looks } : {}) };
      });
    });
    if (commit) session.held = ids;
    return { bodies, meshes };
  }

  /** A body's pick references, kept with its Body: a Body is rebuilt whenever its step or anything it builds on changes,
   *  so the same Body under the same name, step and extrude has the same references (matching a filleted body's edges
   *  to its extrude's costs tens of ms on every snapshot and preview otherwise). Only a committed snapshot stores them:
   *  a preview matches against the committed extrude's topology, which the step it previews may change, and its commit
   *  reuses the preview's Body. */
  private refsOf(b: DisplayBody, { mesh, tolerance }: BodyMesh, extrudeStep: string | undefined, topology: Topology | undefined, blends: readonly NamedStep[], commit: boolean): { faces: PickRef[]; edges: PickRef[]; vertices: (PickRef & { point: Vec3 })[] } {
    const key = `${b.name}\n${b.step}\n${extrudeStep ?? ""}`;
    const hit = this.refs.get(b.body);
    if (hit?.key === key) return hit;
    const refs = { key, faces: faceRefs(b, mesh, this.surfacesOf(b.body)), edges: edgeRefs(b, mesh, tolerance, extrudeStep, topology, blends), vertices: vertexRefs(b, extrudeStep, topology) };
    if (commit) this.refs.set(b.body, refs);
    return refs;
  }

  /** The surface of each face of `body` (cylinder walls for the Emboss handles, planes a basic solid is placed on); none when the kernel cannot read them. */
  private surfacesOf(body: Body): readonly FaceSurface[] {
    try {
      return this.unlessItCrashes("faces", body, () => this.kernel.take({ op: "faceSurfaces", body }));
    } catch (e) {
      unlessStopped(e);
      return [];
    }
  }

  /** A body's display mesh where a placement puts it, kept per body and placement while the body lives. `live` is how
   *  many places the body stands in now: each of them stays cached, however many there are. */
  private placedMeshOf(body: Body, mesh: DisplayTessellation, world: Mat34, live: number): { id: string; mesh: DisplayTessellation } {
    let byPlace = this.placedMeshes.get(body);
    if (!byPlace) this.placedMeshes.set(body, (byPlace = new Map()));
    const key = world.join(",");
    let m = byPlace.get(key);
    if (m) {
      // Least recently drawn first: the places drawn on every snapshot stay at the end.
      byPlace.delete(key);
    } else {
      // A placement moved many times leaves its old meshes behind: keep the latest few past the live ones.
      while (byPlace.size >= live + 16) byPlace.delete(byPlace.keys().next().value!);
      m = { id: `m${++this.nextMesh}`, mesh: placeTessellation(mesh, world) };
    }
    byPlace.set(key, m);
    return m;
  }

  /** `read`s `body` to draw it, but throws where the kernel crashed on that twice (Crashes). The body is known by its
   *  measures: built anew after a crash it is another object. */
  private unlessItCrashes<T>(what: string, body: Body, read: () => T): T {
    const measures = JSON.stringify(this._ops.measuresOf(body));
    const crashes = crashesOf(this.kernel), own = () => `${what} ${measures}`;
    if (crashes.knows(own)) throw new Error("the kernel crashes on it");
    return crashes.during(own, read);
  }

  private meshOf(body: Body): BodyMesh {
    let m = this.meshes.get(body);
    if (!m) {
      const tolerance = this._ops.displayTolerance(body);
      let mesh: DisplayTessellation;
      try {
        mesh = this.unlessItCrashes(`mesh ${tolerance}`, body, () => this.kernel.take({ op: "tessellate", body, purpose: "display", tolerance }));
      } catch (e) {
        unlessStopped(e);
        // A body the kernel cannot mesh is drawn as nothing; its step and measures still show it exists.
        mesh = { purpose: "display", positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), faces: [], lines: new Float32Array(), edges: [] };
      }
      m = { id: `m${++this.nextMesh}`, mesh, tolerance };
      this.meshes.set(body, m);
    }
    return m;
  }
}

/** `res` with a warning when it opened a file: what the client says of the file takes the place of its word of the restart. */
const sayingCrashed = (res: Response): Response =>
  res.kind === "opened" && res.ok ? { ...res, warnings: [...res.warnings, "OpenCascade, which builds the solids, crashed on it and was started again; a step that crashes it each time is marked as failed"] } : res;

/** What an error calls a request: the command it runs, else its kind. */
function nameOfRequest(req: Request): string {
  if (req.kind === "read") return String(req.id);
  const call = req.kind === "mutate" || req.kind === "apply" ? req.mutation.call : req.kind === "preview" ? req.call : null;
  if (!call) return req.kind;
  return call.op === "execute" ? String(call.id) : call.op === "sketch.edit" ? String(call.command) : call.op;
}

/** An extrude, fillet or chamfer entry's call at `fraction` of its size (how it grows in a replay), or null: a chamfer's
 *  two distances shrink alike and its angle stays, so the bevel keeps its slope. */
export function growCall(e: Entry, fraction: number): Extract<OpCall, { op: "solid.extrude" | "solid.fillet" | "execute" }> | null {
  if (e.kind !== "op") return null;
  const p = e.params as Record<string, unknown>;
  if (e.command === "solid.extrude" && typeof p["distance"] === "number") return { op: "solid.extrude", params: { ...(p as Extract<OpCall, { op: "solid.extrude" }>["params"]), distance: p["distance"] * fraction } };
  if (e.command === "solid.fillet" && typeof p["radius"] === "number") return { op: "solid.fillet", params: { ...(p as { edges: EntityRef[] }), radius: p["radius"] * fraction } };
  if (e.command === "solid.chamfer" && typeof p["distance"] === "number" && (p["distance2"] === undefined || typeof p["distance2"] === "number"))
    return { op: "execute", id: "solid.chamfer", params: { ...p, distance: p["distance"] * fraction, ...(typeof p["distance2"] === "number" ? { distance2: p["distance2"] * fraction } : {}) } };
  return null;
}

/** A change refused because another client is replaying the design: it ends there, not here. */
function replayLocked(id: string): ErrorBase {
  return {
    code: "Disabled",
    what: `${id} is not available: another client (the app) is replaying the design's history, which locks it`,
    fix: "wait until that replay ends; read get_state again then",
    recovery: "retry once the replay has ended; until then reads answer for the open design",
    sideEffects: "none",
    context: { id, precondition: "no replay is running" },
  };
}

/** A file Open refused: what is wrong with it, with the loader's code and line in the context. */
export function fileRefused(code: string, what: string, line?: number): ErrorBase {
  return {
    code: "BadParams",
    what: `${code}: ${what}`,
    recovery: "open another file; the design that was open stays as it was",
    sideEffects: "none",
    context: { code, ...(line ? { line } : {}) },
  };
}

/** Face `k` of the mesh is face `k` of the body, and of its topology: where faces share their centre (a pipe's two walls,
 *  a ring and the island in it, a shell's rim and the rim round a pocket in its middle) only the number tells them apart.
 *  A face on a cylinder carries its wall and a flat one its plane (`surfaces`, in that order). */
function faceRefs(b: DisplayBody, mesh: DisplayTessellation, surfaces: readonly FaceSurface[]): PickRef[] {
  // A mesh body's drawn faces are its smooth regions (src/mesh/display.ts): they light up and select the body, and name
  // nothing a step can take (upstream: a mesh, not a solid).
  if (isMeshBody(b.body)) return mesh.faces.map(() => ({ ref: null, label: `${b.name} · mesh` }));
  return mesh.faces.map((f, k) => {
    const face = namedFace(b.topology?.faces, k, (t) => near(t.center, f.center, 1e-6));
    const ref = face ? { step: b.step, index: face.index, role: face.role } : { step: b.step, index: k };
    const s = surfaces[k];
    const wall = s?.kind === "cylinder" ? { wall: { origin: s.origin, axis: s.axis, radius: s.radius, convex: s.convex, fullTurn: s.fullTurn }, curved: true as const } : s?.kind === "plane" ? { flat: { origin: s.origin, normal: s.normal } } : s?.sizes.length ? { curved: true as const } : {};
    return { ref, label: `${b.name} · face ${k + 1}`, ...wall };
  });
}

/**
 * Edge `k` of the current body refers to the extrude edge whose midpoint lies on it: the rule the replayer uses to find
 * a role on a later (filleted) body. After fillets and chamfers (`blends`, in order) an edge is named by the first step
 * that made it under the role it has now, so an edge a blend made is that blend's; any other has no stable reference yet.
 */
function edgeRefs(b: DisplayBody, mesh: DisplayTessellation, tolerance: number, extrudeStep: string | undefined, topology: Topology | undefined, blends: readonly NamedStep[]): PickRef[] {
  return mesh.edges.map((e, k) => {
    const label = `${b.name} · edge ${k + 1}`;
    if (!extrudeStep || !topology) return { ref: null, label };
    const own = extrudeStep === b.step ? topology.edges.find((t) => near(t.midpoint, e.midpoint, 1e-6)) : undefined;
    // A curved edge's mesh is a chord polyline within the tolerance it was meshed to, a straight edge's the edge itself.
    const straight = e.count === 2 && onPolyline(e.midpoint, mesh.lines, e.start, e.count, 0);
    const lies = (t: { midpoint: Vec3 }) => onPolyline(t.midpoint, mesh.lines, e.start, e.count, 2 * (straight ? MESH_TOLERANCE : tolerance));
    const now = blends.length ? b.topology?.edges.find((t) => near(t.midpoint, e.midpoint, 1e-6)) : undefined;
    if (now) {
      const by = [{ step: extrudeStep, topology }, ...blends].find((s) => s.topology.edges.some((t) => t.role === now.role && lies(t)));
      if (by) return { ref: { step: by.step, role: now.role }, label };
    }
    const found = own ?? topology.edges.find(lies);
    return found ? { ref: { step: extrudeStep, role: found.role }, label } : { ref: null, label };
  });
}

/** A body's display mesh, the id a client knows it by, and the distance in mm it keeps to the body. */
interface BodyMesh {
  readonly id: string;
  readonly mesh: DisplayTessellation;
  readonly tolerance: number;
}

/** A step and what it named on a body. */
interface NamedStep {
  readonly step: string;
  readonly topology: Topology;
}

/** The body's corners: each the extrude vertex at its place (named by the faces that meet there). One the extrude did not
 *  make (a chamfer's) goes by the step that changed the body last, as a face does; none where that names it by its place
 *  in a list, which no command takes. */
function vertexRefs(b: DisplayBody, extrudeStep: string | undefined, topology: Topology | undefined): (PickRef & { point: Vec3 })[] {
  return (b.topology?.vertices ?? []).map((v, k) => {
    const label = `${b.name} · vertex ${k + 1}`;
    const own = extrudeStep && topology ? topology.vertices?.find((t) => near(t.point, v.point, 1e-6)) : undefined;
    const ref = own ? { step: extrudeStep!, role: own.role } : POSITIONAL_ROLE.test(v.role) ? null : { step: b.step, role: v.role };
    return { ref, label, point: v.point };
  });
}

function near(a: Vec3, b: Vec3, tol: number): boolean {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

/** Whether point p lies within `tol` of the segments [start, start+count) of a segment-pair buffer. */
export function onPolyline(p: Vec3, lines: Float32Array, start: number, count: number, tol: number): boolean {
  for (let i = start; i + 1 < start + count; i += 2) {
    const ax = lines[3 * i]!, ay = lines[3 * i + 1]!, az = lines[3 * i + 2]!;
    const bx = lines[3 * i + 3]!, by = lines[3 * i + 4]!, bz = lines[3 * i + 5]!;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len2 = dx * dx + dy * dy + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy + (p[2] - az) * dz) / len2)) : 0;
    const cx = ax + t * dx - p[0], cy = ay + t * dy - p[1], cz = az + t * dz - p[2];
    // Mesh coordinates are float32: allow their precision on top of the tolerance.
    if (Math.hypot(cx, cy, cz) <= tol + 1e-6 * Math.max(1, Math.hypot(p[0], p[1], p[2]))) return true;
  }
  return false;
}

/** A file's assets as `open` and `replay.begin` take them, and the warnings of reading its log and them: one not named by
 *  its bytes' SHA-256 is left out, one a canvas step names but the file lacks leaves that canvas without its image, and
 *  a STEP or mesh file an import names but the file lacks leaves the import's bodies unbuilt. */
function loadAssets(given: unknown, entries: readonly Entry[], logWarnings: readonly string[]): { assets: AssetStore; warnings: string[] } {
  const assets = new AssetStore();
  const files = given !== null && typeof given === "object" ? Object.entries(given as Record<string, Uint8Array>) : [];
  const warnings = [...logWarnings, ...assets.load(files).map((n) => `asset ${n} is not named by its bytes' SHA-256, so it is left out`)];
  for (const name of missingAssets(entries, assets)) {
    warnings.push(STEP_ASSET.test(name) || MESH_ASSET.test(name) || DESIGN_ASSET.test(name)
      ? `E_ASSET_MISSING: asset ${name} is not in the file, so the ${STEP_ASSET.test(name) ? "STEP import" : DESIGN_ASSET.test(name) ? "linked design" : "mesh import"} that names it builds no bodies`
      : `E_ASSET_MISSING: asset ${name} is not in the file, so the canvas that shows it has no image`);
  }
  return { assets, warnings };
}

/** The assets a log's canvas and import steps name (as sent or amended) that `assets` does not hold. */
function missingAssets(entries: readonly Entry[], assets: AssetStore): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    if (!((e.kind === "op" && (e.command === "canvas.insert" || ASSET_COMMANDS.has(e.command))) || e.kind === "amend")) continue;
    const path = e.params["path"];
    if (typeof path === "string" && path.startsWith("assets/") && !assets.has(path)) out.add(path);
  }
  return [...out].sort();
}

/** A face's pick reference where a placement puts its body: a cylinder wall's axis or a flat face's plane moved with it. */
function placedRef(ref: PickRef, world: Mat34): PickRef {
  if (ref.flat) return { ...ref, flat: { origin: applyPoint(world, ref.flat.origin), normal: applyDir(world, ref.flat.normal) } };
  return ref.wall ? { ...ref, wall: { ...ref.wall, origin: applyPoint(world, ref.wall.origin), axis: applyDir(world, ref.wall.axis) } } : ref;
}

/** Sketches where their component is drawn (step A1; DisplayPlacements.sketches): the frame moved, the 2D geometry in
 *  it unchanged. */
function placedSketches(sketches: readonly SketchView[], placements: DisplayPlacements): readonly SketchView[] {
  if (!placements.sketches.size) return sketches;
  return sketches.map((k) => placedInComponent(k, placements));
}

/** The construction planes, axes and points where their component is drawn, as its sketches are; no key for a kind the
 *  design has none of. */
function placedDatums({ planes, axes, points }: { readonly planes: readonly PlaneView[]; readonly axes: readonly AxisView[]; readonly points: readonly PointView[] }, placements: DisplayPlacements): Pick<Snapshot, "planes" | "axes" | "points"> {
  const world = (x: { readonly component?: string }) => (x.component !== undefined ? placements.sketches.get(x.component) : undefined) ?? IDENTITY_MAT;
  return {
    ...(planes.length ? { planes: planes.map((p) => placedInComponent(p, placements)) } : {}),
    ...(axes.length ? { axes: axes.map((x) => ({ ...x, origin: applyPoint(world(x), x.origin), dir: applyDir(world(x), x.dir) })) } : {}),
    ...(points.length ? { points: points.map((x) => ({ ...x, at: applyPoint(world(x), x.at) })) } : {}),
  };
}

/** Something drawn on a frame, with the frame where its component is drawn. */
function placedInComponent<T extends { readonly component?: string; readonly frame: Frame }>(x: T, placements: DisplayPlacements): T {
  const world = x.component !== undefined ? placements.sketches.get(x.component) : undefined;
  return world && !isIdentityMat(world) ? { ...x, frame: placeFrame(world, x.frame) } : x;
}
