// The S box (ui-egui shortcut_box.rs): S opens a command search at the pointer; recent commands first on an empty
// query; Up/Down, Enter runs, Esc or a press outside closes. Rows show the shortcut and "Tab › Panel".

import { useEffect, useRef, useState } from "react";
import { disabledReason, start } from "../actions";
import { searchCommands } from "../commands";
import { Icon } from "../icons/Icon";
import { useStore } from "../store";

export function SBox() {
  const at = useStore((s) => s.sbox);
  const recent = useStore((s) => s.recent);
  const [q, setQ] = useState("");
  const [lit, setLit] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => {
    useStore.getState().openSBox(null);
    setQ("");
    setLit(0);
  };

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
    <div ref={ref} className="sbox" style={{ left: x, top: y }}>
      <input
        autoFocus
        placeholder="Search commands"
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
      {!q && recent.length > 0 && <div className="caption">RECENT</div>}
      <div className="list">
        {rows.map((c, i) => {
          const why = disabledReason(c.id);
          return (
            <div key={c.id} className={`row ${i === lit ? "lit" : ""} ${why ? "disabled" : ""}`} title={why ?? c.id} onPointerEnter={() => setLit(i)} onClick={() => run(c.id)}>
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
