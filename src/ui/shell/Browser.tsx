// The browser: the design as a tree (ui-egui browser.rs:277-1966, browser_model.rs). Root, Document Settings, Named
// Views, Origin (with its eye and planes), Bodies, Sketches and the closed Features folder (features other than sketches,
// shown when there are any), and NuoCAD's Requirements (each with its status); 22 px rows indented 14 px, fold arrow,
// eye column, icon and label (a long one ends in an ellipsis and shows in full as its tooltip); selection and hover
// fills; double-click a sketch row to edit it. The Canvases folder (browser.rs:3465-3600) lists the reference images:
// an eye that shows or hides each (a canvas.edit step, as upstream's), a lock badge, a warning when its image or its
// frame's sketch is gone, double-click to edit, F2 or Rename to rename in place, and upstream's context menu.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { isDatumCommand } from "../../ops/construct";
import { isPlaneCommand } from "../../ops/constructplane";
import { editDatumDialog } from "../dialogs/datums";
import { planeDialogPatch } from "../dialogs/planePicks";
import { editPlaneDialog, isPlaneDialog } from "../dialogs/planes";
import { datumMenuItems, datumSel, datumsOf, isStepSel, renameDatum, useDatumRename } from "../planeActions";
import { canvasMenuItems, editCanvas, renameCanvas, setCanvasVisible, useCanvasRename, useMissingAssets } from "../canvasActions";
import { Button, Input } from "../components/ui/index.js";
import { Menu, type MenuItem } from "./Menu";
import { createSketchOn, defaultRegions, deleteComponent, finishSketch, showComponentProperties, toggleInMass, start } from "../actions";
import { mirrorBodiesFromParams, moveBodiesFromParams, newMirrorBodies, newMoveBodies } from "../dialogs/bodyMotion";
import { linePick, picksLine, solidPatternFromParams } from "../dialogs/solidPattern";
import { hasPatternDialog, patternFeatures } from "../../ops/bodyPattern";
import { ROOT_COMPONENT } from "../../log/document";
import { referenceBrowserPick } from "../sketch/reference";
import { axisBrowserPick } from "../sketch/tools";
import { Icon } from "../icons/Icon";
import { mirrorPlanePick } from "../viewport/planePick";
import { onDesignLeft, useStore, type EdgePick, type PlaneName, type Dialog, type Sel } from "../store";
import { camera } from "../viewport/camera";
import { designHome, designView } from "../viewport/designViews";
import { lookAtOpenedSketch } from "../viewTurns";
import { commandIcon, featureFolder, featureList, sketchNames } from "./features";
import { featureMenuItems, occurrenceMenuItems, pathsOfOccurrence } from "./itemMenus";
import { profileAtPoint, profileByCurves, type ProfilePick } from "../../sketch/profiles";
import type { Vec2 } from "../../kernel/types";
import { parseFilletEdges } from "../../ops/edgeRefs";
import { isFullRound } from "../../ops/fullRound";
import { pickBody, pickedSteps, pickStep } from "../dialogs/bodyPicks";
import { featurePicks, pickFeature } from "../dialogs/featurePicks";
import { splitBodyFromParams } from "../dialogs/splitCalls";
import { showFeatureDims } from "../viewport/featureDims";
import { splitPick } from "../viewport/splitPick";
import { stepPicks } from "../dialogs/stepPicks";
import { focusRequirement, removeRequirement, requirementTitle, statusText } from "../interference";
import { newMaterialDialog } from "../materialDialog";
import { isUnmet } from "../../ops/requirements";
import { chamferFields, embossFields, engraveFields, extrudeDirection, extrudeExtentFields, fieldText, holeDialogFromParams } from "../dialogs/calls";
import { coilDialogFromParams, threadDialogFromParams } from "../dialogs/helixCalls";
import { ribDialogFromParams } from "../dialogs/ribCalls";
import { primitiveDialogFromParams } from "../dialogs/primitiveCalls";
import { isPrimitive } from "../../ops/primitives";
import { faceOwner } from "../dialogs/facePicks";
import { shellDialogFromParams } from "../dialogs/shellCalls";
import { SHOW_UNPORTED, unported } from "../unported";
import { analysisRows } from "../section/analysisRows";
import { useSectionRename } from "../section/actions";
import { pickSectionBase } from "../section/picks";
import { isRow, pickSectionRow, usePickedSectionRow } from "../section/rowPick";
import { newCapturePosition } from "../dialogs/joint";
import { applyPosition, editJoint, hasRigid, jointMenuItems, jointTitle, positionMenuItems, renameJoint, solveJoints, toggleJoints, unlock, useJoints, watchJoints } from "../joints";
import { takeJointPick } from "../viewport/jointPicks";
import { BADGE_TEXT, BADGE_TIP, breakLink, openUpdateLinks, relinkLink, useLinks, watchLinks } from "../links";

function Eye({ on, toggle }: { on: boolean; toggle: () => void }) {
  return (
    <span
      className="eye"
      title={on ? "Hide" : "Show"}
      onClick={(e) => {
        e.stopPropagation();
        toggle();
      }}
    >
      <svg width="15" height="15" viewBox="0 0 15 15">
        <path d="M1.5 7.5 C3.5 4 5.5 3 7.5 3 C9.5 3 11.5 4 13.5 7.5 C11.5 11 9.5 12 7.5 12 C5.5 12 3.5 11 1.5 7.5 Z" fill="none" stroke="var(--text_dim)" strokeWidth="1.1" opacity={on ? 1 : 0.4} />
        <circle cx="7.5" cy="7.5" r="2" fill="var(--text_dim)" opacity={on ? 1 : 0.4} />
        {!on && <path d="M2.5 12.5 L12.5 2.5" stroke="var(--text_dim)" strokeWidth="1.4" />}
      </svg>
    </span>
  );
}

