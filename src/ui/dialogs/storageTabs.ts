// The places a design is opened from (LoadDialog.tsx) and saved to (SaveDialog.tsx): the tabs of both windows.

import { DROPBOX_BACKEND_ID, GDRIVE_BACKEND_ID, GITHUB_BACKEND_ID, ONEDRIVE_BACKEND_ID, OPFS_BACKEND_ID, S3_BACKEND_ID } from "../storage";

/** The tabs in their order; `localFile` is what the window calls a file on this computer. */
export const storageTabs = (localFile: string) =>
  [
    { id: OPFS_BACKEND_ID, label: "Browser Workspace" },
    { id: "local-file", label: localFile },
    { id: "local-dir", label: "Local Folder" },
    { id: GITHUB_BACKEND_ID, label: "GitHub" },
    { id: DROPBOX_BACKEND_ID, label: "Dropbox" },
    { id: GDRIVE_BACKEND_ID, label: "Google Drive" },
    { id: ONEDRIVE_BACKEND_ID, label: "OneDrive" },
    { id: S3_BACKEND_ID, label: "S3" },
  ] as const;

export type StorageTab = ReturnType<typeof storageTabs>[number]["id"];
