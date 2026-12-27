// What a build of the desktop edition puts in place of these names (vite.electron.config.ts).

/** The desktop client's secret at Google, or "" in a build without it. In main.js only. */
declare const __GOOGLE_DESKTOP_SECRET__: string;
/** Whether the build has it. In the preload only. */
declare const __GOOGLE_DRIVE_SIGN_IN__: boolean;