interface RowProps {
  depth: number;
  icon: string;
  label: string;
  open?: boolean | undefined;
  onFold?: () => void | undefined;
  eye?: { on: boolean; toggle: () => void } | undefined;
  radio?: { active: boolean; onActivate: () => void } | undefined;
  selected?: boolean;
  lit?: boolean;
  dim?: boolean;
  editing?: boolean;
  unported?: boolean;
  title?: string;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onHover?: (on: boolean) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** Small marks after the label (a canvas's lock, a warning). */
  badges?: ReactNode;
  /** Shown in place of the label (a rename field). */
  editor?: ReactNode;
}

function Row(p: RowProps) {
  return (
    <div
      className={`brow ${p.selected ? "selected" : ""} ${p.lit ? "lit" : ""} ${p.dim ? "dim" : ""} ${p.editing ? "editing" : ""} ${p.unported ? "unported" : ""}`}
      style={{ paddingLeft: 2 + p.depth * 14 }}
      aria-disabled={p.unported || undefined}
      title={p.title}
      onClick={p.onClick}
      onDoubleClick={p.onDoubleClick}
      onPointerEnter={() => p.onHover?.(true)}
      onPointerLeave={() => p.onHover?.(false)}
      onContextMenu={p.onContextMenu}
    >
      <span
        className="arrow"
        title={p.onFold ? (p.open ? "Collapse" : "Expand") : undefined}
        onClick={(e) => {
          if (!p.onFold) return;
          e.stopPropagation();
          p.onFold();
        }}
      >
        {p.onFold ? (p.open ? "▼" : "▶") : ""}
      </span>
      {p.eye ? <Eye on={p.eye.on} toggle={p.eye.toggle} /> : <span className="eye" />}
      {p.radio !== undefined && (
        <Button
          variant="unstyled"
          size="unstyled"
          className="radio"
          role="radio"
          aria-checked={p.radio.active}
          title={p.radio.active ? "Active component" : "Activate component"}
          aria-label={p.radio.active ? "Active component" : "Activate component"}
          onClick={(e) => {
            e.stopPropagation();
            if (!p.radio!.active) p.radio!.onActivate();
          }}
        >
          <svg width="12" height="12" viewBox="0 0 12 12">
            <circle cx="6" cy="6" r="5" fill="none" stroke={p.radio.active ? "var(--accent)" : "var(--text_dim)"} strokeWidth="1.2" />
            {p.radio.active && <circle cx="6" cy="6" r="2.8" fill="var(--accent)" />}
          </svg>
        </Button>
      )}
      <span className="bicon">
        <Icon id={p.icon} size={16} />
      </span>
      {p.editor ?? (
        <span
          className="label"
          onPointerEnter={(e) => {
            // A label cut short shows in full as its tooltip (browser.rs, upstream #3940).
            const el = e.currentTarget;
            // A label that fits keeps no title of its own, so the row's hint shows through.
            if (el.scrollWidth > el.clientWidth) el.title = p.title ? `${p.label}\n${p.title}` : p.label;
            else el.removeAttribute("title");
          }}
        >
          {p.label}
        </span>
      )}
      {p.badges}
    </div>
  );
}

export function Browser() {
  const snap = useStore((s) => s.snapshot);
  const selection = useStore((s) => s.selection);
  const hidden = useStore((s) => s.hiddenBodies);
  const showOrigin = useStore((s) => s.showOrigin);
  const docName = useStore((s) => s.doc.name);
  const [open, setOpen] = useState<Record<string, boolean>>({ root: true, bodies: true, sketches: true, canvases: true, construction: true, requirements: true });
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const renamingSection = useSectionRename((x) => x.name);
  const pickedSection = usePickedSectionRow();
  const [renamingComp, setRenamingComp] = useState<string | null>(null);
  const renaming = useCanvasRename((r) => r.id);
  const renamingDatum = useDatumRename((r) => r.id);
  const hiddenPlanes = useStore((s) => s.hiddenPlanes);
  const missing = useMissingAssets((m) => m.names);
  // Linked STEP imports (step A3a): each one's badge, kept current while the tree is shown (links.ts watchLinks).
  const links = useLinks((l) => l.links);
  useEffect(() => watchLinks(), []);
  // The joints and the kept positions, with their state read after each change (joints.ts).
  useEffect(() => watchJoints(), []);
  const jointRows = useJoints((j) => j.joints), positionRows = useJoints((j) => j.positions), hiddenJoints = useJoints((j) => j.hidden), renamingJoint = useJoints((j) => j.renaming);
  useEffect(() => onDesignLeft(() => {
    setMenu(null);
    setRenamingComp(null);
    useCanvasRename.setState({ id: null });
    useDatumRename.setState({ id: null });
  }), []);
  const linkOf = new Map(links.filter((l) => l.component !== ROOT_COMPONENT).map((l) => [l.component, l]));
  const fold = (k: string, def = false) => setOpen((o) => ({ ...o, [k]: !(o[k] ?? def) }));
  const isOpen = (k: string, def = false) => open[k] ?? def;
  const s = useStore.getState();
  const isSel = (x: Sel) => selection.some((y) => JSON.stringify(y) === JSON.stringify(x));
  // A body row clicked while a dialog takes bodies (Combine, Extrude's Target Bodies) goes into it, as a click in the view.
  // So does the row of construction geometry, a sketch or a part of the origin while a construction dialog is open.
  const selectRow = (x: Sel, toggle: boolean) => {
    s.select(x, toggle ? "toggle" : "replace");
    if (!toggle) showFeatureDims(x);
  };
  const click = (x: Sel) => (e: React.MouseEvent) => ((x.kind === "body" && pickBody(x.body)) || (x.kind === "feature" && pickFeature(x.step, e.ctrlKey || e.metaKey)) || (x.kind === "feature" && pickStep(x.step)) || planeRowPick(x) || splitRowPick(x, e.ctrlKey || e.metaKey || e.shiftKey) ? undefined : selectRow(x, e.ctrlKey || e.metaKey || e.shiftKey));

  // The steps in the open dialog's body field: their rows show as selected.
  const inField = new Set(pickedSteps(useStore((x) => x.dialog)));
  const activeComp = snap?.state.activeComponent ?? ROOT_COMPONENT;
  const allComponents = snap?.state.components ?? [];
  const rootLabel = snap?.state.rootName ?? docName;
  const allBodies = snap?.bodies ?? [];
  const allSketches = snap?.sketches ?? [];
  const allCanvases = snap?.state.canvases ?? [];
  const allDatums = datumsOf(snap);
  const allSteps = new Map((snap?.steps ?? []).map((x) => [x.stepId, x.command]));
  const allFeatures = snap ? featureFolder(snap) : [];
  const sketchLabelMap = snap ? sketchNames(snap) : new Map<string, string>();
  const childrenByParent = new Map<string, typeof allComponents[number][]>();
  for (const c of allComponents) {
    const list = childrenByParent.get(c.parent);
    if (list) list.push(c);
    else childrenByParent.set(c.parent, [c]);
  }

  const allOccurrences = snap?.state.occurrences ?? [];
  const activateComp = (id: string) => void s.mutate({ op: "execute", id: "component.activate", params: { component: id } }, `activate ${id === ROOT_COMPONENT ? rootLabel : id}`);
  const renameComp = (id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    void s.mutate({ op: "execute", id: "component.rename", params: { component: id, name: trimmed } }, `rename component to ${trimmed}`);
  };

  const componentMenu = (compId: string, compLabel: string): MenuItem[] => {
    const items: MenuItem[] = [];
    if (activeComp !== compId) items.push({ label: "Activate", icon: "component", run: () => activateComp(compId) });
    items.push({ label: "New Component", icon: "component", run: () => void s.mutate({ op: "execute", id: "component.create", params: { parent: compId } }, "new component") });
    items.push({ label: "Rename", icon: "rename", run: () => setRenamingComp(compId) });
    items.push({ label: "Properties", icon: "measure", run: () => void showComponentProperties(compId) });
    if (snap?.state.bodies.some((b) => (b.component ?? ROOT_COMPONENT) === compId)) items.push({ label: "Physical Material…", icon: "material", tip: "what the component's own bodies are made of", run: () => s.openDialog(newMaterialDialog([], compId)) });
    // A linked import (decision 56): Update Links… from a Changed or Missing one, Relink… and Break Link from any.
    const link = linkOf.get(compId);
    if (link) {
      items.push("sep");
      if (link.badge === "changed" || link.badge === "missing") items.push({ label: "Update Links…", icon: "import", tip: "the linked files with their state; the changed ones ticked", run: () => openUpdateLinks(link.badge === "changed" ? [link.step] : undefined) });
      items.push({ label: "Relink…", icon: "import", tip: "pick the file's new place (or another file): matched as an update is", run: () => void relinkLink(link) });
      items.push({ label: "Break Link", tip: "keep the bodies, faces and every reference, no longer read again", run: () => void breakLink(link) });
      items.push("sep");
    }
    if (hasRigid(compId)) items.push({ label: "Unlock Contents", icon: "rigid_group", tip: "release every rigid joint among its parts", run: () => void unlock(compId) });
    if (jointRows.some((j) => j.component === compId && j.state === "open")) items.push({ label: "Solve Joints", icon: "compute", run: () => void solveJoints(compId) });
    if (allOccurrences.some((o) => o.parent === compId)) items.push({ label: "Capture Position…", icon: "capture", tip: "keep where its parts stand, to come back to", run: () => s.openDialog(newCapturePosition(compId, snap!)) });
    if (compId !== ROOT_COMPONENT) {
      items.push({ label: "Delete", icon: "delete", run: () => void deleteComponent(compId, compLabel) });
    }
    return items;
  };

  const bodyMenu = (bodyName: string, ownerComp: string): MenuItem[] => {
    const items: MenuItem[] = [
      { label: "Create Component from Body", icon: "component", run: () => void s.mutate({ op: "execute", id: "component.from_bodies", params: { bodies: [bodyName] } }, `create component from ${bodyName}`) },
    ];
    const dests: { id: string; name: string }[] = [{ id: ROOT_COMPONENT, name: rootLabel }, ...allComponents.map((c) => ({ id: c.id, name: c.name }))].filter((d) => d.id !== ownerComp);
    for (const d of dests) {
      items.push({ label: `Move to ${d.name}`, icon: "component", run: () => void s.mutate({ op: "execute", id: "component.move_bodies", params: { bodies: [bodyName], component: d.id } }, `move ${bodyName} to ${d.name}`) });
    }
    // Remove (upstream context_menu.rs 1795): a step that takes the body, or every selected body when this row is one of
    // them, out of the design from here on in the history.
    const picked = selection.flatMap((x) => (x.kind === "body" ? [x.body] : []));
    const bodies = picked.includes(bodyName) ? [...new Set(picked)] : [bodyName];
    items.push({ label: "Move/Copy…", icon: "move", run: () => s.openDialog(newMoveBodies(bodies)) });
    items.push({ label: "Mirror…", icon: "mirror", run: () => s.openDialog(newMirrorBodies(bodies)) });
    items.push({ label: "Physical Material…", icon: "material", tip: "what they are made of, for the mass and the look", run: () => s.openDialog(newMaterialDialog(bodies.map((body) => ({ kind: "body", body })))) });
    items.push({ label: "Include in Mass", icon: "measure", tip: "leave them out of the mass, or count them again", run: () => void toggleInMass(bodies) });
    items.push({ label: "Remove", icon: "delete", run: () => void s.mutate({ op: "execute", id: "solid.remove", params: { bodies } }, `remove ${bodies.join(", ")}`) });
    return items;
  };

  const featureMenu = (stepId: string, ownerComp: string): MenuItem[] => {
    const dests: { id: string; name: string }[] = [{ id: ROOT_COMPONENT, name: rootLabel }, ...allComponents.map((c) => ({ id: c.id, name: c.name }))].filter((d) => d.id !== ownerComp);
    const picked = selection.flatMap((x) => (x.kind === "sketch" || isStepSel(x) ? [x.step] : []));
    const targets = picked.includes(stepId) ? [...new Set(picked)] : [stepId];
    // The feature's own menu, but for a construction plane, which has one (planeActions.ts).
    const f = snap && !allDatums.some((p) => p.id === stepId) ? featureList(snap).find((x) => x.step === stepId) : undefined;
    const move = dests.map((d): MenuItem => ({
      label: `Move to ${d.name}`,
      icon: "component",
      run: () => void s.mutate({ op: "execute", id: "component.move_features", params: { features: targets, component: d.id } }, `move ${targets.length === 1 ? "feature" : `${targets.length} features`} to ${d.name}`),
    }));
    return f ? [...featureMenuItems(f, targets.length === 1), ...(move.length ? ["sep" as const, ...move] : [])] : move;
  };

  const rows: ReactNode[] = [];
  const renderOriginChildren = (keyBase: string, d: number, dim: boolean): void => {
    // The origin and its axes select, and Project takes them while it is on (browser.rs, sketch_tools.rs ModelRef).
    // A constraint tool picking takes an axis too (tools.ts axisBrowserPick).
    const take = (x: Sel) => (e: React.MouseEvent) => void referenceBrowserPick(x).then((taken) => taken || (x.kind === "axis" && axisBrowserPick(x.name))).then((taken) => taken || click(x)(e));
    rows.push(<Row key={`${keyBase}o`} depth={d} icon="point" label="O" dim={dim} selected={isSel({ kind: "origin" })} onClick={take({ kind: "origin" })} />);
    for (const a of ["X", "Y", "Z"] as const) {
      rows.push(<Row key={`${keyBase}${a}`} depth={d} icon="axis" label={a} dim={dim} selected={isSel({ kind: "axis", name: a })} onClick={take({ kind: "axis", name: a })} />);
    }
    for (const p of ["XY", "XZ", "YZ"] as PlaneName[]) {
      rows.push(
        <Row key={`${keyBase}${p}`}
          depth={d}
          icon="plane"
          label={p}
          dim={dim}
          selected={isSel({ kind: "plane", name: p })}
          onClick={(e) => {
            // A plane click feeds an open Create Sketch dialog (browser.rs:1562-1576), else selects it.
            const dlg = useStore.getState().dialog;
            if (dlg?.kind === "createSketch") void createSketchOn(p);
            else if (dlg?.kind === "redefine" || (dlg?.kind === "insertSvg" && !useStore.getState().snapshot?.state.activeSketch)) useStore.getState().patchDialog({ plane: p, planeLabel: `${p} plane` });
            else if (planeRowPick({ kind: "plane", name: p })) return;
            else void referenceBrowserPick({ kind: "plane", name: p }).then((taken) => taken || click({ kind: "plane", name: p })(e));
          }}
        />,
      );
    }
  };

  const visited = new Set<string>();
  const renderComponent = (compId: string, compLabel: string, depth: number): void => {
    if (visited.has(compId)) return;
    visited.add(compId);
    const isRoot = compId === ROOT_COMPONENT;
    const keyPrefix = isRoot ? "" : `c-${compId}-`;
    const foldKey = isRoot ? ROOT_COMPONENT : `comp-${compId}`;
    const expanded = isOpen(foldKey, true);
    const compSel: Sel = { kind: "component", id: compId };
    const link = isRoot ? undefined : linkOf.get(compId);

    rows.push(
      <Row
        key={foldKey}
        depth={depth}
        icon="component"
        label={compLabel}
        radio={{ active: activeComp === compId, onActivate: () => activateComp(compId) }}
        open={expanded}
        onFold={() => fold(foldKey, true)}
        selected={!isRoot && isSel(compSel)}
        {...(link ? { title: `linked to ${link.file}: ${link.reason ?? BADGE_TIP[link.badge]}`, badges: <span className={`badge link ${link.badge}`} title={link.reason ?? BADGE_TIP[link.badge]} aria-label={`link ${BADGE_TEXT[link.badge]}`}>{BADGE_TEXT[link.badge]}</span> } : {})}
        onClick={isRoot ? () => s.select(null) : click(compSel)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!isRoot && !isSel(compSel)) s.select(compSel);
          setMenu({ x: e.clientX, y: e.clientY, items: componentMenu(compId, compLabel) });
        }}
        {...(renamingComp === compId
          ? {
              editor: (
                <RenameField
                  name={compLabel}
                  ariaLabel="Component name"
                  done={(next) => {
                    setRenamingComp(null);
                    if (next !== null && next.trim() !== compLabel) renameComp(compId, next);
                  }}
                />
              ),
            }
          : {})}
      />,
    );
    if (!expanded) return;

