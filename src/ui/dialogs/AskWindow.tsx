// The page's question for a line of text (src/ui/ask.ts), as a window of its own beside the command dialog: the question,
// one field, OK and Cancel. Enter answers and Esc cancels, from its field (Frame's window keys).

import { useState } from "react";
import { answerAsk, useAsk } from "../ask";
import { Frame } from "./Dialogs";

export function AskWindow() {
  const q = useAsk((s) => s.question);
  return q ? <AskDialog key={q.gen} text={q.text} /> : null;
}

function AskDialog({ text }: { text: string }) {
  const [line, setLine] = useState("");
  return (
    <Frame title="QUESTION" className="ask-dialog" ok={{ enabled: true, current: true, run: () => answerAsk(line) }} window={{ cancel: () => answerAsk(null), error: null }}>
      <span className="full ask-text">{text}</span>
      <input className="full" type="text" value={line} aria-label={text} autoFocus onChange={(e) => setLine(e.target.value)} />
    </Frame>
  );
}
