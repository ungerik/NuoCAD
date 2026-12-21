// Save dialog with a live 3D preview viewport (docs/plans/2026-12-21-file-storage.md, Decisions D1–D5):
//
// Left column: live 3D `PreviewViewport` (initialized to current viewport state, usual orbit/pan/zoom/compass widgets &
// keyboard/mouse bindings, zero construction chrome) plus saved screenshots management (save additional screenshots,
// pin any screenshot as `preview.png`, or use live viewport auto-preview on Save).
// Right column: storage target selector — Browser Workspace (OPFS, web default), Local File (.nuocad zip), Local
// Folder (unpacked directory), GitHub (existing repo OR create new repo with root/subdir & template files), Dropbox,
// Google Drive, OneDrive, and S3-compatible.

import { useEffect, useMemo, useRef, useState } from "react";
import { screenshotsOf, type ProjectScreenshot } from "../../project/screenshots";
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
import { useStore } from "../store";
import {
  addOpenDesignScreenshot,
  createGitHubRepoAndSaveDesign,
  DROPBOX_BACKEND_ID,
  GDRIVE_BACKEND_ID,
  getGitHubBackend,
  GITHUB_BACKEND_ID,
  ONEDRIVE_BACKEND_ID,
  OPFS_BACKEND_ID,
  pinOpenDesignPreview,
  removeOpenDesignScreenshot,
  resetOpenDesignAutoPreview,
  S3_BACKEND_ID,
  saveDesignToBackend,
  saveLocalDirectoryInBrowser,
  useStorageUI,
} from "../storage";
import { PreviewViewport, type PreviewViewportHandle } from "../viewport/PreviewViewport";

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