    if (isRoot) {
      rows.push(<Row key="settings" depth={depth + 1} icon="settings" label="Document Settings" open={isOpen("settings")} onFold={() => fold("settings")} />);
      if (isOpen("settings")) {
        rows.push(
          <Row
            key="units"
            depth={depth + 2}
            icon="settings"
            label="Units: mm"
            unported={SHOW_UNPORTED}
            title={SHOW_UNPORTED ? unported().otherUnits : "Design units: millimetres"}
            {...(SHOW_UNPORTED ? { onClick: () => s.say(unported().otherUnits) } : {})}
          />,
        );
      }
      rows.push(<Row key="views" depth={depth + 1} icon="folder" label="Named Views" open={isOpen("views")} onFold={() => fold("views")} />);
      if (isOpen("views")) {
        const view = (name: string, i: number) => (
          <Row key={`view-${name}`}
            depth={depth + 2}
            icon={name === "Home" ? "home" : `view_${name.toLowerCase()}`}
            label={name}
            title="Double-click to restore the view"
            onDoubleClick={() => camera.animateTo(i === 6 ? designHome(camera.get()) : designView(camera.get(), i))}
          />
        );
        rows.push(view("Top", 4), view("Front", 0), view("Right", 3), view("Home", 6));
      }
      rows.push(
        <Row key="origin" depth={depth + 1} icon="origin" label="Origin" open={isOpen("origin")} onFold={() => fold("origin")} eye={{ on: showOrigin, toggle: () => s.setShowOrigin(!showOrigin) }} />,
      );
      if (isOpen("origin")) renderOriginChildren("", depth + 2, !showOrigin);
    } else {
      const originKey = `${keyPrefix}origin`;
      rows.push(<Row key={originKey} depth={depth + 1} icon="origin" label="Origin" open={isOpen(originKey)} onFold={() => fold(originKey)} />);
      if (isOpen(originKey)) renderOriginChildren(`${originKey}-`, depth + 2, false);
      const placements = allOccurrences.filter((o) => o.component === compId);
      const placementsKey = `${keyPrefix}placements`;
      if (placements.length) {
        rows.push(<Row key={placementsKey} depth={depth + 1} icon="folder" label="Placements" open={isOpen(placementsKey, true)} onFold={() => fold(placementsKey, true)} />);
        if (isOpen(placementsKey, true)) {
          const activePath = snap?.state.activePath ?? [];
          for (const o of placements) {
            // Its row stands for each place it has: with several, a click takes the active one, else the first.
            const paths = pathsOfOccurrence(o), path = paths.find((q) => q.join("/") === activePath.join("/")) ?? paths[0];
            const sel: Sel | null = path ? { kind: "occurrence", path } : null;
            rows.push(
              <Row key={`occ-${o.id}`}
                depth={depth + 2}
                icon="component"
                label={o.name}
                title={`${o.name}: placed in ${o.parent === ROOT_COMPONENT ? rootLabel : (allComponents.find((c) => c.id === o.parent)?.name ?? o.parent)}${o.grounded ? ", grounded" : ""}`}
                selected={selection.some((x) => x.kind === "occurrence" && x.path.at(-1) === o.id)}
                lit={activePath.at(-1) === o.id}
                {...(sel ? { onClick: (e: React.MouseEvent) => (takeJointPick(sel) ? undefined : click(sel)(e)), onHover: (on: boolean) => s.setHover(on ? sel : null) } : {})}
                badges={o.grounded ? <span className="badge" title="Grounded" aria-label="grounded"><Pin /></span> : undefined}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (sel && !isSel(sel)) s.select(sel);
                  setMenu({ x: e.clientX, y: e.clientY, items: occurrenceMenuItems(o) });
                }}
              />,
            );
          }
        }
      }
    }

    const joints = jointRows.filter((j) => j.component === compId && snap?.state.joints?.some((x) => x.id === j.joint)), jointsKey = `${keyPrefix}joints`;
    if (joints.length) {
      const off = joints.filter((j) => j.state !== "holds").length, ids = joints.map((j) => j.joint);
      rows.push(<Row key={jointsKey} depth={depth + 1} icon="folder" label={off ? `Joints (${off} not holding)` : "Joints"} open={isOpen(jointsKey, true)} onFold={() => fold(jointsKey, true)} eye={{ on: ids.some((id) => !hiddenJoints.has(id)), toggle: () => toggleJoints(ids) }} />);
      if (isOpen(jointsKey, true)) {
        for (const j of joints) {
          const sel: Sel = { kind: "joint", id: j.joint }, why = `${j.state}: ${j.why ?? ""}`;
          rows.push(
            <Row key={`joint-${j.joint}`}
              depth={depth + 2}
              icon="joint"
              label={snap?.state.joints?.find((x) => x.id === j.joint)?.name ?? j.name}
              title={jointTitle(j)}
              eye={{ on: !hiddenJoints.has(j.joint), toggle: () => toggleJoints([j.joint]) }}
              dim={hiddenJoints.has(j.joint)}
              selected={isSel(sel)}
              onClick={click(sel)}
              onDoubleClick={() => (useStore.getState().dialog ? undefined : void editJoint(j.joint))}
              onHover={(on) => s.setHover(on ? sel : null)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!isSel(sel)) s.select(sel);
                setMenu({ x: e.clientX, y: e.clientY, items: jointMenuItems(j) });
              }}
              badges={j.state === "holds" ? undefined : <span className="badge warn" title={why} aria-label={why}>!</span>}
              {...(renamingJoint === j.joint ? { editor: <RenameField name={j.name} ariaLabel="Joint name" done={(name) => { useJoints.setState({ renaming: null }); if (name !== null) void renameJoint(j.joint, name); }} /> } : {})}
            />,
          );
        }
      }
    }
    const positions = positionRows.filter((p) => p.component === compId && snap?.state.positions?.some((x) => x.component === compId && x.name === p.name)), positionsKey = `${keyPrefix}positions`;
    if (positions.length) {
      rows.push(<Row key={positionsKey} depth={depth + 1} icon="folder" label="Positions" open={isOpen(positionsKey, true)} onFold={() => fold(positionsKey, true)} />);
      if (isOpen(positionsKey, true)) {
        for (const p of positions) {
          const why = `no longer fits: ${p.why.join("; ")}`;
          rows.push(
            <Row key={`pos-${p.name}`}
              depth={depth + 2}
              icon="capture"
              label={p.name}
              lit={p.stands}
              title={p.status === "stale" ? why : p.stands ? "the parts stand in it" : "double-click to put the parts there"}
              onDoubleClick={() => (useStore.getState().dialog ? undefined : void applyPosition(p))}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, items: positionMenuItems(p) });
              }}
              badges={p.status === "stale" ? <span className="badge warn" title={why} aria-label={why}>!</span> : undefined}
            />,
          );
        }
      }
    }

    // Each body once: a component placed more than once lists each place (BodyView.placement).
    const bodies = allBodies.filter((b) => b.placement === undefined && (b.component ?? ROOT_COMPONENT) === compId);
    const bodiesKey = `${keyPrefix}bodies`;
    if (bodies.length) {
      rows.push(<Row key={bodiesKey} depth={depth + 1} icon="folder" label="Bodies" open={isOpen(bodiesKey, true)} onFold={() => fold(bodiesKey, true)} />);
      if (isOpen(bodiesKey, true)) {
        for (const b of bodies) {
          const sel: Sel = { kind: "body", body: b.name };
          const lit = selection.some((x) => (x.kind === "face" || x.kind === "edge") && x.body === b.name);
          rows.push(
            <Row key={`body-${b.name}`}
              depth={depth + 2}
              icon="body"
              label={b.name}
              eye={{ on: !hidden.has(b.name), toggle: () => s.toggleBody(b.name) }}
              dim={hidden.has(b.name)}
              selected={isSel(sel)}
              lit={lit}
              onClick={click(sel)}
              onHover={(on) => s.setHover(on ? sel : null)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!isSel(sel)) s.select(sel);
                setMenu({ x: e.clientX, y: e.clientY, items: bodyMenu(b.name, compId) });
              }}
            />,
          );
        }
      }
    }

    const sketches = allSketches.filter((k) => (k.component ?? ROOT_COMPONENT) === compId);
    const sketchesKey = `${keyPrefix}sketches`;
    if (sketches.length) {
      rows.push(<Row key={sketchesKey} depth={depth + 1} icon="folder" label="Sketches" open={isOpen(sketchesKey, true)} onFold={() => fold(sketchesKey, true)} />);
      if (isOpen(sketchesKey, true)) {
        sketches.forEach((k, i) => {
          const editing = snap?.state.activeSketch === k.stepId;
          const sel: Sel = { kind: "sketch", step: k.stepId };
          rows.push(
            <Row key={`sk-${k.stepId}`}
              depth={depth + 2}
              icon="sketch"
              label={`${sketchLabelMap.get(k.stepId) ?? `Sketch${i + 1}`}${editing ? "  (editing)" : ""}`}
              editing={editing}
              selected={editing || isSel(sel)}
              onClick={click(sel)}
              onDoubleClick={() => (editing ? undefined : void editFeature(k.stepId))}
              onContextMenu={(e) => {
                const items = featureMenu(k.stepId, compId);
                if (!items.length) return;
                e.preventDefault();
                if (!isSel(sel)) s.select(sel);
                setMenu({ x: e.clientX, y: e.clientY, items });
              }}
            />,
          );
        });
      }
    }

    // Construction (browser.rs): the component's construction planes, axes and points, each with an eye.
    const planes = allDatums.filter((p) => (p.component ?? ROOT_COMPONENT) === compId);
    const planesKey = `${keyPrefix}construction`;
    if (planes.length) {
      rows.push(<Row key={planesKey} depth={depth + 1} icon="folder" label="Construction" open={isOpen(planesKey, true)} onFold={() => fold(planesKey, true)} />);
      if (isOpen(planesKey, true)) {
        for (const p of planes) {
          const sel = datumSel(p);
          rows.push(
            <Row key={`cp-${p.id}`}
              depth={depth + 2}
              icon={commandIcon(allSteps.get(p.id)) ?? p.kind}
              label={p.name}
              title="Double-click to edit"
              eye={{ on: !hiddenPlanes.has(p.id), toggle: () => s.togglePlane(p.id) }}
              dim={hiddenPlanes.has(p.id)}
              selected={isSel(sel)}
              onClick={(e) => {
                const dlg = useStore.getState().dialog;
                if (p.kind !== "plane") click(sel)(e);
                else if (dlg?.kind === "createSketch") void createSketchOn(p.id, p.name);
                else if (dlg?.kind === "redefine" || (dlg?.kind === "insertSvg" && !useStore.getState().snapshot?.state.activeSketch)) s.patchDialog({ plane: p.id, planeLabel: p.name });
                else click(sel)(e);
              }}
              onDoubleClick={() => (useStore.getState().dialog ? undefined : void editFeature(p.id))}
              onHover={(on) => s.setHover(on ? sel : null)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!isSel(sel)) s.select(sel);
                const move = featureMenu(p.id, compId);
                setMenu({ x: e.clientX, y: e.clientY, items: [...datumMenuItems(p.id), ...(move.length ? ["sep" as const, ...move] : [])] });
              }}
              {...(renamingDatum === p.id ? { editor: <RenameField name={p.name} ariaLabel={`${p.kind === "plane" ? "Plane" : p.kind === "axis" ? "Axis" : "Point"} name`} done={(name) => { useDatumRename.setState({ id: null }); if (name !== null) void renameDatum(p.id, name); }} /> } : {})}
            />,
          );
        }
      }
    }

    const canvases = allCanvases.filter((c) => (c.component ?? ROOT_COMPONENT) === compId);
    const canvasesKey = `${keyPrefix}canvases`;
    if (canvases.length) {
      rows.push(<Row key={canvasesKey} depth={depth + 1} icon="folder" label="Canvases" open={isOpen(canvasesKey, true)} onFold={() => fold(canvasesKey, true)} />);
      if (isOpen(canvasesKey, true)) {
        for (const c of canvases) {
          const sel: Sel = { kind: "canvas", id: c.id };
          const gone = missing.has(c.asset) ? "its image is not in the file: open the design with its image, or insert it again" : c.anchor && !c.anchored ? "the sketch points its frame follows are gone: it stays where its own placement puts it" : null;
          rows.push(
            <Row key={`cv-${c.id}`}
              depth={depth + 2}
              icon="canvas"
              label={c.name}
              title={gone ?? (c.locked ? "locked" : c.anchor ? "follows a frame in a sketch" : "double-click to edit")}
              eye={{ on: c.visible, toggle: () => void setCanvasVisible(c.id, !c.visible) }}
              dim={!c.visible}
              selected={isSel(sel)}
              onClick={click(sel)}
              onDoubleClick={() => editCanvas(c.id)}
              onHover={(on) => s.setHover(on ? sel : null)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!isSel(sel)) s.select(sel);
                setMenu({ x: e.clientX, y: e.clientY, items: canvasMenuItems(c) });
              }}
              badges={
                <>
                  {c.locked && <span className="badge" title="locked" aria-label="locked"><Padlock /></span>}
                  {gone && <span className="badge warn" title={gone} aria-label={gone}>!</span>}
                </>
              }
              {...(renaming === c.id ? { editor: <RenameField name={c.name} done={(name) => { useCanvasRename.setState({ id: null }); if (name !== null) void renameCanvas(c.id, name); }} /> } : {})}
            />,
          );
        }
      }
    }
    if (isRoot)
      for (const r of analysisRows(snap?.state, isOpen("analysis", true), renamingSection))
        rows.push(
          <Row key={r.key}
            depth={depth + (r.deeper ? 2 : 1)}
            icon={r.icon}
            label={r.label}
            dim={r.dim}
            {...(r.title ? { title: r.title } : {})}
            {...(r.eye ? { eye: r.eye } : {})}
            {...(r.deeper ? {} : { open: isOpen("analysis", true), onFold: () => fold("analysis", true) })}
            {...(r.edit ? { onDoubleClick: r.edit } : {})}
            selected={isRow(pickedSection, r.row)}
            onClick={() => pickSectionRow(r.row)}
            onContextMenu={(e) => {
              e.preventDefault();
              pickSectionRow(r.row);
              setMenu({ x: e.clientX, y: e.clientY, items: r.items() });
            }}
            {...(r.renamed ? { editor: <RenameField name={r.label} ariaLabel="Section name" done={r.renamed} /> } : {})}
          />,
        );
    // Requirements (docs/plans/2026-12-16-clearance-requirements.md): design-level, each with its status, checked on
    // every change; a click shows it in the view, the menu removes it (with why, when it is not met).
    if (isRoot) {
      const requirements = snap?.state.requirement_rows ?? [];
      if (requirements.length) {
        const unmet = requirements.filter((r) => isUnmet(r.status)).length;
        rows.push(<Row key="requirements" depth={depth + 1} icon="folder" label={unmet ? `Requirements (${unmet} not met)` : "Requirements"} open={isOpen("requirements")} onFold={() => fold("requirements")} />);
        if (isOpen("requirements")) {
          for (const r of requirements) {
            rows.push(
              <Row key={`rq-${r.step}`}
                depth={depth + 2}
                icon="interference"
                label={r.prose}
                title={requirementTitle(r)}
                dim={r.status === "inert"}
                onClick={() => void focusRequirement(r.step)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, items: [{ label: "Show", icon: "interference", run: () => void focusRequirement(r.step) }, "sep", { label: "Remove Requirement", icon: "delete", run: () => void removeRequirement(r) }] });
                }}
                badges={<span className={`badge req ${r.status}`} title={statusText(r.status)} aria-label={statusText(r.status)}>{r.status === "pass" ? "✓" : r.status === "inert" ? "–" : "!"}</span>}
              />,
            );
          }
        }
      }
    }

    const features = allFeatures.filter((f) => (f.component ?? ROOT_COMPONENT) === compId);
    const featuresKey = `${keyPrefix}features`;
    if (features.length) rows.push(<Row key={featuresKey} depth={depth + 1} icon="folder" label="Features" open={isOpen(featuresKey)} onFold={() => fold(featuresKey)} />);
    if (features.length && isOpen(featuresKey)) {
      for (const f of features) {
        const sel: Sel = { kind: "feature", step: f.step };
        rows.push(
          <Row key={`f-${f.step}`}
            depth={depth + 2}
            icon={f.icon}
            label={f.name}
            selected={isSel(sel) || inField.has(f.step)}
            onClick={click(sel)}
            onDoubleClick={() => void editFeature(f.step)}
            onContextMenu={(e) => {
              const items = featureMenu(f.step, compId);
              if (!items.length) return;
              e.preventDefault();
              if (!isSel(sel)) s.select(sel);
              setMenu({ x: e.clientX, y: e.clientY, items });
            }}
          />,
        );
      }
    }

    for (const child of childrenByParent.get(compId) ?? []) {
      renderComponent(child.id, child.name, depth + 1);
    }
  };

  renderComponent(ROOT_COMPONENT, rootLabel, 0);
  return (
    <div className="browser">
      <div className="head">BROWSER</div>
      <div className="rows">{rows}</div>
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}

