// The NuoCAD window, laid out as solidcraft's (ui-egui lib.rs:1434-1503): app bar 34 px, toolbar 92 px, browser and
// viewport, command line 28 px, timeline 40 px.

import { useEffect } from "react";
import { installKeys } from "./keys";
import { AppBar } from "./shell/AppBar";
import { Browser } from "./shell/Browser";
import { CommandLine } from "./shell/CommandLine";
import { SBox } from "./shell/SBox";
import { Timeline } from "./shell/Timeline";
import { Toolbar } from "./shell/Toolbar";
import { Viewport } from "./viewport/Viewport";

export function App() {
  useEffect(() => installKeys(), []);
  return (
    <div className="app">
      <AppBar />
      <Toolbar />
      <div className="main">
        <Browser />
        <Viewport />
      </div>
      <CommandLine />
      <Timeline />
      <SBox />
    </div>
  );
}
