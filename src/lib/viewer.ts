// The read-only React entry. A complete snapshot is enough, even on a page without the CAD editor.
export { DesignViewer, type DesignViewerHandle, type DesignViewerProps, type ViewerSettings } from "../ui/viewport/DesignViewer.js";
export { DEFAULT_CAMERA, type OrbitCamera } from "../view/orbit.js";
export { DEFAULT_VIEW_SETTINGS, VISUAL_STYLES, type ViewSettings, type VisualStyle } from "../view/settings.js";
export { DEFAULT_NAVIGATION, type ViewerNavigation } from "../ui/viewport/navigationDefaults.js";
