// DESIGN PROPERTIES (upstream crates/ui-egui/src/design_properties.rs `show` at 0d753a903ace19a2d8c0ddee6f98d845df70b223):
// one row per property in upstream's order, the description and the license on several lines (upstream: the description
// only; a NuoCAD license may hold a whole licence text), the finish with upstream's common finishes
// to pick from (never enforced), the note on which exports carry them, and the data other tools keep, read only. OK and
// Cancel as src/ui/designProperties.ts says.

import { Fragment } from "react";
import { COMMON_FINISHES, DESCRIPTION, DESIGN_KEYS, FINISH, LICENSE } from "../../ops/metadata";
import { applyDesignProperties, otherTools, propertyChanges, withField, type DesignPropertiesState } from "../designProperties";
import { useStore } from "../store";
import { Frame } from "./Dialogs";

/** What the exports carry (NuoCAD exports 3MF and STL; upstream's note names STEP, IGES and 3MF). */
export const EXPORTS_NOTE = "A 3MF export carries the project as its title, the author as its designer, the description and the license. STL has no place for them.";

export function DesignPropertiesDialog({ d }: { d: DesignPropertiesState }) {
  const s = useStore.getState();
  const metadata = useStore((x) => x.snapshot?.state.metadata);
  const tools = otherTools(metadata ?? {});
  const changed = Object.keys(propertyChanges(d)).length;
  return (
    <Frame title="DESIGN PROPERTIES" className="properties-dialog" ok={{ enabled: true, current: true, run: () => void applyDesignProperties(d) }}>
      {DESIGN_KEYS.map((k, i) =>
        k.name === DESCRIPTION || k.name === LICENSE ? (
          <Fragment key={k.name}>
            <span className="lbl full">{k.label}</span>
            <textarea className="full" rows={k.name === LICENSE ? 4 : 3} value={d.fields[i]} aria-label={k.label} onChange={(e) => s.patchDialog(withField(d, i, e.target.value))} />
          </Fragment>
        ) : (
          <Fragment key={k.name}>
            <span className="lbl">{k.label}</span>
            <input type="text" value={d.fields[i]} aria-label={k.label} list={k.name === FINISH ? "design-finishes" : undefined} title={k.name === FINISH ? "free text: pick a common finish or type your own" : undefined} onChange={(e) => s.patchDialog(withField(d, i, e.target.value))} />
          </Fragment>
        ),
      )}
      <datalist id="design-finishes">
        {COMMON_FINISHES.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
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
      <span className="hint full" role="status">
        {changed ? `${changed} changed: OK applies them as one step (one undo)` : "Nothing changed yet"}
      </span>
    </Frame>
  );
}
