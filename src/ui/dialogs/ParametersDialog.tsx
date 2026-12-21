// CHANGE PARAMETERS (src/ui/parameters.ts; upstream crates/ui-egui/src/params_dialog.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e): a window of its own beside the command dialog, docked to the viewport's left
// edge as Design Properties is. One row per parameter as parameters.list gives them (favourites first): the star, the
// name, the expression, the unit, the value and the comment; a driven (reference) dimension's row is read only. Enter
// or leaving a field applies it; the add row below adds one; Import and Export go through the text box at the bottom.
// Close (or Esc) closes it: what was typed and not applied is dropped, what was applied stays (Undo takes it back).

import type { KeyboardEvent } from "react";
import type { ParameterRow } from "../../ops/parameters";
import { Button, Input, Textarea } from "../components/ui/index.js";
import { addParameter, applyRow, deleteParameter, dropRowEdit, editNew, editOf, editRow, editTransfer, exportParameters, importParameters, PARAMETERS_HINT, shownValue, toggleFavorite, UNIT_CHOICES, type ParametersState, type RowEdit } from "../parameters";
import { useStore } from "../store";
import { Frame } from "./Dialogs";

/** The Parameters window while it is open (store `parameters`), each opening its own instance. */
export function ParametersWindow() {
  const d = useStore((s) => s.parameters);
  const gen = useStore((s) => s.parametersGen);
  return d ? <ParametersDialog key={gen} d={d} /> : null;
}

/** Enter in a field applies it; Esc drops its typing (stopping there, so the window stays). */
function rowKeys(name: string, editing: boolean) {
  return (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") void applyRow(name);
    else if (e.key === "Escape" && editing) {
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      dropRowEdit(name);
    }
  };
}

function Row({ row, edit, busy }: { row: ParameterRow; edit: RowEdit | undefined; busy: boolean }) {
  const locked = busy || row.read_only;
  const keys = rowKeys(row.name, edit !== undefined);
  const leave = () => void (edit && applyRow(row.name));
  const usedBy = row.used_by.length ? `Used by ${row.used_by.join(", ")}` : "Nothing reads this parameter yet.";
  return (
    <tr className={row.read_only ? "driven" : undefined}>
      <td>
        <Button variant="unstyled" size="unstyled" className={`star ${row.favorite ? "on" : ""}`} aria-pressed={row.favorite} aria-label={`${row.favorite ? "Unpin" : "Pin"} ${row.name}`} title={row.favorite ? "Unpin" : "Pin"} disabled={busy} onClick={() => void toggleFavorite(row.name)}>
          {row.favorite ? "★" : "☆"}
        </Button>
      </td>
      <td title={usedBy}>
        <Input unstyled type="text" className="name" aria-label={`${row.name} name`} value={edit?.name ?? row.name} readOnly={locked} onChange={(e) => editRow(row.name, "name", e.target.value)} onKeyDown={keys} onBlur={leave} />
      </td>
      <td title={row.read_only ? "A driven (reference) dimension: the sketch measures it" : undefined}>
        <Input unstyled numeric type="text" className="expr" aria-label={`${row.name} expression`} value={edit?.expression ?? row.expression} readOnly={locked} onChange={(e) => editRow(row.name, "expression", e.target.value)} onKeyDown={keys} onBlur={leave} />
      </td>
      <td className="unit">{row.unit === "" ? "—" : row.unit}</td>
      <td className={`value cad-num tabular-nums ${row.error ? "error" : ""}`} title={row.error ?? undefined}>
        {shownValue(row)}
      </td>
      <td>
        <Input unstyled type="text" className="comment" aria-label={`${row.name} comment`} value={edit?.comment ?? row.comment} readOnly={locked} onChange={(e) => editRow(row.name, "comment", e.target.value)} onKeyDown={keys} onBlur={leave} />
      </td>
      <td>
        {!row.read_only && (
          <Button variant="unstyled" size="unstyled" className="del" aria-label={`Delete ${row.name}`} title="Delete Parameter" disabled={busy} onClick={() => void deleteParameter(row.name)}>
            ×
          </Button>
        )}
      </td>
    </tr>
  );
}

