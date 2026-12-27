// The colours a picture without a browser is drawn in (render.ts): the dark theme's, as the viewport draws them
// (ui/theme.ts THEMES.dark and FIXED). Copied rather than imported so the view core loads nothing of the app; a test
// (tests/headless-view.test.ts) holds each equal to the theme's.

export const PALETTE = {
  viewport_top: "#2e3440",
  text: "#dee2e8",
  body: "#aaaeb5",
  body_edge: "#101012",
  /** The open sketch's curves. */
  sketch: "#4082ff",
  /** A finished sketch's curves. */
  sketch_fixed: "#e8eaee",
  grid: "#3b414c",
  grid_major: "#494f5a",
  axis_x: "#dc3c3c",
  axis_y: "#3caa3c",
  axis_z: "#3c64e6",
  origin_plane: "rgba(249,184,134,0.369)",
  origin_plane_edge: "rgba(214,140,84,0.784)",
  construction_plane: "rgba(249,184,134,0.275)",
  /** A construction axis or point. */
  construction_geom: "#a75d00",
  /** What the agent lit, and the rim round it. */
  agent: "#b84cf0",
  agent_rim: "#ffffff",
} as const;

/** The light theme's, where they differ: the live 3D view in the chat (mcp/app/viewer) follows its client's theme. */
export const PALETTE_LIGHT = {
  body_edge: "#282c34",
  sketch: "#1e5ac8",
  sketch_fixed: "#141414",
  construction_geom: "#9c5600",
  grid: "#c4cad4",
  grid_major: "#aab2be",
} as const;