function Padlock() {
  return (
    <svg width="11" height="12" viewBox="0 0 11 12" aria-hidden="true">
      <rect x="1.5" y="5.5" width="8" height="6" rx="1" fill="var(--text_dim)" />
      <path d="M3 5.5 V3.8 a2.5 2.5 0 0 1 5 0 V5.5" fill="none" stroke="var(--text_dim)" strokeWidth="1.2" />
    </svg>
  );
}

function Pin() {
  return (
    <svg width="11" height="12" viewBox="0 0 11 12" aria-hidden="true">
      <path d="M3.5 1.5 h4 l-.7 3.5 1.7 1.5 v1 h-2.5 v3.5 l-.5 1 -.5 -1 v-3.5 h-2.5 v-1 l1.7 -1.5 z" fill="var(--text_dim)" />
    </svg>
  );
}

/** A canvas row's name being renamed (F2, Rename): Enter or leaving the field renames, Esc keeps the name. */
function RenameField({ name, done, ariaLabel = "Canvas name" }: { name: string; done: (name: string | null) => void; ariaLabel?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const end = (v: string | null) => {
    if (finished.current) return;
    finished.current = true;
    done(v);
  };
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <Input unstyled
      ref={ref}
      className="rename"
      aria-label={ariaLabel}
      defaultValue={name}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") end(e.currentTarget.value);
        else if (e.key === "Escape") end(null);
      }}
      onBlur={(e) => end(e.currentTarget.value)}
    />
  );
}

