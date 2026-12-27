// DESIGN PROPERTIES (upstream crates/ui-egui/src/design_properties.rs `show` at 0d753a903ace19a2d8c0ddee6f98d845df70b223):
// a window of its own beside the command dialog, as upstream's, docked to the viewport's left edge with most of its
// height (upstream: floating at the right edge, below the axis view; NuoCAD's command dialogs hold that edge). One row per
// property in upstream's order, the description and the license on several lines (upstream: the description only; a
// NuoCAD license may hold a whole licence text), the finish with upstream's common finishes to pick from (never
// enforced), the note on which exports carry them, and the data other tools keep, read only. NuoCAD's own additions: a
// thin rule between the groups upstream's order already makes (the part, who made it, what it is, how it is made, its
// license), a mark on each changed row, and the count of changes beside OK. Also save as STL, 3MF and STEP: upstream's
// three checkboxes (b01cd9515700), in one row. OK and Cancel as src/ui/designProperties.ts
// says.

import { Fragment, useMemo } from "react";
import { ALSO_EXPORT_FORMATS, COMMON_FINISHES, DESCRIPTION, DESIGN_KEYS, FINISH, LICENSE } from "../../ops/metadata";
import { Input, Separator, Textarea } from "../components/ui/index.js";
import { ALSO_SAVE_LABEL, ALSO_SAVE_LABELS, ALSO_SAVE_TIP, alsoExportChange, applyDesignProperties, otherTools, propertyChanges, withAlso, withField, type DesignPropertiesState } from "../designProperties";
import { useStore } from "../store";
import { Frame } from "./Dialogs";

/** What the exports carry (NuoCAD exports 3MF and STL; upstream's note names STEP, IGES and 3MF). */
export const EXPORTS_NOTE = "A 3MF export carries the project as its title, the author as its designer, the description and the license. STL has no place for them.";

/** The properties a thin rule follows: the part (project, part number, revision), who made it (author, organization),
 *  what it is (description), how it is made (material, finish); the license comes last. */
export const GROUP_ENDS: ReadonlySet<string> = new Set(["revision", "organization", "description", "finish"]);

/** The line beside OK: how many fields OK applies, or that none changed yet. */
export function changesNote(changed: number): string {
  return changed ? `${changed} changed` : "Nothing changed yet";
}

/** The Design Properties window while it is open (store `properties`), each opening its own instance. */
export function DesignPropertiesWindow() {
  const d = useStore((s) => s.properties);
  const gen = useStore((s) => s.propertiesGen);
  return d ? <DesignPropertiesDialog key={gen} d={d} /> : null;
}

export function DesignPropertiesDialog({ d }: { d: DesignPropertiesState }) {
  const s = useStore.getState();
  const metadata = useStore((x) => x.snapshot?.state.metadata);
  const error = useStore((x) => x.propertiesError);
  // OK in flight: the fields wait, as OK and Cancel do (typing now would be dropped when the window closes).
  const busy = useStore((x) => x.busy);
  const tools = useMemo(() => otherTools(metadata ?? {}), [metadata]);
  const changes = propertyChanges(d);
  const alsoChanged = alsoExportChange(d) !== null;
  const changed = Object.keys(changes).length + (alsoChanged ? 1 : 0);
  const status = (
    <span className={`changes ${changed ? "some" : ""}`} role="status" title={changed ? "OK applies them as one step (one undo)" : undefined}>
      {changesNote(changed)}
    </span>
  );
  return (
    <Frame title="DESIGN PROPERTIES" className="properties-dialog" ok={{ enabled: true, current: true, run: () => void applyDesignProperties(d) }} window={{ cancel: () => s.openProperties(null), error, status }}>
      {DESIGN_KEYS.map((k, i) => {
        // Any property may hold line breaks (a call may set them): one that does is edited on several lines, never flattened.
        const wide = k.name === DESCRIPTION || k.name === LICENSE || /[\r\n]/.test(d.opened[i]! + d.fields[i]!);
        const mark = Object.hasOwn(changes, k.name);
        const edit = (text: string) => s.patchProperties(withField(d, i, text));
        return (
          <Fragment key={k.name}>
            <span className={`lbl ${wide ? "full" : ""} ${mark ? "changed" : ""}`} title={mark ? (changes[k.name] ? "changed" : "removed by OK") : undefined}>
              {k.label}
            </span>
            {wide ? (
              <Textarea unstyled className="full" rows={k.name === LICENSE ? 4 : 3} value={d.fields[i]} aria-label={k.label} readOnly={busy} onChange={(e) => edit(e.target.value)} />
            ) : (
              <Input unstyled type="text" value={d.fields[i]} aria-label={k.label} readOnly={busy} list={k.name === FINISH ? "design-finishes" : undefined} title={k.name === FINISH ? "free text: pick a common finish or type your own" : undefined} onChange={(e) => edit(e.target.value)} />
            )}
            {GROUP_ENDS.has(k.name) && <Separator render={<hr />} className="full group" aria-hidden="true" />}
          </Fragment>
        );
      })}
      <datalist id="design-finishes">
        {COMMON_FINISHES.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <span className={`lbl full ${alsoChanged ? "changed" : ""}`} title={ALSO_SAVE_TIP}>
        {ALSO_SAVE_LABEL}
      </span>
      <div className="full also-save" role="group" aria-label={ALSO_SAVE_LABEL}>
        {ALSO_EXPORT_FORMATS.map((f) => (
          <label key={f} title={ALSO_SAVE_TIP}>
            <input type="checkbox" checked={d.also.includes(f)} disabled={busy} onChange={(e) => s.patchProperties(withAlso(d, f, e.target.checked))} />
            {ALSO_SAVE_LABELS[f]}
          </label>
        ))}
      </div>
      <span className="hint full">{EXPORTS_NOTE}</span>
      {tools.length > 0 && (
        <details className="full others">
          <summary>{`Other tools' data (${tools.length})`}</summary>
          <span className="hint">Kept in the design as it is and never exported.</span>
          <dl>
            {tools.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </Frame>
  );
}
