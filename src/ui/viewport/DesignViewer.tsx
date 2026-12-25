// Public read-only React component. No connection to the editor, its active document or its renderer.
import { forwardRef, useMemo } from "react";
import type { Snapshot } from "../../runtime/protocol.js";
import type { OrbitCamera } from "../../view/orbit.js";
import { sceneOfSnapshot } from "../../view/scene.js";
import type { ViewSettings } from "../../view/settings.js";
import type { ViewerNavigation } from "./navigationDefaults.js";
import { ViewerSurface } from "./ViewerSurface.js";

export interface ViewerSettings extends ViewSettings {
  readonly showOrigin: boolean;
}

export interface DesignViewerProps {
  /** A full snapshot including every visible body's display mesh. */
  readonly snapshot: Snapshot;
  readonly hiddenBodies?: ReadonlySet<string>;
  /** Drawing resolution and aspect ratio. The component fills the available width. */
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
  /** Without an initial camera the first design is fitted to the view. */
  readonly initialCamera?: OrbitCamera;
  readonly initialSettings?: Partial<ViewerSettings>;
  readonly navigation?: Partial<ViewerNavigation>;
}

export interface DesignViewerHandle {
  /** A PNG of the current view without controls. Defaults to the drawing resolution. */
  capturePng(width?: number, height?: number): Promise<Uint8Array | null>;
  getCamera(): OrbitCamera;
  fitView(): void;
  getSettings(): ViewerSettings;
}

export const DesignViewer = forwardRef<DesignViewerHandle, DesignViewerProps>(function DesignViewer(
  { snapshot, hiddenBodies, className, ...props }, ref,
) {
  const scene = useMemo(() => sceneOfSnapshot(snapshot, hiddenBodies), [snapshot, hiddenBodies]);
  return (
    <div data-nuocad-viewer="" className={`nuocad-root dark design-viewer ${className ?? ""}`}>
      <ViewerSurface {...props} ref={ref} scene={scene} />
    </div>
  );
});
