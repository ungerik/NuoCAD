// PHYSICAL MATERIAL (ui-egui dialogs_library.rs and material_editor.rs at 0b976da3bc24): the bodies or the component, the
// materials there are, New, Duplicate, Edit and Delete, and what each body weighs with the material shown. The look a
// material gives shows on the bodies as a preview; OK lands one material.assign. Its logic is src/ui/materialDialog.ts.

import { useEffect, useState } from "react";
import { ROOT_COMPONENT } from "../../log/document";
import type { OpCall } from "../../runtime/protocol";
import { Button, Input } from "../components/ui/index.js";
import { assignsNothing, bodiesOf, usedText, cardText, catalogue, DEFAULT_MATERIAL, deleteCall, draftCall, duplicateDraft, editDraft, listBehind, materialCall, materialIntent, newDraft, ownMassCall, shownMaterial, targetBodies, type MaterialDraft, type MaterialState } from "../materialDialog";
import { designNow, useStore } from "../store";
import { guessedText, massAs, massText, useWeights, type WeighedBody, type Weights } from "../weights";
import { Chip, Frame, useApply } from "./Dialogs";

/** Lands `call`; whether it did, with this dialog still open. */
async function land(call: OpCall, intent: string): Promise<boolean> {
  const gen = useStore.getState().dialogGen;
  const r = await useStore.getState().mutate(call, intent);
  return r.ok && useStore.getState().dialogGen === gen;
}

