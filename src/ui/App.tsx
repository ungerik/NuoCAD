// The NuoCAD window, laid out as solidcraft's (ui-egui lib.rs:1434-1503): app bar 34 px, toolbar 92 px, browser and
// viewport, command line 28 px, timeline 40 px.

import { useEffect } from "react";
import { installKeys } from "./keys";
import { AppBar } from "./shell/AppBar";
import { Browser } from "./shell/Browser";
import { CommandLine } from "./shell/CommandLine";
import { SBox } from "./shell/SBox";
import { ReplayBar } from "./shell/ReplayBar";
import { Timeline } from "./shell/Timeline";
import { useStore } from "./store";
import { Toolbar } from "./shell/Toolbar";
import { Tooltips } from "./shell/Tooltips";
import { Viewport } from "./viewport/Viewport";
import { VoicePanel } from "./shell/VoicePanel";
import { PreferencesWindow } from "./dialogs/Preferences";
import { AboutWindow } from "./dialogs/AboutWindow";
import { DemosWindow } from "./dialogs/DemosWindow";
import { McpTutorialWindow } from "./dialogs/McpTutorialWindow";
import { VectorizeDialog } from "./dialogs/VectorizeDialog";
import "./styles.css";
import { ChoiceMenu } from "./shell/ChoiceMenu";
import { installVoice } from "./voice";

export function App() {
  useEffect(() => installKeys(), []);
  useEffect(() => installVoice(), []);
  const replaying = useStore((s) => s.replay !== null);
  return (
    <div className="app">
      <AppBar />
      <Toolbar />
      <div className="main">
        <Browser />
        <Viewport />
      </div>
      <CommandLine />
      {replaying ? <ReplayBar /> : <Timeline />}
      <SBox />
      <VoicePanel />
      <ChoiceMenu />
      <Tooltips />
      <VectorizeDialog />
      <PreferencesWindow />
      <DemosWindow />
      <McpTutorialWindow />
      <AboutWindow />
    </div>
  );
}
