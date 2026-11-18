// Entry point: the theme, the CAD runtime worker, and the React tree.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Transport } from "../runtime/client";
import { App } from "./App";
import { useStore } from "./store";
import "./styles.css";
import { applyTheme } from "./theme";
import { recorder } from "./track";

applyTheme("dark");
const worker = new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
// The session track records from the first snapshot on (src/ui/track.ts).
void useStore.getState().connect(worker as unknown as Transport).then(() => recorder.start());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
