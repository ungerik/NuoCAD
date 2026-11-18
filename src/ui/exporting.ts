// Whether Export Video is recording a replay (src/ui/video.ts). Its own module so the voice notes (src/ui/voice.ts) can
// read it without importing the exporter and its React views.

import { create } from "zustand";

/** Whether an export is recording: the replay bar locks its playback and pace controls meanwhile (End Replay cancels),
 *  and no voice note starts. */
export const useExporting = create<boolean>(() => false);
