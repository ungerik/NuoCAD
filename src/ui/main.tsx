// Entry point: the theme, the CAD runtime worker, and the React tree.

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Transport } from "../runtime/client";
import { App } from "./App";
import { useStore } from "./store";
import "./styles.css";
import { applyTheme } from "./theme";

applyTheme("dark");
const worker = new Worker(new URL("../runtime/worker.ts", import.meta.url), { type: "module" });
void useStore.getState().connect(worker as unknown as Transport);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
