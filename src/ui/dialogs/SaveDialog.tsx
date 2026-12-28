// Save dialog with a live 3D preview viewport (docs/plans/2026-12-21-file-storage.md, Decisions D1–D5):
//
// Left column: live 3D `PreviewViewport` (initialized to current viewport state, usual orbit/pan/zoom/compass widgets &
// keyboard/mouse bindings, zero construction chrome) plus saved screenshots management (save full-res screenshots,
// pin any screenshot as `preview.png`, or use live viewport auto-preview on Save).
// Right column: storage target selector — Browser Workspace (OPFS, web default), Local File (.nuocad zip), Local
// Folder (unpacked directory), GitHub (existing repo OR create new repo with root/subdir & template files), Dropbox,
// Google Drive, OneDrive, and S3-compatible, with optimistic-concurrency Conflict resolution (Force Overwrite / Reload).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { screenshotsOf, type ProjectScreenshot } from "../../project/screenshots";
import { THUMB_HEIGHT, THUMB_WIDTH } from "../../runtime/thumbnail";
import {
  dropboxLocator,
  gdriveLocator,
  githubLocator,
  onedriveLocator,
  opfsLocator,
  s3Locator,
  type GitHubRepoSummary,
} from "../../storage/index";
import { errorText } from "../../util/error";
import { saveDesign } from "../file";
import { TEXTURES_MS } from "../paints";
import { useStore } from "../store";
import {
  addOpenDesignScreenshot,
  cloudConnected,
  createGitHubRepoAndSaveDesign,
  DROPBOX_BACKEND_ID,
  GDRIVE_BACKEND_ID,
  getGitHubBackend,
  GITHUB_BACKEND_ID,
  loadDesignFromBackend,
  ONEDRIVE_BACKEND_ID,
  OPFS_BACKEND_ID,
  pinOpenDesignPreview,
  rememberLabel,
  removeOpenDesignScreenshot,
  resetOpenDesignAutoPreview,
  S3_BACKEND_ID,
  saveDesignToBackend,
  saveLocalDirectoryInBrowser,
  useStorageUI,
} from "../storage";
import { CloudAccount } from "./CloudAccount";
import { PreviewViewport, type PreviewViewportHandle } from "../viewport/PreviewViewport";

const FULL_SHOT_WIDTH = 1280;
const FULL_SHOT_HEIGHT = 800;

type TargetTab =
  | typeof OPFS_BACKEND_ID
  | "local-file"
  | "local-dir"
  | typeof GITHUB_BACKEND_ID
  | typeof DROPBOX_BACKEND_ID
  | typeof GDRIVE_BACKEND_ID
  | typeof ONEDRIVE_BACKEND_ID
  | typeof S3_BACKEND_ID;

const TABS: readonly { readonly id: TargetTab; readonly label: string }[] = [
  { id: OPFS_BACKEND_ID, label: "Browser Workspace" },
  { id: "local-file", label: "Local ZIP (.nuocad)" },
  { id: "local-dir", label: "Local Folder" },
  { id: GITHUB_BACKEND_ID, label: "GitHub" },
  { id: DROPBOX_BACKEND_ID, label: "Dropbox" },
  { id: GDRIVE_BACKEND_ID, label: "Google Drive" },
  { id: ONEDRIVE_BACKEND_ID, label: "OneDrive" },
  { id: S3_BACKEND_ID, label: "S3" },
];

/** Where a design of this name goes unless the user types another path: in a cloud folder, and in a repository. */
const cloudPathFor = (name: string) => `/${name || "Untitled"}.nuocad`;
const subdirFor = (name: string) => (name || "part").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");