/** Edit Feature (lib.rs edit_feature): the open sketch's own item does nothing, as it is being edited already
 *  (edit_sketch); any other feature finishes the open sketch first (finish_sketch_for_edit), as starting Extrude does,
 *  so the edit is not made inside it and Cancel Sketch keeps its way back. */
/** The profiles an extrude or emboss step builds, as its dialog lists them, and the default rule's regions when it names
 *  none (only such a step is sent back as the default). */
function stepProfiles(params: { readonly params: Record<string, unknown>; readonly picks?: readonly unknown[] }): { profiles: ProfilePick[]; defaults: ProfilePick[] | undefined } {
  const s = useStore.getState();
  const p = params.params;
  const sketch = s.snapshot?.sketches.find((k) => k.stepId === String(p["sketch"]));
  // The profiles it builds: the regions its index or point picks recorded, its {curves} and {point} picks, the default
  // rule's regions on the sketch as it stands (loops inside are holes), or every profile of its sketch ("all"). An index
  // is read in the current order only for a step that recorded none. A pick that names a region now is shown as that
  // region's own pick, so the region lights; one that names none is kept as it is.
  const named = params.picks ? [...params.picks] : Array.isArray(p["profiles"]) ? (p["profiles"] as unknown[]) : null;
  const regions = sketch?.profiles ?? [];
  const listed = (named ?? regions.map((_, i) => i)).flatMap((x): ProfilePick[] => {
    if (typeof x === "number") return regions[x] ? [regions[x].pick] : [];
    const curves = (x as { curves?: unknown }).curves, point = (x as { point?: unknown }).point;
    if (Array.isArray(curves)) {
      const hit = profileByCurves(regions.map((r) => r.curves), curves.map(String));
      return ["index" in hit ? regions[hit.index]!.pick : { curves: curves.map(String) }];
    }
    if (Array.isArray(point) && point.length === 2) {
      const at: Vec2 = [Number(point[0]), Number(point[1])], i = profileAtPoint(regions, at);
      return [i >= 0 ? regions[i]!.pick : { point: at }];
    }
    return [];
  });
  const defaults = s.snapshot && p["profiles"] === undefined ? defaultRegions(s.snapshot, String(p["sketch"])) : undefined;
  return { profiles: !named && defaults ? defaults : listed, defaults };
}

