// The NuoCAD window, laid out as solidcraft's (ui-egui lib.rs:1434-1503): app bar 34 px, toolbar 92 px, browser and
// viewport, command line 28 px, timeline 40 px.

import { useEffect, useState } from "react";
import { PortalContainerProvider } from "./components/ui/portal";
import { installKeys } from "./keys";
import { AppBar } from "./shell/AppBar";
import { Browser } from "./shell/Browser";
import { CommandLine } from "./shell/CommandLine";
import { SBox } from "./shell/SBox";
import { ReplayBar } from "./shell/ReplayBar";
import { SideDock } from "./shell/SideDock";
import { Timeline } from "./shell/Timeline";
import { useStore } from "./store";
import { Toolbar } from "./shell/Toolbar";
import { Tooltips } from "./shell/Tooltips";
import { Viewport } from "./viewport/Viewport";
import { VoicePanel } from "./shell/VoicePanel";
import { PreferencesWindow } from "./dialogs/Preferences";
import { AboutWindow } from "./dialogs/AboutWindow";
import { ImportReportWindow } from "./dialogs/ImportReportWindow";
import { DemosWindow } from "./dialogs/DemosWindow";
import { McpTutorialWindow } from "./dialogs/McpTutorialWindow";
import { VectorizeDialog } from "./dialogs/VectorizeDialog";
import { SaveDialog } from "./dialogs/SaveDialog";
import { LoadDialog } from "./dialogs/LoadDialog";
import "./styles/index.css";
import { ChoiceMenu } from "./shell/ChoiceMenu";
import { CopyLinkWindow } from "./dialogs/CopyLinkWindow";
import { LinkWindow } from "./dialogs/LinkWindow";
import { RecoveryWindow } from "./dialogs/RecoveryWindow";
import { useDemos } from "./dialogs/demosState";
import { installVoice } from "./voice";

export function App() {
  useEffect(() => installKeys(), []);
  useEffect(() => installVoice(), []);
  const replaying = useStore((s) => s.replay !== null);
  // Tailwind's `dark:` variant and the dark tokens read `.dark` here, so an embedding page's own <html> class stays its.
  const dark = useStore((s) => s.theme === "dark");
  // A design presented by a link with `ui=none`: only the viewport shows (styles/shell.css).
  const bare = useDemos((d) => d.playing?.watch.bare === true);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setRootEl} className={`app nuocad-root${dark ? " dark" : ""}${bare ? " bare" : ""}`}>
      <PortalContainerProvider value={rootEl}>
        <AppBar />
        <Toolbar />
        <div className="main">
          <Browser />
          <Viewport />
          <SideDock />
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
        <ImportReportWindow />
        <SaveDialog />
        <LoadDialog />
        <CopyLinkWindow />
        <LinkWindow />
        <RecoveryWindow />
      </PortalContainerProvider>
    </div>
  );
}