export function SaveDialog() {
  const open = useStorageUI((s) => s.dialog === "save");
  const close = useStorageUI((s) => s.closeStorageDialog);
  const settings = useStorageUI((s) => s.settings);
  const updateSettings = useStorageUI((s) => s.updateSettings);
  const activeBackend = useStorageUI((s) => s.activeBackend);
  const currentSaved = useStorageUI((s) => s.currentSaved);
  const credentialsRead = useStorageUI((s) => s.credentialsRead);
  const secretsPlain = useStorageUI((s) => s.secretsPlain);
  const doc = useStore((s) => s.doc);
  const designs = useStore((s) => s.designs);

  const previewRef = useRef<PreviewViewportHandle>(null);
  const [tab, setTab] = useState<TargetTab>(OPFS_BACKEND_ID);
  const [name, setName] = useState(doc.name || "Untitled");
  const [opfsFormat, setOpfsFormat] = useState<"directory" | "zip">("directory");
  const [busy, setBusy] = useState(false);
  /** A screenshot is being taken: a Save waits for it. */
  const [shooting, setShooting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ readonly target: string; readonly own: boolean } | null>(null);
  /** Ends the save under way: a service that doesn't answer must not hold the dialog. */
  const stopRef = useRef<AbortController | null>(null);

  // GitHub state (existing repo vs create new repo, root vs subdirectory, unpacked default vs zip)
  const [ghMode, setGhMode] = useState<"existing" | "new">("existing");
  const [ghRepos, setGhRepos] = useState<readonly GitHubRepoSummary[]>([]);
  const [ghReposLoading, setGhReposLoading] = useState(false);
  const [ghSelectedRepo, setGhSelectedRepo] = useState("");
  const [ghBranch, setGhBranch] = useState("main");
  const [ghPlacement, setGhPlacement] = useState<"root" | "subdir">("root");
  const [ghSubdir, setGhSubdir] = useState("");
  const [ghFormat, setGhFormat] = useState<"directory" | "zip">("directory");
  const [ghCommitMsg, setGhCommitMsg] = useState("");
  const [ghNewRepoName, setGhNewRepoName] = useState("");
  const [ghNewRepoDesc, setGhNewRepoDesc] = useState("");
  const [ghNewPrivate, setGhNewPrivate] = useState(false);
  const [ghUseTemplate, setGhUseTemplate] = useState(true);
  const [ghIncludeSessions, setGhIncludeSessions] = useState(false);

  // Cloud path inputs
  const [cloudPath, setCloudPath] = useState("");
  const ghFetchReqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setName(doc.name || "Untitled");
    setGhNewRepoName((doc.name || "nuocad-project").toLowerCase().replace(/[^a-z0-9._-]+/g, "-"));
    setGhSubdir(subdirFor(doc.name));
    setCloudPath(cloudPathFor(doc.name));
    setError(null);
    setConflict(null);
    if (TABS.some((t) => t.id === activeBackend)) setTab(activeBackend as TargetTab);
  }, [open, doc.name, activeBackend]);
  // A place found taken was asked for the design open then: Force Overwrite must not write another one there.
  useEffect(() => setConflict(null), [designs]);

  /** A new name moves the paths made from the old one along, or the Save would replace the design kept under that. */
  const rename = (to: string) => {
    setName(to);
    setCloudPath((p) => (p === cloudPathFor(name) ? cloudPathFor(to) : p));
    setGhSubdir((p) => (p === subdirFor(name) ? subdirFor(to) : p));
  };

  /** Where the fields say to save. Force Overwrite is offered only while it is where the save ran into another design. */
  const target = JSON.stringify([tab, name, opfsFormat, ghMode, ghSelectedRepo, ghBranch, ghPlacement, ghSubdir, ghFormat, cloudPath, settings.s3.endpoint, settings.s3.bucket, settings.s3.prefix]);

  const loadGitHubRepos = useCallback(async () => {
    if (!cloudConnected(useStorageUI.getState().settings, "github")) return setGhRepos([]);
    const req = ++ghFetchReqRef.current;
    setGhReposLoading(true);
    setError(null);
    try {
      const list = await getGitHubBackend().listUserRepos();
      if (req !== ghFetchReqRef.current) return;
      setGhRepos(list);
      if (list.length > 0) {
        setGhSelectedRepo((prev) => {
          if (prev && list.some((r) => r.fullName === prev)) return prev;
          setGhBranch(list[0]!.defaultBranch || "main");
          return list[0]!.fullName;
        });
      }
    } catch (e) {
      if (req === ghFetchReqRef.current) setError(errorText(e));
    } finally {
      if (req === ghFetchReqRef.current) setGhReposLoading(false);
    }
  }, []);

  // Load repositories only when opening the GitHub tab with an existing token (not on every PAT keystroke).
  useEffect(() => {
    if (open && tab === GITHUB_BACKEND_ID) {
      void loadGitHubRepos();
    }
  }, [open, tab, loadGitHubRepos, credentialsRead]);

  /** Closes the dialog, or first cancels the save under way. */
  const dismiss = useCallback(() => {
    if (!busy) close();
    else stopRef.current?.abort();
  }, [busy, close]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open, dismiss]);

  const shotsState = useMemo(
    () => (doc.project ? screenshotsOf(doc.project) : { screenshots: [] as ProjectScreenshot[], preview: { mode: "auto" as const }, warnings: [] }),
    [doc.project],
  );

  const shotUrls = useMemo(() => {
    const out = new Map<string, string>();
    if (!doc.project || typeof URL.createObjectURL !== "function") return out;
    for (const shot of shotsState.screenshots) {
      const bytes = doc.project.files.get(shot.asset);
      if (bytes) out.set(shot.id, URL.createObjectURL(new Blob([bytes as BlobPart], { type: shot.mime })));
    }
    return out;
  }, [doc.project, shotsState.screenshots]);

  useEffect(() => {
    return () => {
      for (const url of shotUrls.values()) URL.revokeObjectURL(url);
    };
  }, [shotUrls]);

  if (!open) return null;

  const captureShot = async (setAsPreview: boolean) => {
    setShooting(true);
    try {
      await takeShot(setAsPreview);
    } finally {
      setShooting(false);
    }
  };

  const takeShot = async (setAsPreview: boolean) => {
    // The view as it is now: it may be turned while images load.
    const cam = previewRef.current?.getCamera(), view = cam ? { camera: cam } : {};
    const from = useStore.getState().designs, another = () => useStore.getState().designs !== from;
    const fullPng = await previewRef.current?.capturePng(FULL_SHOT_WIDTH, FULL_SHOT_HEIGHT, { ...view, texturesMs: TEXTURES_MS });
    if (another()) return setError("another design was opened meanwhile, so no picture was taken");
    if (!fullPng) return setError("Could not capture a preview image from the current viewport.");
    const previewPng = setAsPreview ? ((await previewRef.current?.capturePng(THUMB_WIDTH, THUMB_HEIGHT, view)) ?? fullPng) : undefined;
    if (another()) return setError("another design was opened meanwhile, so no picture was taken");
    const res = addOpenDesignScreenshot({
      pngBytes: fullPng,
      width: FULL_SHOT_WIDTH,
      height: FULL_SHOT_HEIGHT,
      title: `View ${shotsState.screenshots.length + 1}`,
      ...(cam ? { camera: { target: cam.target, yaw: cam.yaw, pitch: cam.pitch, roll: cam.roll, distance: cam.distance, perspective: cam.perspective, fov: cam.fov } } : {}),
      setAsPreview,
      ...(previewPng ? { previewPng } : {}),
    });
    if (!res.ok) setError(res.error);
  };

  /** `saved`: the design the save was of (AppState.designs). */
  const applySaveResult = (saved: number, r: { readonly ok: boolean; readonly error?: string | undefined; readonly code?: string | undefined; readonly own?: boolean | undefined }) => {
    if (r.ok) {
      setConflict(null);
      close();
    } else {
      setError(r.error ?? "Save failed");
      setConflict(r.code === "Conflict" && useStore.getState().designs === saved ? { target, own: r.own === true } : null);
    }
  };

  const handleSave = async (force = false) => {
    setBusy(true);
    setError(null);
    setConflict(null);
    const { signal } = (stopRef.current = new AbortController());
    try {
      // A picture that could not be taken keeps the design's; a design without a body has none.
      const { snapshot, designs: saved } = useStore.getState(), none = snapshot?.bodies.length ? undefined : null;
      const previewPng = shotsState.preview.mode === "auto" ? ((await previewRef.current?.capturePng(THUMB_WIDTH, THUMB_HEIGHT)) ?? none) : undefined;
      // Another design opened meanwhile, by another client: the place chosen is not for it.
      if (useStore.getState().designs !== saved) return setError("another design was opened meanwhile, so nothing was written");
      if (tab === "local-file") {
        const ok = await saveDesign(true, { name: name.trim() || doc.name, previewPng, design: saved });
        if (ok) close();
        return;
      }
      if (tab === "local-dir") {
        const ok = await saveLocalDirectoryInBrowser(previewPng, signal);
        if (ok) close();
        return;
      }
      if (tab === OPFS_BACKEND_ID) {
        const loc = opfsLocator(name || "Untitled", opfsFormat);
        applySaveResult(saved, await saveDesignToBackend(loc, { previewPng, force }, signal));
        return;
      }
      if (tab === GITHUB_BACKEND_ID) {
        const stem = (name.trim() || "design").replace(/\.nuocad$/i, "");
        const subTrimmed = ghSubdir.trim().replace(/^\/+|\/+$/g, "");
        if (ghPlacement === "subdir" && !subTrimmed) {
          return setError("Enter a subdirectory path.");
        }
        const cleanSub =
          ghPlacement === "root"
            ? ghFormat === "zip"
              ? `${stem}.nuocad`
              : ""
            : ghFormat === "zip"
              ? subTrimmed.toLowerCase().endsWith(".nuocad")
                ? subTrimmed
                : `${subTrimmed}/${stem}.nuocad`
              : subTrimmed;
        if (ghMode === "new") {
          if (settings.githubSignIn) return setError("Create the repository on GitHub, then choose it under Existing repository.");
          const repoName = ghNewRepoName.trim();
          if (!repoName) return setError("Enter a repository name.");
          const r = await createGitHubRepoAndSaveDesign(
              {
                name: repoName,
                description: ghNewRepoDesc.trim(),
                private: ghNewPrivate,
                subpath: cleanSub,
                encoding: ghFormat,
                commitMessage: ghCommitMsg.trim() || `Initial commit: ${name.trim() || repoName}`,
                includeSessions: ghIncludeSessions,
                useDefaultTemplate: ghUseTemplate,
              },
              { previewPng },
              signal,
            );
          // Its name may be taken: there is nothing to overwrite then, only another name or an existing repository.
          applySaveResult(saved, r.ok ? r : { ok: false, error: r.error });
          return;
        }
        const parts = ghSelectedRepo.split("/");
        if (parts.length !== 2) return setError("Choose a GitHub repository.");
        const loc = githubLocator(
          { owner: parts[0]!, repo: parts[1]!, branch: ghBranch.trim() || "main", subpath: cleanSub },
          ghFormat,
          name.trim() || parts[1]!,
        );
        applySaveResult(
          saved,
          await saveDesignToBackend(loc, {
            previewPng,
            commitMessage: ghCommitMsg.trim() || `Save ${name.trim() || parts[1]!}`,
            includeSessions: ghIncludeSessions,
            force,
          }, signal),
        );
        return;
      }
      if (tab === DROPBOX_BACKEND_ID) {
        const loc = dropboxLocator(cloudPath.trim() || `/${name.trim() || "Untitled"}.nuocad`, name.trim() || "Untitled");
        applySaveResult(saved, await saveDesignToBackend(loc, { previewPng, force }, signal));
        return;
      }
      if (tab === GDRIVE_BACKEND_ID) {
        const targetName = name.trim() || "Untitled";
        // Reuse Google Drive `fileId` when saving back to the same design to update in place rather than duplicating.
        const existingFileId =
          currentSaved?.locator.backend === GDRIVE_BACKEND_ID &&
          currentSaved.locator.displayName === targetName &&
          typeof currentSaved.locator.params["fileId"] === "string"
            ? currentSaved.locator.params["fileId"]
            : undefined;
        const loc = gdriveLocator({ name: targetName, ...(existingFileId ? { fileId: existingFileId } : {}) });
        applySaveResult(saved, await saveDesignToBackend(loc, { previewPng, force }, signal));
        return;
      }
      if (tab === ONEDRIVE_BACKEND_ID) {
        const loc = onedriveLocator(cloudPath.trim().replace(/^\/+/, "") || `${name.trim() || "Untitled"}.nuocad`);
        applySaveResult(saved, await saveDesignToBackend(loc, { previewPng, force }, signal));
        return;
      }
      if (tab === S3_BACKEND_ID) {
        const key = `${settings.s3.prefix ?? ""}${name.trim() || "Untitled"}.nuocad`;
        const loc = s3Locator(key, settings.s3.bucket, settings.s3.endpoint);
        applySaveResult(saved, await saveDesignToBackend(loc, { previewPng, force }, signal));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleReloadLatest = async () => {
    if (!currentSaved) return;
    setBusy(true);
    setError(null);
    try {
      const r = await loadDesignFromBackend(currentSaved.locator);
      if (r.ok) {
        setConflict(null);
        close();
      } else if (r.error !== "cancelled") {
        setError(r.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const isCloudTab =
    tab === GITHUB_BACKEND_ID ||
    tab === DROPBOX_BACKEND_ID ||
    tab === GDRIVE_BACKEND_ID ||
    tab === ONEDRIVE_BACKEND_ID ||
    tab === S3_BACKEND_ID;

  return (
    <div className="storage-backdrop" role="dialog" aria-modal="true" aria-label="Save Design" onPointerDown={(e) => e.stopPropagation()}>
      <div className="storage-modal save-modal">
        <div className="storage-header">
          <span>Save Design</span>
          <button type="button" className="storage-close" aria-label="Close" onClick={dismiss}>×</button>
        </div>

        <div className="storage-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`storage-tab ${tab === t.id ? "active" : ""}`} onClick={() => (setTab(t.id), setError(null), setConflict(null))}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="save-grid">
          <div className="save-preview-col">
            <div className="save-section-label">
              <span>Preview Image (preview.png)</span>
              <span className="save-hint">
                {shotsState.preview.mode === "pinned" ? "Pinned screenshot" : "Auto-captured from live 3D view below"}
              </span>
            </div>
            <PreviewViewport ref={previewRef} width={440} height={275} />
            <div className="save-shot-actions">
              <button type="button" className="btn" disabled={busy || shooting} onClick={() => void captureShot(false)}>Add Screenshot</button>
              <button type="button" className="btn" disabled={busy || shooting} onClick={() => void captureShot(true)}>Capture &amp; Pin Preview</button>
              {shotsState.preview.mode === "pinned" && (
                <button type="button" className="btn" onClick={resetOpenDesignAutoPreview}>Use Live View</button>
              )}
            </div>
            {shotsState.screenshots.length > 0 && (
              <div className="save-shots-strip">
                {shotsState.screenshots.map((shot) => {
                  const pinned = shotsState.preview.mode === "pinned" && shotsState.preview.screenshotId === shot.id;
                  const url = shotUrls.get(shot.id);
                  return (
                    <div key={shot.id} className={`shot-card ${pinned ? "pinned" : ""}`}>
                      {url && <img src={url} alt={shot.title ?? shot.id} />}
                      <div className="shot-meta">
                        <span>{shot.title ?? shot.id}</span>
                        <div>
                          {!pinned && (
                            <button type="button" title="Use as preview.png" onClick={() => pinOpenDesignPreview(shot.id)}>Pin</button>
                          )}
                          <button type="button" title="Remove screenshot" onClick={() => removeOpenDesignScreenshot(shot.id)}>×</button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="save-form-col">
            <label className="storage-field">
              <span>Design name</span>
              <input value={name} onChange={(e) => rename(e.target.value)} />
            </label>

            {tab === OPFS_BACKEND_ID && (
              <label className="storage-field">
                <span>Format</span>
                <select value={opfsFormat} onChange={(e) => setOpfsFormat(e.target.value as "directory" | "zip")}>
                  <option value="directory">Unpacked directory (fast incremental save)</option>
                  <option value="zip">.nuocad ZIP (max compression)</option>
                </select>
              </label>
            )}

            {tab === "local-file" && (
              <p className="storage-note">Saves a single .nuocad ZIP file at maximum compression with uncompressed preview.png.</p>
            )}

            {tab === "local-dir" && (
              <p className="storage-note">Saves unpacked project files (manifest.json, log.jsonl, preview.png, assets/) into a local folder for debugging or Git.</p>
            )}

            {tab === GITHUB_BACKEND_ID && (
              <div className="storage-group">
                <CloudAccount key={tab} provider="github" action="Load Repos" busy={ghReposLoading} onChange={() => void loadGitHubRepos()} />

                <div className="storage-radio-row">
                  <label><input type="radio" checked={ghMode === "existing"} onChange={() => setGhMode("existing")} /> Existing repository</label>
                  <label><input type="radio" checked={ghMode === "new"} onChange={() => setGhMode("new")} /> Create new repository</label>
                </div>

                {ghMode === "existing" ? (
                  <>
                    <label className="storage-field">
                      <span>Repository {ghReposLoading ? "(loading…)" : ""}</span>
                      <select value={ghSelectedRepo} onChange={(e) => {
                        setGhSelectedRepo(e.target.value);
                        const found = ghRepos.find((r) => r.fullName === e.target.value);
                        if (found) setGhBranch(found.defaultBranch || "main");
                      }}>
                        <option value="">Select a repository…</option>
                        {ghRepos.map((r) => <option key={r.fullName} value={r.fullName}>{r.fullName}{r.private ? " (private)" : ""}</option>)}
                      </select>
                    </label>
                    <label className="storage-field">
                      <span>Branch</span>
                      <input value={ghBranch} onChange={(e) => setGhBranch(e.target.value)} />
                    </label>
                  </>
                ) : settings.githubSignIn ? (
                  <p className="storage-note">
                    A GitHub sign-in doesn't let NuoCAD create repositories.{" "}
                    <a href="https://github.com/new" target="_blank" rel="noopener noreferrer">Create one on GitHub</a> with a README, allow NuoCAD to use it with
                    Choose Repositories…, then pick it under Existing repository.
                  </p>
                ) : (
                  <>
                    <label className="storage-field">
                      <span>New repository name</span>
                      <input value={ghNewRepoName} onChange={(e) => setGhNewRepoName(e.target.value)} />
                    </label>
                    <label className="storage-field">
                      <span>Description</span>
                      <input value={ghNewRepoDesc} onChange={(e) => setGhNewRepoDesc(e.target.value)} placeholder="Optional README description" />
                    </label>
                    <label className="storage-check">
                      <input type="checkbox" checked={ghNewPrivate} onChange={(e) => setGhNewPrivate(e.target.checked)} />
                      <span>Private repository</span>
                    </label>
                    <label className="storage-check">
                      <input type="checkbox" checked={ghUseTemplate} onChange={(e) => setGhUseTemplate(e.target.checked)} />
                      <span>Commit default template (README.md, .gitignore, .gitattributes, .nuocad-ignore)</span>
                    </label>
                  </>
                )}

                <div className="storage-radio-row">
                  <label><input type="radio" checked={ghPlacement === "root"} onChange={() => setGhPlacement("root")} /> Save in repo root</label>
                  <label><input type="radio" checked={ghPlacement === "subdir"} onChange={() => setGhPlacement("subdir")} /> Save in subdirectory</label>
                </div>

                {ghPlacement === "subdir" && (
                  <label className="storage-field">
                    <span>Subdirectory path</span>
                    <input value={ghSubdir} onChange={(e) => setGhSubdir(e.target.value)} placeholder="projects/my-part" />
                  </label>
                )}

                <label className="storage-field">
                  <span>Git format</span>
                  <select value={ghFormat} onChange={(e) => setGhFormat(e.target.value as "directory" | "zip")}>
                    <option value="directory">Unpacked directory (default, diffable)</option>
                    <option value="zip">.nuocad ZIP archive</option>
                  </select>
                </label>

                <label className="storage-field">
                  <span>Commit message</span>
                  <input value={ghCommitMsg} onChange={(e) => setGhCommitMsg(e.target.value)} placeholder={`Save ${name || "design"}`} />
                </label>

                <label className="storage-check">
                  <input type="checkbox" checked={ghIncludeSessions} onChange={(e) => setGhIncludeSessions(e.target.checked)} />
                  <span>Include session tracks (sessions/)</span>
                </label>
              </div>
            )}

            {tab === DROPBOX_BACKEND_ID && (
              <div className="storage-group">
                <CloudAccount key={tab} provider="dropbox" />
                <label className="storage-field">
                  <span>Dropbox path (.nuocad zip)</span>
                  <input value={cloudPath} onChange={(e) => setCloudPath(e.target.value)} placeholder="/design.nuocad" />
                </label>
              </div>
            )}

            {tab === GDRIVE_BACKEND_ID && (
              <div className="storage-group">
                <CloudAccount key={tab} provider="gdrive" />
                <p className="storage-note">Saves as {name || "Untitled"}.nuocad in Google Drive.</p>
              </div>
            )}

            {tab === ONEDRIVE_BACKEND_ID && (
              <div className="storage-group">
                <CloudAccount key={tab} provider="onedrive" />
                <label className="storage-field">
                  <span>OneDrive path (.nuocad zip)</span>
                  <input value={cloudPath} onChange={(e) => setCloudPath(e.target.value)} placeholder="design.nuocad" />
                </label>
              </div>
            )}

            {tab === S3_BACKEND_ID && (
              <div className="storage-group">
                <label className="storage-field">
                  <span>Endpoint URL</span>
                  <input value={settings.s3.endpoint} onChange={(e) => updateSettings({ s3: { ...settings.s3, endpoint: e.target.value } })} placeholder="https://....r2.cloudflarestorage.com" />
                </label>
                <label className="storage-field">
                  <span>Bucket</span>
                  <input value={settings.s3.bucket} onChange={(e) => updateSettings({ s3: { ...settings.s3, bucket: e.target.value } })} />
                </label>
                <label className="storage-field">
                  <span>Region</span>
                  <input value={settings.s3.region} onChange={(e) => updateSettings({ s3: { ...settings.s3, region: e.target.value } })} />
                </label>
                <label className="storage-field">
                  <span>Access Key ID</span>
                  <input value={settings.s3.accessKeyId} onChange={(e) => updateSettings({ s3: { ...settings.s3, accessKeyId: e.target.value } })} />
                </label>
                <label className="storage-field">
                  <span>Secret Access Key</span>
                  <input type="password" value={settings.s3.secretAccessKey} onChange={(e) => updateSettings({ s3: { ...settings.s3, secretAccessKey: e.target.value } })} />
                </label>
              </div>
            )}

            {isCloudTab && (
              <label className="storage-check">
                <input
                  type="checkbox"
                  checked={settings.rememberCredentials}
                  onChange={(e) => updateSettings({ rememberCredentials: e.target.checked })}
                />
                <span>{`${rememberLabel(secretsPlain)} (otherwise kept in memory until the app is closed or reloaded)`}</span>
              </label>
            )}

            {error && (
              <div className="storage-error">
                <div>{error}</div>
                {conflict?.target === target && (
                  <div className="storage-row" style={{ marginTop: 6 }}>
                    <button type="button" className="btn" disabled={busy || shooting} onClick={() => void handleSave(true)}>
                      Force Overwrite
                    </button>
                    {conflict.own && (
                      <button type="button" className="btn" disabled={busy} onClick={() => void handleReloadLatest()}>
                        Reload Latest
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="storage-footer">
          <button type="button" className="btn" onClick={dismiss}>Cancel</button>
          <button type="button" className="btn ok" disabled={busy || shooting} onClick={() => void handleSave(false)}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