/** A plane's browser row clicked while Split Body is open goes into its tool, with a modifier beside the planes there (a
 *  body's row goes by pickBody); whether it did. */
function splitRowPick(x: Sel, add: boolean): boolean {
  const d = useStore.getState().dialog;
  return d?.kind === "splitBody" && x.kind !== "body" && splitPick(d, x, add);
}

/** A browser row clicked while a construction plane's, axis's or point's dialog is open, or a pattern takes a direction or its axis, or a
 *  mirror its plane, goes into the active input; whether it did. */
function planeRowPick(x: Sel): boolean {
  const s = useStore.getState();
  if (mirrorPlanePick(x)) return true;
  if (picksLine(s.dialog) && (x.kind === "axis" || x.kind === "caxis" || x.kind === "feature") && s.snapshot) {
    const line = linePick(s.dialog, x, s.snapshot, s.meshes);
    if (line) s.patchDialog(line as Partial<Dialog>);
    if (line || x.kind === "axis") return true;
  }
  if (s.dialog?.kind === "section" && (x.kind === "plane" || x.kind === "cplane")) return pickSectionBase(x), true;
  if (!isPlaneDialog(s.dialog)) return false;
  // What is being edited is nothing to build it from.
  const patch = isStepSel(x) && x.step === s.dialog.editing ? null : planeDialogPatch(s.dialog, x);
  if (patch && "refused" in patch) s.say(patch.refused as string, true);
  else if (patch) s.patchDialog(patch);
  return true;
}