export function ParametersDialog({ d }: { d: ParametersState }) {
  const s = useStore.getState();
  const error = useStore((x) => x.parametersError);
  // A change in flight: the fields wait (typing now would be overwritten when the list is read again).
  const busy = useStore((x) => x.busy);
  const addKeys = (e: KeyboardEvent<HTMLInputElement>) => void (e.key === "Enter" && addParameter());
  const status = (
    <span className="count" role="status">
      {d.rows.length === 1 ? "1 parameter" : `${d.rows.length} parameters`}
    </span>
  );
  return (
    <Frame title="CHANGE PARAMETERS" className="parameters-dialog" cancelLabel="Close" window={{ cancel: () => s.openParameters(null), error, status }}>
      <span className="hint full">{PARAMETERS_HINT}</span>
      <table className="full params">
        <thead>
          <tr>
            <th aria-label="Pinned" />
            <th>Name</th>
            <th>Expression</th>
            <th>Unit</th>
            <th>Value</th>
            <th>Comment</th>
            <th aria-label="Delete" />
          </tr>
        </thead>
        <tbody>
          {d.rows.length === 0 && (
            <tr>
              <td colSpan={7} className="hint">
                Nothing is named yet. Name the sizes you will want to change, or add a new parameter.
              </td>
            </tr>
          )}
          {d.rows.map((row) => (
            <Row key={row.name} row={row} edit={editOf(d.edits, row.name)} busy={busy} />
          ))}
          <tr className="add">
            <td />
            <td>
              <Input unstyled type="text" className="name" aria-label="New parameter name" placeholder="new parameter" value={d.add.name} readOnly={busy} onChange={(e) => editNew({ name: e.target.value })} onKeyDown={addKeys} />
            </td>
            <td>
              <Input unstyled numeric type="text" className="expr" aria-label="New parameter expression" placeholder="10 mm, width / 2" value={d.add.expression} readOnly={busy} onChange={(e) => editNew({ expression: e.target.value })} onKeyDown={addKeys} />
            </td>
            <td colSpan={2}>
              <select aria-label="New parameter unit" value={UNIT_CHOICES.findIndex((c) => c.unit === d.add.unit)} disabled={busy} onChange={(e) => editNew({ unit: UNIT_CHOICES[Number(e.target.value)]!.unit })}>
                {UNIT_CHOICES.map((c, i) => (
                  <option key={c.label} value={i}>
                    {c.label}
                  </option>
                ))}
              </select>
            </td>
            <td>
              <Input unstyled type="text" className="comment" aria-label="New parameter comment" value={d.add.comment} readOnly={busy} onChange={(e) => editNew({ comment: e.target.value })} onKeyDown={addKeys} />
            </td>
            <td>
              <Button variant="unstyled" size="unstyled" className="add" title="Add User Parameter" aria-label="Add User Parameter" disabled={busy} onClick={() => void addParameter()}>
                +
              </Button>
            </td>
          </tr>
        </tbody>
      </table>
      {d.cycles.length > 0 && <span className="error full">{`These parameters use each other in a loop: ${d.cycles.join(", ")}`}</span>}
      <details className="full transfer">
        <summary>Import and export</summary>
        <Textarea unstyled rows={4} aria-label="Parameters as CSV or JSON" placeholder="CSV or JSON: updates existing parameters, adds new ones" value={d.transfer} readOnly={busy} onChange={(e) => editTransfer(e.target.value)} />
        <div className="buttons">
          <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} onClick={() => void importParameters()}>
            Import
          </Button>
          <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} onClick={() => void exportParameters("csv")}>
            Export CSV
          </Button>
          <Button variant="unstyled" size="unstyled" className="btn" disabled={busy} onClick={() => void exportParameters("json")}>
            Export JSON
          </Button>
        </div>
      </details>
    </Frame>
  );
}
