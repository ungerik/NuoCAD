// The S box (ui-egui shortcut_box.rs): S opens a command search at the pointer; recent commands first on an empty
// query; Up/Down, Enter runs, Esc or a press outside closes. Rows show the shortcut and "Tab › Panel".
// For assistive technology: a combobox whose listbox of options has the lit row as its active descendant; closing gives
// the focus back to where it was.

import { Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { disabledReason, start } from "../actions";
import { searchCommands } from "../commands";
import { Icon } from "../icons/Icon";
import { useStore } from "../store";
import { focusToRestore } from "./focus";

export function SBox() {
  const at = useStore((s) => s.sbox);
  const recent = useStore((s) => s.recent);
  const [q, setQ] = useState("");
  const [lit, setLit] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const close = () => {
    useStore.getState().openSBox(null);
    setQ("");
    setLit(0);
  };

  // Opened, it remembers where the focus was and its field takes it; closed, it gives it back.
  useEffect(() => {
    if (!at) return;
    const before = document.activeElement;
    const box = ref.current;
    field.current?.focus({ preventScroll: true });
    return () => focusToRestore(before, document.activeElement, box)?.focus({ preventScroll: true });
  }, [at !== null]);

  useEffect(() => {
    if (!at) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    addEventListener("pointerdown", down, true);
    return () => removeEventListener("pointerdown", down, true);
  }, [at]);

  if (!at) return null;
  const rows = searchCommands(q, (id) => disabledReason(id) === null, recent);
  const run = (id: string) => {
    close();
    useStore.getState().noteRecent(id);
    void start(id);
  };
  const x = Math.max(4, Math.min(at.x, innerWidth - 344));
  const y = Math.max(4, Math.min(at.y, innerHeight - 384));
  return (
    <div ref={ref} data-slot="popover-popup" className="sbox" role="dialog" aria-label="Search commands" style={{ left: x, top: y }}>
      <div className="flex items-center gap-1.5 rounded-md border border-input bg-card px-2 mb-1 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/25">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={field}
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={rows[lit] ? `${id}-${lit}` : undefined}
          placeholder="Search commands…"
          className="h-7 w-full bg-transparent text-xs text-foreground outline-none placeholder:text-placeholder"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setLit(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
            else if (e.key === "ArrowDown") setLit((i) => Math.min(rows.length - 1, i + 1));
            else if (e.key === "ArrowUp") setLit((i) => Math.max(0, i - 1));
            else if (e.key === "Enter" && rows[lit]) run(rows[lit].id);
            e.stopPropagation();
          }}
        />
      </div>
      {!q && recent.length > 0 && <div className="caption">RECENT</div>}
      <div className="list" role="listbox" id={`${id}-list`} aria-label="Commands">
        {rows.map((c, i) => {
          const why = disabledReason(c.id);
          return (
            <div key={c.id} id={`${id}-${i}`} role="option" aria-selected={i === lit} aria-disabled={why ? true : undefined} className={`row ${i === lit ? "lit" : ""} ${why ? "disabled" : ""}`} title={why ?? c.id} onPointerEnter={() => setLit(i)} onClick={() => run(c.id)}>
              <Icon id={c.icon} size={16} opacity={why ? 0.5 : 1} />
              <span className="name">{c.label}</span>
              <span className="where">
                {c.shortcut ? `${c.shortcut}  ` : ""}
                {c.tab ? `${c.tab} › ${c.panel}` : ""}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
