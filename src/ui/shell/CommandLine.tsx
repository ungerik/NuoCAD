// The command line, 28 px above the timeline (ui-egui palette.rs:21-95): a command id alone starts it as if clicked,
// an id followed by JSON runs it with those params, and anything else is matched against labels. Upstream's own
// placeholder example ("Extrude {...}") fails there because a label head is never resolved; here it is.

import { useState } from "react";
import { start } from "../actions";
import { IMPLEMENTED, label } from "../commands";
import { Button } from "../components/ui/button.js";
import { unported } from "../unported";
import { resetToolPending } from "../sketch/tools";
import { parseCommandLine } from "./parseLine";
import { useStore } from "../store";
import { focusRequirement, statusText } from "../interference";
import { isUnmet } from "../../ops/requirements";

export function CommandLine() {
  const [line, setLine] = useState("");
  const status = useStore((s) => s.status);
  // Requirements not met stay counted here until they are met (never a toast that goes away).
  const rows = useStore((s) => s.snapshot?.state.requirement_rows);
  const unmet = (rows ?? []).filter((r) => isUnmet(r.status));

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
    if (!IMPLEMENTED.has(id)) return s.say(`${label(id)}: ${unported().command}`);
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
      {unmet.length > 0 && (
        <Button variant="destructive-outline" size="xs" className="reqs" title={unmet.map((r) => `• ${r.prose}: ${statusText(r.status)}${r.why ? ` (${r.why})` : ""}`).join("\n")} onClick={() => void focusRequirement(unmet[0]!.step)}>
          {unmet.length === 1 ? "1 requirement not met" : `${unmet.length} requirements not met`}
        </Button>
      )}
      <span className="log" role="status" style={status?.error ? { color: "var(--error)" } : undefined}>
        <span key={status?.at ?? 0}>{status?.text ?? ""}</span>
      </span>
    </div>
  );
}