export async function editFeature(step: string): Promise<void> {
  let s = useStore.getState();
  const open = s.snapshot?.state.activeSketch ?? null;
  if (step === open) return;
  const found = s.snapshot?.steps.find((x) => x.stepId === step);
  if (!found) return;
  if (open !== null) {
    if (!(await finishSketch())) return;
    s = useStore.getState();
  }
  const params = s.snapshot?.steps.find((x) => x.stepId === step);
  if (!params) return;
  // Edit Sketch (upstream edit_sketch): the finished sketch opens again; Finish Sketch rebuilds what is built on it. The
  // view turns to it and comes back when it ends as Preferences say, as for a new sketch (lib.rs look_at_opened_sketch).
  if (params.command === "sketch.create") {
    const r = await s.mutate({ op: "execute", id: "sketch.edit", params: { sketch: step } }, `edit ${step}`);
    if (r.ok && useStore.getState().snapshot?.state.activeSketch === step) lookAtOpenedSketch(step);
    return;
  }
  if (params.command === "solid.engrave") {
    const p = params.params;
    s.openDialog({ kind: "engrave", sketch: String(p["sketch"]), ...engraveFields(p), editing: step });
    return;
  }
  if (params.command === "solid.pipe" || params.command === "solid.sweep") {
    // The path as later cuts left it (foldedSteps), each entry by its sketch; curves its sketch no longer has are left
    // out, to be picked again (upstream dialogs.rs:14845-14849).
    const p = params.params;
    const home = String(p["path_sketch"]);
    const entries: unknown[] = Array.isArray(p["path"]) ? p["path"] : typeof p["path"] === "string" ? [p["path"]] : [];
    const has = (sketch: string, curve: string) => {
      const k = s.snapshot?.sketches.find((x) => x.stepId === sketch);
      return Boolean(k && (k.curves.some((c) => c.id === curve) || (k.wires ?? []).some((w) => w.id === curve)));
    };
    const path = entries.flatMap((e) => {
      const pick = typeof e === "string" ? { sketch: home, curve: e } : typeof e === "object" && e !== null ? { sketch: String((e as Record<string, unknown>)["sketch"]), curve: String((e as Record<string, unknown>)["curve"]) } : null;
      return pick && has(pick.sketch, pick.curve) ? [pick] : [];
    });
    const op = p["operation"];
    const operation: { operation?: "join" | "cut" | "intersect" } = op === "join" || op === "cut" || op === "intersect" ? { operation: op } : {};
    // Target bodies by the names they hold now, as Edit Extrude lists them, so a renamed target is still lit and listed.
    const targets = Array.isArray(p["targets"]) ? { targets: [...(params.bodyNames?.targets ?? p["targets"].map(String))] } : {};
    const features = stepPicks(p, "target_features", s.snapshot);
    if (params.command === "solid.pipe") {
      const num = (v: unknown) => (typeof v === "number" ? `${v} mm` : "");
      s.openDialog({ kind: "pipe", path, diameter: num(p["diameter"]), hollow: typeof p["wall"] === "number", wall: num(p["wall"]), ...operation, ...targets, ...features, editing: step });
      return;
    }
    const { profiles, defaults } = stepProfiles(params);
    const o = p["orientation"];
    const direction = Array.isArray(o) && o.length === 3 && o.every((v) => typeof v === "number") ? (o as [number, number, number]) : undefined;
    s.openDialog({
      kind: "sweep",
      sketch: String(p["sketch"]),
      profiles,
      ...(defaults ? { defaults } : {}),
      ...(p["profiles"] === "all" ? { all: true as const } : {}),
      path,
      orientation: direction ? "direction" : o === "parallel" ? "parallel" : "perpendicular",
      ...(direction ? { direction } : {}),
      twist: fieldText(p["twist"], "deg"),
      ...operation,
      ...targets,
      ...features,
      editing: step,
    });
    return;
  }
  if (params.command === "solid.rib" || params.command === "solid.web") {
    const curves = new Set(s.snapshot?.sketches.find((k) => k.stepId === params.params["sketch"])?.curves.map((c) => c.id));
    s.openDialog(ribDialogFromParams(params.command, step, params.params, (x) => curves.has(x.curve)));
    return;
  }
  if (params.command === "solid.coil") {
    s.openDialog(coilDialogFromParams(step, params.params, Array.isArray(params.params["targets"]) ? (params.bodyNames?.targets ?? params.params["targets"].map(String)) : undefined, typeof params.params["sketch"] === "string" ? stepProfiles(params) : undefined, s.snapshot));
    return;
  }
  if (isPrimitive(params.command)) {
    s.openDialog(primitiveDialogFromParams(params.command, step, params.params, Array.isArray(params.params["targets"]) ? (params.bodyNames?.targets ?? params.params["targets"].map(String)) : undefined));
    return;
  }
  if (params.command === "solid.thread") {
    s.openDialog(threadDialogFromParams(step, params.params));
    return;
  }
  if (params.command === "solid.split_body") {
    s.openDialog(splitBodyFromParams(step, params.params, params, s.snapshot));
    return;
  }
  if (params.command === "solid.shell") {
    s.openDialog(shellDialogFromParams(step, params.params, params));
    return;
  }
  if (isPlaneCommand(params.command)) {
    s.openDialog(editPlaneDialog(step, params.command, params.params, s.snapshot));
    return;
  }
  if (isDatumCommand(params.command)) {
    s.openDialog(editDatumDialog(step, params.command, params.params, s.snapshot));
    return;
  }
  if (params.command === "solid.hole") {
    s.openDialog(holeDialogFromParams(step, params.params));
    return;
  }
  if (params.command === "solid.emboss") {
    const p = params.params;
    const { profiles, defaults } = stepProfiles(params);
    s.openDialog({
      kind: "emboss",
      sketch: String(p["sketch"]),
      profiles,
      ...embossFields(p),
      editing: step,
      ...(defaults ? { defaults } : {}),
      ...(p["profiles"] === "all" ? { all: true as const } : {}),
    });
    return;
  }
  if (params.command === "solid.extrude") {
    const p = params.params;
    const { profiles, defaults } = stepProfiles(params);
    s.openDialog({
      kind: "extrude",
      sketch: String(p["sketch"]),
      profiles,
      // A stored expression shows as typed (fieldText), a number with its unit.
      distance: fieldText(p["distance"], "mm", "10 mm"),
      direction: extrudeDirection(p),
      reverse: p["direction"] === "negative",
      ...extrudeExtentFields(p),
      editing: step,
      ...(p["operation"] === "join" || p["operation"] === "cut" || p["operation"] === "intersect" ? { operation: p["operation"] } : {}),
      ...(Array.isArray(p["targets"]) ? { targets: [...(params.bodyNames?.targets ?? (p["targets"] as unknown[]).map(String))] } : {}),
      ...stepPicks(p, "target_features", s.snapshot),
      // Only a default extrude (one that names no profiles) is sent back as the default: explicit picks and "all" go back
      // as they are, so a distance edit never turns them into the default rule.
      ...(defaults ? { defaults } : {}),
      // "all" goes back as "all" until the selection is changed (calls.ts extrudeCall).
      ...(p["profiles"] === "all" ? { all: true as const } : {}),
    });
    return;
  }
  if (isFullRound(params.command, params.params)) {
    // Its faces as a shell's: by what the step names, found on the body by what a rebind answering one names.
    const faces = shellDialogFromParams(step, params.params, params).faces.map((f) => ({ ...f, body: faceOwner(s.snapshot, f.match ?? f.ref)?.name ?? "" }));
    s.openDialog({ kind: "fillet", type: "full_round", edges: [], radius: "2 mm", faces, editing: step });
    return;
  }
  if (params.command === "solid.fillet" || params.command === "solid.chamfer") {
    const p = params.params;
    const size = params.command === "solid.fillet" ? ({ kind: "fillet", radius: fieldText(p["radius"], "mm") } as const) : ({ kind: "chamfer", ...chamferFields(p) } as const);
    // The edges as the step names them (picks it keeps keep what they mean), labelled with and found on the body by what
    // they mean now: the edge an index pick recorded, or the edge a rebind answering a pick names.
    const meant = params.picks as readonly EdgePick["ref"][] | undefined;
    // An {all: <step>} fillet rounds every edge of its body as it stands when the fillet runs, earlier fillets' edges too
    // (replay.ts solid.fillet), which no list of the extrude's edges names: the dialog shows "All edges" and OK sends
    // {all} back as it is (a rebind answering it stays keyed to it). Clear makes the selection explicit.
    const parsed = parseFilletEdges(p["edges"]);
    if (parsed?.all) {
      s.openDialog({ ...size, edges: [], editing: step, all: parsed.refs[0]!.step });
      return;
    }
    const edges = Array.isArray(p["edges"])
      ? (p["edges"] as EdgePick["ref"][]).map((ref, i): EdgePick => {
          const m = meant?.[i];
          const match = m && JSON.stringify(m) !== JSON.stringify(ref) ? m : undefined;
          return { body: "", index: -1, ref, label: match?.role ?? ref.role ?? `#${ref.index}`, ...(match ? { match } : {}) };
        })
      : [];
    s.openDialog({ ...size, edges, editedEdges: edges, editing: step });
    return;
  }
  if (params.command === "solid.combine") {
    const p = params.params;
    const op = p["operation"] === "cut" || p["operation"] === "intersect" ? p["operation"] : "join";
    const target = params.bodyNames?.target ?? String(p["target"]);
    const tools = [...(params.bodyNames?.tools ?? (Array.isArray(p["tools"]) ? (p["tools"] as unknown[]).map(String) : []))];
    s.openDialog({ kind: "combine", target, tools, ...stepPicks(p, "tool_features", s.snapshot), operation: op, keepTools: p["keep_tools"] === true, active: "tools", editing: step });
    return;
  }
  if (params.command === "solid.move" || params.command === "solid.mirror") {
    const p = params.params;
    const bodies = [...(params.bodyNames?.bodies ?? (Array.isArray(p["bodies"]) ? (p["bodies"] as unknown[]).map(String) : []))];
    const d = params.command === "solid.move" ? moveBodiesFromParams(step, p, bodies, s.snapshot) : mirrorBodiesFromParams(step, p, bodies, s.snapshot?.planes);
    return typeof d === "string" ? s.say(d, true) : s.openDialog(d);
  }
  if (hasPatternDialog(params.command)) {
    const p = params.params;
    return s.openDialog(solidPatternFromParams(params.command, step, p, params.bodyNames?.bodies ?? (Array.isArray(p["bodies"]) ? (p["bodies"] as unknown[]).map(String) : []), params, featurePicks(patternFeatures(p) ?? [], s.snapshot), s.snapshot?.axes));
  }
  // An imported body is its STEP file's as it is (file.insert_step owns its step): nothing to edit but what is built on it.
  if (params.command === "file.import_body" || params.command === "file.insert_step") return s.say("Edit Feature: an imported body is the STEP file's shape; build on its faces, or Insert STEP again for another file", true);
  if (params.command === "file.import_design_body" || params.command === "component.insert_design") return s.say("Edit Feature: a linked design's bodies are made in its own file; change that and use File › Update Links…, or build on its faces here (an agent sets its parameters)", true);
  if (params.command === "solid.remove") return s.say("Edit Feature: Remove has no dialog; Delete it to have the bodies back (an agent amends its bodies)", true);
  if (params.command === "mesh.convert") return s.say("Edit Feature: Convert Mesh has no dialog; Delete it to have the mesh body back (an agent amends its tolerance)", true);
  if (params.command === "file.import_mesh" || params.command === "file.insert_mesh") return s.say("Edit Feature: an imported mesh is its file's, read with the unit and gap it was inserted with; Insert Mesh again for other values (an agent amends the import's units or gap)", true);
  void start(params.command);
}