export function SaveDialog() {
  const open = useStorageUI((s) => s.dialog === "save");
  const close = useStorageUI((s) => s.closeStorageDialog);
  const settings = useStorageUI((s) => s.settings);
  const updateSettings = useStorageUI((s) => s.updateSettings);
  const activeBackend = useStorageUI((s) => s.activeBackend);
  const doc = useStore((s) => s.doc);

  const previewRef = useRef<PreviewViewportHandle>(null);
  const [tab, setTab] = useState<TargetTab>(OPFS_BACKEND_ID);
  const [name, setName] = useState(doc.name || "Untitled");
  const [opfsFormat, setOpfsFormat] = useState<"directory" | "zip">("directory");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  useEffect(() => {
    if (!open) return;
    setName(doc.name || "Untitled");
    setGhNewRepoName((doc.name || "nuocad-project").toLowerCase().replace(/[^a-z0-9._-]+/g, "-"));
    setGhSubdir((doc.name || "part").toLowerCase().replace(/[^a-z0-9._-]+/g, "-"));
    setCloudPath(`/${doc.name || "Untitled"}.nuocad`);
    setError(null);
    if (TABS.some((t) => t.id === activeBackend)) setTab(activeBackend as TargetTab);
  }, [open, doc.name, activeBackend]);

  useEffect(() => {
    if (!open || tab !== GITHUB_BACKEND_ID || !settings.githubToken) return;
    let cancelled = false;
    setGhReposLoading(true);
    getGitHubBackend()
      .listUserRepos()
      .then((list) => {
        if (cancelled) return;
        setGhRepos(list);
        if (list.length > 0 && !ghSelectedRepo) {
          setGhSelectedRepo(list[0]!.fullName);
          setGhBranch(list[0]!.defaultBranch || "main");
        }
      })
      .catch((e) => !cancelled && setError(errorText(e)))
      .finally(() => !cancelled && setGhReposLoading(false));
    return () => {
      cancelled = true;
    };
  }, [open, tab, settings.githubToken]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [open, busy, close]);

  const shotsState = useMemo(() => (doc.project ? screenshotsOf(doc.project) : { screenshots: [] as ProjectScreenshot[], preview: { mode: "auto" as const }, warnings: [] }), [doc.project]);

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
    const png = await previewRef.current?.capturePng();
    if (!png) return setError("Could not capture a preview image from the current viewport.");
    const cam = previewRef.current?.getCamera();
    const res = addOpenDesignScreenshot({
      pngBytes: png,
      width: 640,
      height: 400,
      title: `View ${shotsState.screenshots.length + 1}`,
      ...(cam ? { camera: { target: cam.target, yaw: cam.yaw, pitch: cam.pitch, roll: cam.roll, distance: cam.distance, perspective: cam.perspective, fov: cam.fov } } : {}),
      setAsPreview,
    });
    if (!res.ok) setError(res.error);
  };

  const handleSave = async () => {
    setBusy(true);
    setError(null);
    try {
      const previewPng = shotsState.preview.mode === "auto" ? ((await previewRef.current?.capturePng()) ?? null) : undefined;
      if (tab === "local-file") {
        // Apply preview to open project before standard .nuocad download/picker save.
        if (previewPng !== undefined && previewPng !== null) {
          const cur = useStore.getState().doc;
          const files = new Map(cur.project?.files ?? []);
          files.set("preview.png", previewPng);
          useStore.getState().setDoc({ ...cur, name: name.trim() || cur.name, project: { manifest: cur.project?.manifest ?? { format: "nuocad-project/1" }, log: cur.project?.log ?? "", files } });
        }
        const ok = await saveDesign(true);
        if (ok) close();
        return;
      }
      if (tab === "local-dir") {
        const ok = await saveLocalDirectoryInBrowser(previewPng);
        if (ok) close();
        return;
      }
      if (tab === OPFS_BACKEND_ID) {
        const loc = opfsLocator(name || "Untitled", opfsFormat);
        const r = await saveDesignToBackend(loc, { previewPng });
        if (r.ok) close();
        else setError(r.error);
        return;
      }
      if (tab === GITHUB_BACKEND_ID) {
        const cleanSub =
          ghPlacement === "root"
            ? ghFormat === "zip"
              ? `${(name.trim() || "design").replace(/\.nuocad$/i, "")}.nuocad`
              : ""
            : ghFormat === "zip"
              ? `${ghSubdir.trim().replace(/^\/+|\/+$/g, "") || name.trim() || "design"}.nuocad`
              : ghSubdir.trim().replace(/^\/+|\/+$/g, "");
        if (ghMode === "new") {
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
              ...(ghUseTemplate ? {} : { templateFiles: new Map() }),
            },
            { previewPng },
          );
          if (r.ok) close();
          else setError(r.error);
          return;
        }
        const parts = ghSelectedRepo.split("/");
        if (parts.length !== 2) return setError("Choose a GitHub repository.");
        const loc = githubLocator(
          { owner: parts[0]!, repo: parts[1]!, branch: ghBranch.trim() || "main", subpath: cleanSub },
          ghFormat,
          name.trim() || parts[1]!,
        );
        const r = await saveDesignToBackend(loc, {
          previewPng,
          commitMessage: ghCommitMsg.trim() || `Save ${name.trim() || parts[1]!}`,
          includeSessions: ghIncludeSessions,
        });
        if (r.ok) close();
        else setError(r.error);
        return;
      }
      if (tab === DROPBOX_BACKEND_ID) {
        const loc = dropboxLocator(cloudPath.trim() || `/${name.trim() || "Untitled"}.nuocad`, name.trim() || "Untitled");
        const r = await saveDesignToBackend(loc, { previewPng });
        if (r.ok) close();
        else setError(r.error);
        return;
      }
      if (tab === GDRIVE_BACKEND_ID) {
        const loc = gdriveLocator({ name: name.trim() || "Untitled" });
        const r = await saveDesignToBackend(loc, { previewPng });
        if (r.ok) close();
        else setError(r.error);
        return;
      }
      if (tab === ONEDRIVE_BACKEND_ID) {
        const loc = onedriveLocator(cloudPath.trim().replace(/^\/+/, "") || `${name.trim() || "Untitled"}.nuocad`);
        const r = await saveDesignToBackend(loc, { previewPng });
        if (r.ok) close();
        else setError(r.error);
        return;
      }
      if (tab === S3_BACKEND_ID) {
        const key = `${settings.s3.prefix ?? ""}${name.trim() || "Untitled"}.nuocad`;
        const loc = s3Locator(key, settings.s3.bucket);
        const r = await saveDesignToBackend(loc, { previewPng });
        if (r.ok) close();
        else setError(r.error);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="storage-backdrop" role="dialog" aria-modal="true" aria-label="Save Design" onPointerDown={(e) => e.stopPropagation()}>
      <div className="storage-modal save-modal">
        <div className="storage-header">
          <span>Save Design</span>
          <button type="button" className="storage-close" aria-label="Close" disabled={busy} onClick={close}>×</button>
        </div>

        <div className="storage-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`storage-tab ${tab === t.id ? "active" : ""}`} onClick={() => (setTab(t.id), setError(null))}>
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
              <button type="button" className="btn" onClick={() => void captureShot(false)}>Add Screenshot</button>
              <button type="button" className="btn" onClick={() => void captureShot(true)}>Capture &amp; Pin Preview</button>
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
              <input value={name} onChange={(e) => setName(e.target.value)} />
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
              <p className="storage-note">Saves a single `.nuocad` ZIP file at maximum compression with uncompressed `preview.png`.</p>
            )}

            {tab === "local-dir" && (
              <p className="storage-note">Saves unpacked project files (`manifest.json`, `log.jsonl`, `preview.png`, `assets/`) into a local folder for debugging or Git.</p>
            )}

            {tab === GITHUB_BACKEND_ID && (
              <div className="storage-group">
                <label className="storage-field">
                  <span>GitHub Token (PAT)</span>
                  <input type="password" placeholder="github_pat_..." value={settings.githubToken} onChange={(e) => updateSettings({ githubToken: e.target.value })} />
                </label>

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
                      <span>Commit default template (`README.md`, `.gitignore`, `.gitattributes`, `.nuocad-ignore`)</span>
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
                  <span>Include session tracks (`sessions/`)</span>
                </label>
              </div>
            )}

            {tab === DROPBOX_BACKEND_ID && (
              <div className="storage-group">
                <label className="storage-field">
                  <span>Dropbox Access Token</span>
                  <input type="password" value={settings.dropboxToken} onChange={(e) => updateSettings({ dropboxToken: e.target.value })} />
                </label>
                <label className="storage-field">
                  <span>Dropbox path (.nuocad zip)</span>
                  <input value={cloudPath} onChange={(e) => setCloudPath(e.target.value)} placeholder="/design.nuocad" />
                </label>
              </div>
            )}

            {tab === GDRIVE_BACKEND_ID && (
              <div className="storage-group">
                <label className="storage-field">
                  <span>Google Drive Access Token (`drive.file`)</span>
                  <input type="password" value={settings.gdriveToken} onChange={(e) => updateSettings({ gdriveToken: e.target.value })} />
                </label>
                <p className="storage-note">Saves as `{name || "Untitled"}.nuocad` in Google Drive.</p>
              </div>
            )}

            {tab === ONEDRIVE_BACKEND_ID && (
              <div className="storage-group">
                <label className="storage-field">
                  <span>OneDrive Access Token</span>
                  <input type="password" value={settings.onedriveToken} onChange={(e) => updateSettings({ onedriveToken: e.target.value })} />
                </label>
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

            {error && <div className="storage-error">{error}</div>}
          </div>
        </div>

        <div className="storage-footer">
          <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
          <button type="button" className="btn ok" disabled={busy} onClick={() => void handleSave()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
