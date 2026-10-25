// The command line, 28 px above the timeline (ui-egui palette.rs:21-95): a command id alone starts it as if clicked,
// an id followed by JSON runs it with those params, and anything else is matched against labels. Upstream's own
// placeholder example ("Extrude {...}") fails there because a label head is never resolved; here it is.

import { useState } from "react";
import { start } from "../actions";
import { IMPLEMENTED, label, NOT_PORTED } from "../commands";
import { resetToolPending } from "../sketch/tools";
import { parseCommandLine } from "./parseLine";
import { useStore } from "../store";

export function CommandLine() {
  const [line, setLine] = useState("");
  const status = useStore((s) => s.status);

  const submit = async () => {
    const s = useStore.getState();
    const text = line.trim();
    setLine("");
    if (!text) return;
    const { id, json } = parseCommandLine(text);
    if (!id) return s.say(`no command matches \`${text}\``, true);
    if (!json) return void start(id);
    let params: Record<string, unknown>;
    try {
      params = JSON.parse(json) as Record<string, unknown>;
    } catch (e) {
      return s.say(`parameters must be JSON: ${(e as Error).message}`, true);
    }
    if (!IMPLEMENTED.has(id)) return s.say(`${label(id)}: ${NOT_PORTED}`);
    if (!s.ready) return s.say("the CAD runtime is not ready yet", true);
    resetToolPending(); // what the command does may remove what a tool's pending points or picks name
    await s.mutate({ op: "execute", id, params }, `${label(id)} from the command line`);
  };

  return (
    <div className="cmdline">
      <span className="prompt">›</span>
      <input
        value={line}
        placeholder={'Type a command, e.g. Extrude {"distance": 20}  — or press S to search'}
        onChange={(e) => setLine(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
          if (e.key === "Escape") (e.target as HTMLInputElement).blur();
        }}
      />
      {/* The one live region for status messages (always mounted, so a screen reader hears each new one; the viewport's
      chip comes and goes). Each message is a new node, keyed by when it was said, so the same text said again (a second
      Ctrl+S, "Line done" after every line) is announced again. */}
      <span className="log" role="status" style={status?.error ? { color: "var(--error)" } : undefined}>
        <span key={status?.at ?? 0}>{status?.text ?? ""}</span>
      </span>
    </div>
  );
}
