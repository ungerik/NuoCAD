// The Coil and Thread dialogs, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Primitive "solid.coil",
// Kind::Thread) and dialogs_thread.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e. Not ported with their commands' options:
// a coil's edge or line axis, a thread's several faces, Up To, runouts, tips and buttress flanks.

import { MAX_THREAD_STARTS } from "../../ops/threadcut";
import { tappedSizes, THREAD_SERIES, type ThreadSeriesKey } from "../../ops/threads";
import { Input } from "../components/ui/index.js";
import { useStore } from "../store";
import { Chip, Frame, OperationRows, useSolidApply } from "./Dialogs";
import { coilCall, threadCall, type CoilDialogState, type ThreadDialogState } from "./helixCalls";

/** A row of a label and a value box over one text field of the dialog. */
export function TextRow({ label, name = label, value, set, focus, placeholder, disabled }: { label: string; name?: string; value: string; set: (v: string) => void; focus?: boolean; placeholder?: string; disabled?: boolean }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <Input unstyled numeric type="text" aria-label={name} autoFocus={focus} disabled={disabled} placeholder={placeholder} value={value} onChange={(e) => set(e.target.value)} onFocus={(e) => e.target.select()} />
    </>
  );
}

export function CheckRow({ label, name = label, checked, set }: { label: string; name?: string; checked: boolean; set: (v: boolean) => void }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <input type="checkbox" aria-label={name} style={{ justifySelf: "start" }} checked={checked} onChange={(e) => set(e.target.checked)} />
    </>
  );
}

