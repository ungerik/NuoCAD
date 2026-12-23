// The Box, Cylinder, Sphere and Torus dialogs, ported from solidcraft crates/ui-egui/src/dialogs.rs (Kind::Primitive) and
// primitive_placement.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e. Not ported: a point of a sketch or on an edge, the
// placement marker dragged in the view, and a cylinder's reference edges.

import { useStore } from "../store";
import { Chip, Frame, OperationRows, useSolidApply } from "./Dialogs";
import { SelectRow, TextRow } from "./HelixDialogs";
import { axisNow, axisText, placeTexts, PRIMITIVE_FIELDS, primitiveCall, sizedBy, sizeFields, type PrimitiveDialogState } from "./primitiveCalls";

export function PrimitiveDialog({ d }: { d: PrimitiveDialogState }) {
  const s = useStore.getState();
  const patch = (p: Partial<PrimitiveDialogState>) => s.patchDialog(p);
  const { title } = PRIMITIVE_FIELDS[d.command], what = title.toLowerCase();
  const ok = useSolidApply(d, primitiveCall(d), what);
  const at = placeTexts(d), axis = axisNow(d), custom = typeof axis !== "string";
  // Typed over, a picked place stays as the fields show it and follows the face no more.
  const typed = (p: Partial<PrimitiveDialogState>) => patch({ on: null, at, axis, ...p });
  const named = d.command === "solid.cylinder" ? "Base" : d.command === "solid.box" && !d.centred ? "Corner" : "Center";
  return (
    <Frame title={`${d.editing ? "EDIT " : ""}${title.toUpperCase()}`} ok={ok}>
      <span className="lbl">Point</span>
      <Chip
        text={d.on ? d.on.label : "Select"}
        filled={Boolean(d.on)}
        active={d.pickPoint === true}
        title={d.command === "solid.box" || d.command === "solid.cylinder" ? `click a flat face to stand the ${what} on it, or a corner of the model, to fill X, Y and Z (optional)` : "click a face or a corner of the model to fill X, Y and Z (optional)"}
        // The place from before the pick shows again: an edited step's own, the origin for a new solid.
        onClear={() => patch({ on: null })}
        onActivate={() => patch({ pickPoint: true, pickTargets: false })}
      />
      {d.command === "solid.box" && <SelectRow label="Placement" value={d.centred ? "center" : "corner"} options={[["corner", "Corner"], ["center", "Center"]]} set={(v) => patch({ centred: v === "center" })} />}
      {(["X", "Y", "Z"] as const).map((k, i) => (
        <TextRow key={k} label={`${named} ${k}`} value={at[i]!} set={(v) => typed({ at: at.map((b, j) => (j === i ? v : b)) as [string, string, string] })} />
      ))}
      {d.command === "solid.cylinder" && (
        <SelectRow label="Axis" value={custom ? "custom" : axis} options={[["X", "X"], ["Y", "Y"], ["Z", "Z"], ...(custom ? ([["custom", axisText(axis)]] as const) : [])]} set={(v) => v !== "custom" && typed({ axis: v as "X" | "Y" | "Z" })} />
      )}
      {(d.command === "solid.cylinder" || d.command === "solid.sphere") && (
        <SelectRow label="Size" value={d.sizes["radius"] !== undefined ? "radius" : "diameter"} options={[["diameter", "Diameter"], ["radius", "Radius"]]} set={(v) => {
          const sizes = sizedBy(d.sizes, v);
          if (sizes) patch({ sizes });
          else s.say(`Size: this ${v === "radius" ? "diameter" : "radius"} defines a parameter, which switching would lose; press OK first, or type the size without its name`, true);
        }} />
      )}
      {sizeFields(d).map(([k, label], i) => (
        <TextRow key={k} label={label} value={d.sizes[k] ?? ""} focus={i === 0} set={(v) => patch({ sizes: { ...d.sizes, [k]: v } })} />
      ))}
      <OperationRows d={d} what={what} />
    </Frame>
  );
}