export function MaterialDialog({ d }: { d: MaterialState }) {
  const s = useStore.getState();
  const w = useWeights();
  const design = useStore((x) => designNow(x.snapshot?.state));
  const views = useStore((x) => x.snapshot?.bodies);
  const revision = useStore((x) => x.snapshot?.state.revision ?? 0);
  const component = useStore((x) => (d.component === null ? null : d.component === ROOT_COMPONENT ? (x.snapshot?.state.rootName ?? "the design") : (x.snapshot?.state.components?.find((c) => c.id === d.component)?.name ?? d.component)));
  const on = w ? targetBodies(d, w, (body) => views?.find((b) => b.name === body)?.component ?? ROOT_COMPONENT) : [];
  const material = w ? shownMaterial(d, w, on) : null;
  const call = materialCall(d, material, on);
  const nothing = assignsNothing(material, on);
  useEffect(() => {
    s.requestPreview(typeof call === "string" || nothing ? null : call);
  }, [JSON.stringify(call), nothing, design]);
  const assign = () => {
    if (typeof call === "string" || useStore.getState().busy) return;
    void land(call, materialIntent(material!.name, component ?? on.map((b) => b.name).join(", "), on.length)).then((ok) => ok && s.openDialog(null));
  };
  const applied = useApply(call, assign);
  const ok = nothing && typeof call !== "string" ? { enabled: true, current: true, waiting: false, run: () => s.openDialog(null) } : applied;
  const choose = (name: string) => s.patchDialog({ material: name, replace: null });
  const drop = async () => {
    if (!material || !w) return;
    const used = bodiesOf(w, material.name);
    if (d.replace === null && used.length) return s.patchDialog({ replace: DEFAULT_MATERIAL });
    if (await land(deleteCall(material.name, d.replace), `delete material ${material.name}`)) s.patchDialog({ material: null, replace: null });
    // Refused though no body of now is made of it: one that a later step removed or used up still is.
    else if (d.replace === null && useStore.getState().dialog?.kind === "material") s.patchDialog({ replace: DEFAULT_MATERIAL });
  };
  return (
    <Frame title="PHYSICAL MATERIAL" ok={d.draft || (w && listBehind(d, w, revision)) ? { ...ok, enabled: false } : ok}>
      <span className="lbl">{component !== null ? "Component" : "Bodies"}</span>
      {component !== null ? (
        <span title="the bodies of the component itself, not those of the components inside it">{component}</span>
      ) : (
        <Chip text={d.bodies.length ? d.bodies.join(", ") : "Select"} filled={d.bodies.length > 0} active title="click bodies in the viewport or the browser (click again to remove)" onClear={() => s.patchDialog({ bodies: [], ...(d.material === null ? { replace: null } : {}) })} />
      )}
      <span className="lbl">Material</span>
      <select aria-label="Material" value={material?.name ?? ""} disabled={!w || d.draft !== null} onChange={(e) => choose(e.target.value)}>
        {!material && <option value="">{on.length ? "Different materials" : "Select"}</option>}
        {w && catalogue(w).map(([group, rows]) => (
          <optgroup key={group} label={group}>
            {rows.map((m) => (
              <option key={m.name} value={m.name}>{m.name}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {!d.draft && (
        <>
          {material && (
            <>
              <span className="lbl">Density</span>
              <span>{`${material.density_g_cm3} g/cm³`}</span>
            </>
          )}
          <div className="full material-actions">
            <Act name="New…" title="a material of your own, with its density: this design keeps it" run={() => s.patchDialog({ draft: newDraft(), replace: null })} />
            <Act name="Duplicate…" title="a new material like the one shown" off={!material} run={() => s.patchDialog({ draft: duplicateDraft(material!, w!.materials), replace: null })} />
            <Act name="Edit…" title={material?.user ? "change this material: its bodies follow" : "built-in materials cannot be changed: duplicate one"} off={!material?.user} run={() => s.patchDialog({ draft: editDraft(material!), replace: null })} />
            <Act name="Delete" title={material?.user ? "take this material out of the design" : "built-in materials cannot be deleted"} off={!material?.user} run={() => void drop()} />
          </div>
        </>
      )}
      {d.replace !== null && !d.draft && material && w && (
        <>
          <span className="lbl">Use instead</span>
          <select aria-label="Use instead" title={`what the bodies made of ${material.name} get when it is deleted; press Delete again`} value={d.replace} onChange={(e) => s.patchDialog({ replace: e.target.value })}>
            {w.materials.filter((m) => m.name !== material.name).map((m) => (
              <option key={m.name} value={m.name}>{m.name}</option>
            ))}
          </select>
          <span className="hint full">{`${usedText(bodiesOf(w, material.name), material.name)} Choose what to use instead, then press Delete again.`}</span>
        </>
      )}
      {d.draft && w && <Draft draft={d.draft} w={w} />}
      {!d.draft && cardText(material?.physical_card) && <span className="hint full">{cardText(material?.physical_card)}</span>}
      {!d.draft && on.length === 1 && on[0]!.mass !== null && <OwnMass key={`${on[0]!.name} ${on[0]!.given} ${on[0]!.mass}`} body={on[0]!} />}
      {!d.draft && w && on.length > 0 && <Masses w={w} on={on} material={material} />}
    </Frame>
  );
}

function Act({ name, title, off, run }: { name: string; title: string; off?: boolean; run: () => void }) {
  const busy = useStore((x) => x.busy);
  return (
    <Button variant="unstyled" size="unstyled" className="btn" title={title} disabled={busy || Boolean(off)} onClick={run}>
      {name}
    </Button>
  );
}

/** What one body weighs whatever it is made of, for a bought part: set at once, and taken away when nothing is typed. */
function OwnMass({ body }: { body: WeighedBody }) {
  const [text, setText] = useState(body.given ? String(body.mass! / 1000) : "");
  const set = () => {
    if (useStore.getState().busy) return;
    const call = ownMassCall(body, text);
    if (typeof call === "string") return useStore.getState().setDialogError(call);
    if (call) void land(call, text.trim() ? `${body.name} weighs ${text.trim()}` : `${body.name} weighs what its material says`);
  };
  return (
    <>
      <span className="lbl">Own mass</span>
      <span className="own-mass">
        <Input unstyled numeric aria-label="Own mass" title="what this body weighs, in kg, instead of its volume times the density (a bought part); empty: what its material says" placeholder="kg" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), e.stopPropagation(), set())} />
        <Act name="Set" title="give the body this mass, in kg; an empty field takes it away" run={set} />
      </span>
    </>
  );
}

/** What each body weighs with the material shown, and together. */
function Masses({ w, on, material }: { w: Weights; on: ReturnType<typeof targetBodies>; material: ReturnType<typeof shownMaterial> }) {
  const rows = on.map((b) => {
    // Without a material chosen, what the body is made of now (inspect.measure): the list, a read of its own, may lack it.
    return { name: b.name, material: material?.name ?? b.material, mass: material ? massAs(b, material) : b.mass, out: b.out, given: b.given };
  });
  const total = rows.reduce((a, r) => a + (r.mass ?? 0), 0);
  const guessed = guessedText(rows.filter((r) => r.material === DEFAULT_MATERIAL && !r.out && !r.given && r.mass !== null).map((r) => r.name));
  return (
    <>
      <div className="full results" role="group" aria-label="Mass">
        {rows.slice(0, 20).map((r) => (
          <div key={r.name} className="row">
            <span>{r.name}</span>
            <span>{`${material ? "" : `${r.material}, `}${r.mass === null ? "a surface: no mass" : r.out ? "left out of the mass" : `${massText(r.mass)}${r.given ? " (own mass)" : ""}`}`}</span>
          </div>
        ))}
        {rows.length > 20 && <div className="row"><span>{`${rows.length - 20} more`}</span></div>}
        {rows.length > 1 && (
          <div className="row">
            <b>Together</b>
            <b>{massText(total)}</b>
          </div>
        )}
      </div>
      {guessed && <span className="hint full">{guessed}</span>}
    </>
  );
}

function Draft({ draft, w }: { draft: MaterialDraft; w: Weights }) {
  const s = useStore.getState();
  const patch = (p: Partial<MaterialDraft>) => s.patchDialog({ draft: { ...draft, ...p } });
  const save = async () => {
    if (useStore.getState().busy) return;
    const call = draftCall(draft, w.materials.find((m) => m.name === draft.of) ?? null);
    if (typeof call === "string") return s.setDialogError(call);
    const name = draft.name.trim();
    if (call === null || (await land(call, `${draft.of === null ? "new" : "edit"} material ${name}`))) s.patchDialog({ draft: null, material: name });
  };
  return (
    <>
      <span className="lbl">Name</span>
      <Input unstyled autoFocus aria-label="Name" value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
      <span className="lbl">Density</span>
      <Input unstyled numeric aria-label="Density" value={draft.density} placeholder="g/cm³" title="in g/cm³ (water is 1): take it from the supplier's data sheet when the weight matters" onChange={(e) => patch({ density: e.target.value })} />
      <span className="lbl">Color</span>
      <span className="material-look">
        <input type="checkbox" aria-label="Has a color" checked={draft.shown} title="whether its bodies show this colour when they have no appearance of their own" onChange={(e) => patch({ shown: e.target.checked })} />
        <input type="color" aria-label="Color" value={draft.color} disabled={!draft.shown} onChange={(e) => patch({ color: e.target.value })} />
      </span>
      {draft.card && <span className="hint full">{cardText(draft.card)}</span>}
      <div className="full material-actions">
        <Act name="Save" title="keep the material in this design; it is given to the bodies with OK" run={() => void save()} />
        <Act name="Discard" title="leave the material as it was" run={() => s.patchDialog({ draft: null })} />
      </div>
    </>
  );
}