export function SelectRow<T extends string>({ label, name = label, value, options, set }: { label: string; name?: string; value: T; options: readonly (readonly [T, string])[]; set: (v: T) => void }) {
  return (
    <>
      <span className="lbl">{label}</span>
      <select aria-label={name} value={value} onChange={(e) => set(e.target.value as T)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </>
  );
}

export function CoilDialog({ d }: { d: CoilDialogState }) {
  const s = useStore.getState();
  const patch = (p: Partial<CoilDialogState>) => s.patchDialog(p);
  const drawn = typeof d.sketch === "string";
  const ok = useSolidApply(d, coilCall(d), drawn ? "coil" : `coil ${d.diameter}`);
  const custom = typeof d.axis !== "string";
  return (
    <Frame title={d.editing ? "EDIT COIL" : "COIL"} ok={ok}>
      <span className="lbl">Profile</span>
      <Chip
        text={d.all ? "All profiles" : drawn && d.profiles?.length ? "1 selected" : "Select"}
        filled={drawn}
        active={d.pickProfile === true}
        title="click a closed region of a sketch to wind that shape from where it lies (optional: clear it for a round, square or triangular section)"
        onClear={() => patch({ sketch: null, profiles: [], defaults: [] })}
        onActivate={() => patch({ pickProfile: true, pickAxis: false, pickTargets: false })}
      />
      <span className="lbl">Round Face</span>
      <Chip
        text="Select"
        filled={false}
        active={d.pickAxis === true}
        title="click the round wall of a shaft or a hole to wind the coil about its axis, as wide as it is (optional)"
        onClear={() => patch({ pickAxis: false })}
        onActivate={() => patch({ pickAxis: true, pickProfile: false, pickTargets: false })}
      />
      <span className="lbl">Axis</span>
      <select aria-label="Axis" value={custom ? "custom" : (d.axis as string)} onChange={(e) => e.target.value !== "custom" && patch({ axis: e.target.value as "X" | "Y" | "Z" })}>
        <option value="X">X</option>
        <option value="Y">Y</option>
        <option value="Z">Z</option>
        {custom && <option value="custom">{(d.axis as readonly number[]).map((v) => Number(v.toFixed(4))).join(", ")}</option>}
      </select>
      {(["X", "Y", "Z"] as const).map((k, i) => (
        <TextRow key={k} label={`Base ${k}`} value={d.base[i]!} set={(v) => patch({ base: d.base.map((b, j) => (j === i ? v : b)) as [string, string, string] })} />
      ))}
      <CheckRow label="Reverse" checked={d.reversed} set={(reversed) => patch({ reversed })} />
      {!drawn && <TextRow label="Diameter" value={d.diameter} set={(diameter) => patch({ diameter })} focus />}
      <SelectRow label="Type" value={d.sizeBy} options={[["pitch", "Revolutions and Pitch"], ["height", "Revolutions and Height"], ["height_pitch", "Height and Pitch"]]} set={(sizeBy) => patch({ sizeBy })} />
      {d.sizeBy !== "height_pitch" && <TextRow label="Revolutions" value={d.revolutions} set={(revolutions) => patch({ revolutions })} />}
      {d.sizeBy !== "pitch" && <TextRow label="Height" value={d.height} set={(height) => patch({ height })} />}
      {d.sizeBy !== "height" && <TextRow label="Pitch" value={d.pitch} set={(pitch) => patch({ pitch })} />}
      {!drawn && (
        <>
          <SelectRow label="Section" value={d.section} options={[["circular", "Circular"], ["square", "Square"], ["triangle", "Triangular"]]} set={(section) => patch({ section })} />
          <TextRow label="Section Size" value={d.sectionSize} set={(sectionSize) => patch({ sectionSize })} />
          <SelectRow label="Section Position" value={d.position} options={[["inside", "Inside"], ["on_center", "On Center"], ["outside", "Outside"]]} set={(position) => patch({ position })} />
          <TextRow label="Start Angle" value={d.startAngle} placeholder="0 deg" set={(startAngle) => patch({ startAngle })} />
        </>
      )}
      <SelectRow label="Direction" name="Coil Hand" value={d.clockwise ? "left" : "right"} options={[["right", "Right Hand"], ["left", "Left Hand"]]} set={(v) => patch({ clockwise: v === "left" })} />
      <OperationRows d={d} what="coil" />
    </Frame>
  );
}

export function ThreadDialog({ d }: { d: ThreadDialogState }) {
  const s = useStore.getState();
  const patch = (p: Partial<ThreadDialogState>) => s.patchDialog(p);
  const ok = useSolidApply(d, threadCall(d), `${d.size ? `${d.size} ` : ""}thread`);
  const sizes = tappedSizes(d.series);
  return (
    <Frame title={d.editing ? "EDIT THREAD" : "THREAD"} ok={ok}>
      <span className="lbl">Face</span>
      <Chip
        text={d.face ? d.face.label : "Select"}
        filled={d.face !== null}
        active
        title="click the round wall of a hole or a shaft, near the end the thread starts from"
        onClear={() => patch({ face: null, from: null })}
      />
      <SelectRow label="Thread Type" value={d.modeled ? "modeled" : "cosmetic"} options={[["cosmetic", "Cosmetic"], ["modeled", "Modeled"]]} set={(v) => patch({ modeled: v === "modeled" })} />
      <SelectRow<ThreadSeriesKey> label="Series" value={d.series} options={THREAD_SERIES.map((t) => [t.key, t.name] as const)} set={(series) => patch({ series, size: "", threadClass: "" })} />
      <span className="lbl">Size</span>
      <select aria-label="Size" value={d.size} onChange={(e) => patch({ size: e.target.value, threadClass: "" })}>
        <option value="">The one that fits</option>
        {d.size && !sizes.includes(d.size) && <option value={d.size}>{d.size}</option>}
        {sizes.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>
      {!d.modeled && d.size && (
        <>
          <span className="lbl">Class</span>
          <Input unstyled aria-label="Class" type="text" placeholder="none" value={d.threadClass} onChange={(e) => patch({ threadClass: e.target.value })} />
        </>
      )}
      <SelectRow label="Direction" name="Thread Hand" value={d.hand} options={[["right", "Right Hand"], ["left", "Left Hand"]]} set={(hand) => patch({ hand })} />
      <SelectRow label="Starts" value={String(d.starts)} options={Array.from({ length: MAX_THREAD_STARTS }, (_, i) => [String(i + 1), String(i + 1)] as const)} set={(v) => patch({ starts: Number(v) })} />
      <SelectRow label="Extent" value={d.extent} options={[["full", "Full"], ["length", "Length"]]} set={(extent) => patch({ extent })} />
      {d.extent === "length" && <TextRow label="Length" value={d.length} set={(length) => patch({ length })} />}
      <TextRow label="Offset" value={d.offset} placeholder="0 mm" set={(offset) => patch({ offset })} />
      {d.modeled && <CheckRow label="Cut to Bottom" checked={d.toBottom} set={(toBottom) => patch({ toBottom })} />}
    </Frame>
  );
}
