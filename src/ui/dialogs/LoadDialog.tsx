// Load / Project Browser dialog with `preview.png` thumbnails (docs/plans/2026-12-21-file-storage.md, Decisions D2–D5):
//
// - Browser Workspace (OPFS) as the web default
// - Local File (.nuocad) and Local Folder (unpacked directory)
// - GitHub: shows authenticated user's repos PLUS an input for any other user's public repo (`owner/repo`).
//   Repos with data in root load directly; repos with projects in subdirectories show a thumbnail grid to choose which
//   directory to load.
// - Dropbox, Google Drive, OneDrive, and S3-compatible backends (all via direct APIs)

import { useCallback, useEffect, useRef, useState } from "react";
import {
  parseGitHubRepoInput,
  type GitHubRepoInspection,
  type GitHubRepoSummary,
  type ProjectLocator,
  type ProjectSummary,
} from "../../storage/index";
import { errorText } from "../../util/error";
import { openDesign } from "../file";
import {
  DROPBOX_BACKEND_ID,
  GDRIVE_BACKEND_ID,
  getGitHubBackend,
  getStorageRegistry,
  GITHUB_BACKEND_ID,
  loadDesignFromBackend,
  loadLocalDirectoryInBrowser,
  ONEDRIVE_BACKEND_ID,
  OPFS_BACKEND_ID,
  S3_BACKEND_ID,
  useStorageUI,
} from "../storage";

type LoadTab =
  | typeof OPFS_BACKEND_ID
  | "local-file"
  | "local-dir"
  | typeof GITHUB_BACKEND_ID
  | typeof DROPBOX_BACKEND_ID
  | typeof GDRIVE_BACKEND_ID
  | typeof ONEDRIVE_BACKEND_ID
  | typeof S3_BACKEND_ID;

const TABS: readonly { readonly id: LoadTab; readonly label: string }[] = [
  { id: OPFS_BACKEND_ID, label: "Browser Workspace" },
  { id: "local-file", label: "Local File" },
  { id: "local-dir", label: "Local Folder" },
  { id: GITHUB_BACKEND_ID, label: "GitHub" },
  { id: DROPBOX_BACKEND_ID, label: "Dropbox" },
  { id: GDRIVE_BACKEND_ID, label: "Google Drive" },
  { id: ONEDRIVE_BACKEND_ID, label: "OneDrive" },
  { id: S3_BACKEND_ID, label: "S3" },
];

function locatorKey(locator: ProjectLocator): string {
  const unique = locator.params["fileId"] ?? locator.params["itemId"] ?? locator.displayPath;
  return `${locator.backend}:${String(unique)}`;
}

function cloudConfigured(tab: LoadTab): boolean {
  const s = useStorageUI.getState().settings;
  if (tab === DROPBOX_BACKEND_ID) return Boolean(s.dropboxToken);
  if (tab === GDRIVE_BACKEND_ID) return Boolean(s.gdriveToken);
  if (tab === ONEDRIVE_BACKEND_ID) return Boolean(s.onedriveToken);
  if (tab === S3_BACKEND_ID) return Boolean(s.s3.endpoint && s.s3.bucket && s.s3.accessKeyId && s.s3.secretAccessKey);
  return true;
}

export function LoadDialog() {
  const open = useStorageUI((s) => s.dialog === "load");
  const close = useStorageUI((s) => s.closeStorageDialog);
  const settings = useStorageUI((s) => s.settings);
  const updateSettings = useStorageUI((s) => s.updateSettings);
  const activeBackend = useStorageUI((s) => s.activeBackend);

  const [tab, setTab] = useState<LoadTab>(OPFS_BACKEND_ID);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // GitHub browser state: authenticated user's repos + public repo input + optional subdirectory picker
  const [ghRepos, setGhRepos] = useState<readonly GitHubRepoSummary[]>([]);
  const [ghPublicInput, setGhPublicInput] = useState("");
  const [ghFilter, setGhFilter] = useState("");
  const [ghInspection, setGhInspection] = useState<GitHubRepoInspection | null>(null);

  // Generation counter guarding against stale responses across tab switches or unmount.
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setGhInspection(null);
    if (TABS.some((t) => t.id === activeBackend)) setTab(activeBackend as LoadTab);
  }, [open, activeBackend]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [open, loading, close]);

  // Invalidate in-flight async work when the dialog closes or unmounts.
  useEffect(() => {
    if (!open) reqIdRef.current++;
    return () => {
      reqIdRef.current++;
    };
  }, [open]);

  // Revoke preview object URLs on unmount or refresh.
  useEffect(() => {
    return () => {
      for (const url of Object.values(previews)) URL.revokeObjectURL(url);
    };
  }, [previews]);

  const hydratePreviews = useCallback(async (items: readonly ProjectSummary[], reqId: number) => {
    if (typeof URL.createObjectURL !== "function") return;
    const reg = getStorageRegistry();
    const next: Record<string, string> = {};
    for (const item of items) {
      if (reqId !== reqIdRef.current) {
        for (const u of Object.values(next)) URL.revokeObjectURL(u);
        return;
      }
      const backend = reg.get(item.locator.backend);
      // Only auto-hydrate previews when the backend supports cheap preview fetches (never download entire ZIP archives per card).
      if (!backend?.capabilities.canFastPreview) continue;
      if (item.locator.backend === GITHUB_BACKEND_ID && item.encoding !== "directory") continue;
      try {
        const png = await reg.readPreview(item.locator);
        if (reqId !== reqIdRef.current) {
          for (const u of Object.values(next)) URL.revokeObjectURL(u);
          return;
        }
        if (png && png.length > 0) {
          next[locatorKey(item.locator)] = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
        }
      } catch {
        // Skip failed preview
      }
    }
    if (reqId === reqIdRef.current) setPreviews(next);
    else for (const u of Object.values(next)) URL.revokeObjectURL(u);
  }, []);

  const refreshList = useCallback(
    async (targetTab: LoadTab, explicit = false) => {
      const reqId = ++reqIdRef.current;
      setLoading(false);
      setError(null);
      setProjects([]);
      setPreviews({});
      setGhInspection(null);
      if (targetTab === "local-file" || targetTab === "local-dir") return;
      if (targetTab === GITHUB_BACKEND_ID) {
        if (!useStorageUI.getState().settings.githubToken) {
          setGhRepos([]);
          return;
        }
        setLoading(true);
        try {
          const repos = await getGitHubBackend().listUserRepos();
          if (reqId === reqIdRef.current) setGhRepos(repos);
        } catch (e) {
          if (reqId === reqIdRef.current) setError(errorText(e));
        } finally {
          if (reqId === reqIdRef.current) setLoading(false);
        }
        return;
      }
      // Avoid flashing an Unauthorized error banner on mount for unconfigured cloud tabs until configured/clicked.
      if (!explicit && !cloudConfigured(targetTab)) return;
      const backend = getStorageRegistry().get(targetTab);
      if (!backend?.list) return;
      setLoading(true);
      try {
        const list = await backend.list();
        if (reqId !== reqIdRef.current) return;
        setProjects(list);
        void hydratePreviews(list, reqId);
      } catch (e) {
        if (reqId === reqIdRef.current) setError(errorText(e));
      } finally {
        if (reqId === reqIdRef.current) setLoading(false);
      }
    },
    [hydratePreviews],
  );

  useEffect(() => {
    if (open) void refreshList(tab, false);
  }, [open, tab, refreshList]);

  if (!open) return null;

  const doLoad = async (locator: ProjectLocator) => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const r = await loadDesignFromBackend(locator);
      if (r.ok) close();
      else if (r.error !== "cancelled") setError(r.error);
    } finally {
      setLoading(false);
    }
  };

  const inspectAndLoadGitHubRepo = async (owner: string, repo: string, branch?: string) => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    setGhInspection(null);
    try {
      const inspected = await getGitHubBackend().inspectRepo({ owner, repo, branch });
      if (reqId !== reqIdRef.current) return;
      if (inspected.kind === "empty") {
        setError(`No NuoCAD project found in ${owner}/${repo} (${inspected.branch}).`);
        return;
      }
      if (inspected.kind === "root" && inspected.projects.length === 1) {
        // Decision D3: repos with data in root load directly!
        const r = await loadDesignFromBackend(inspected.projects[0]!.locator);
        if (r.ok) close();
        else if (r.error !== "cancelled") setError(r.error);
        return;
      }
      // Decision D3: repos with subdirectories show selector with preview thumbnails.
      setGhInspection(inspected);
      setProjects(inspected.projects);
      void hydratePreviews(inspected.projects, reqId);
    } catch (e) {
      if (reqId === reqIdRef.current) setError(errorText(e));
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  };

  const handlePublicRepoOpen = () => {
    const parsed = parseGitHubRepoInput(ghPublicInput);
    if (!parsed) return setError('Enter a repository as "owner/repo" or a GitHub URL.');
    void inspectAndLoadGitHubRepo(parsed.owner, parsed.repo);
  };

  const handleDeleteOpfs = async (locator: ProjectLocator) => {
    const backend = getStorageRegistry().get(OPFS_BACKEND_ID);
    if (!backend?.delete) return;
    if (typeof globalThis.confirm === "function" && !globalThis.confirm(`Delete "${locator.displayName}" from Browser Workspace? This cannot be undone.`)) {
      return;
    }
    setError(null);
    try {
      await backend.delete(locator);
      const cur = useStorageUI.getState().currentSaved;
      if (cur && cur.locator.backend === OPFS_BACKEND_ID && cur.locator.params["key"] === locator.params["key"]) {
        useStorageUI.getState().setCurrentSaved(null);
      }
      void refreshList(OPFS_BACKEND_ID, true);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const filteredRepos = ghRepos.filter((r) => !ghFilter.trim() || r.fullName.toLowerCase().includes(ghFilter.trim().toLowerCase()));
  const isCloudTab =
    tab === DROPBOX_BACKEND_ID || tab === GDRIVE_BACKEND_ID || tab === ONEDRIVE_BACKEND_ID || tab === S3_BACKEND_ID;
  const configured = cloudConfigured(tab);

  return (
    <div className="storage-backdrop" role="dialog" aria-modal="true" aria-label="Load Design" onPointerDown={(e) => e.stopPropagation()}>
      <div className="storage-modal load-modal">
        <div className="storage-header">
          <span>Load Design</span>
          <button type="button" className="storage-close" aria-label="Close" disabled={loading} onClick={close}>×</button>
        </div>

        <div className="storage-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`storage-tab ${tab === t.id ? "active" : ""}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="load-body">
          {tab === "local-file" && (
            <div className="load-local-box">
              <p>Load a `.nuocad` zip archive or bare `.jsonl` log from your computer.</p>
              <button type="button" className="btn ok" onClick={() => { close(); void openDesign(); }}>Choose File…</button>
            </div>
          )}

          {tab === "local-dir" && (
            <div className="load-local-box">
              <p>Load an unpacked NuoCAD project directory (`manifest.json` + `log.jsonl`). Dotfiles, OS hidden files, and `.nuocad-ignore` entries are automatically ignored.</p>
              <button type="button" className="btn ok" onClick={() => { close(); void loadLocalDirectoryInBrowser(); }}>Choose Project Folder…</button>
            </div>
          )}

          {tab === GITHUB_BACKEND_ID && (
            <div className="load-github">
              <div className="load-gh-top">
                <label className="storage-field">
                  <span>GitHub Token (optional for public repos)</span>
                  <div className="storage-row">
                    <input type="password" placeholder="github_pat_..." value={settings.githubToken} onChange={(e) => updateSettings({ githubToken: e.target.value })} />
                    <button type="button" className="btn" onClick={() => void refreshList(GITHUB_BACKEND_ID, true)}>Load My Repos</button>
                  </div>
                </label>
                <label className="storage-field">
                  <span>Open any public repository</span>
                  <div className="storage-row">
                    <input placeholder="owner/repo or https://github.com/owner/repo" value={ghPublicInput} onChange={(e) => setGhPublicInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && handlePublicRepoOpen()} />
                    <button type="button" className="btn ok" disabled={loading} onClick={handlePublicRepoOpen}>Inspect</button>
                  </div>
                </label>
              </div>
              <label className="storage-check">
                <input
                  type="checkbox"
                  checked={settings.rememberCredentials}
                  onChange={(e) => updateSettings({ rememberCredentials: e.target.checked })}
                />
                <span>Remember tokens in browser storage</span>
              </label>

              {ghInspection ? (
                <div className="load-gh-subdirs">
                  <div className="storage-row">
                    <strong>Projects in {ghInspection.owner}/{ghInspection.repo} ({ghInspection.branch})</strong>
                    <button type="button" className="btn" onClick={() => (setGhInspection(null), setProjects([]))}>← Back to repos</button>
                  </div>
                  <ProjectGrid items={projects} previews={previews} onSelect={doLoad} />
                </div>
              ) : (
                <div className="load-gh-repos">
                  {ghRepos.length > 0 && (
                    <input className="load-filter" placeholder="Filter your repositories…" value={ghFilter} onChange={(e) => setGhFilter(e.target.value)} />
                  )}
                  {filteredRepos.length === 0 ? (
                    <p className="storage-note">
                      {settings.githubToken ? (loading ? "Loading repositories…" : "No repositories matched.") : "Add a GitHub token to list your repositories, or enter any public owner/repo above."}
                    </p>
                  ) : (
                    <div className="repo-list">
                      {filteredRepos.map((r) => (
                        <button key={r.fullName} type="button" className="repo-row" onClick={() => void inspectAndLoadGitHubRepo(r.owner, r.repo, r.defaultBranch)}>
                          <span className="repo-name">{r.fullName}{r.private ? " 🔒" : ""}</span>
                          <span className="repo-desc">{r.description || r.defaultBranch}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {isCloudTab && (
            <div className="load-cloud-creds">
              {tab === DROPBOX_BACKEND_ID && (
                <div className="storage-row">
                  <input type="password" placeholder="Dropbox access token" value={settings.dropboxToken} onChange={(e) => updateSettings({ dropboxToken: e.target.value })} />
                  <button type="button" className="btn" onClick={() => void refreshList(tab, true)}>Refresh</button>
                </div>
              )}
              {tab === GDRIVE_BACKEND_ID && (
                <div className="storage-row">
                  <input type="password" placeholder="Google Drive access token (drive.file)" value={settings.gdriveToken} onChange={(e) => updateSettings({ gdriveToken: e.target.value })} />
                  <button type="button" className="btn" onClick={() => void refreshList(tab, true)}>Refresh</button>
                </div>
              )}
              {tab === ONEDRIVE_BACKEND_ID && (
                <div className="storage-row">
                  <input type="password" placeholder="OneDrive access token" value={settings.onedriveToken} onChange={(e) => updateSettings({ onedriveToken: e.target.value })} />
                  <button type="button" className="btn" onClick={() => void refreshList(tab, true)}>Refresh</button>
                </div>
              )}
              {tab === S3_BACKEND_ID && (
                <div className="storage-group">
                  <div className="storage-row">
                    <input placeholder="Endpoint URL" value={settings.s3.endpoint} onChange={(e) => updateSettings({ s3: { ...settings.s3, endpoint: e.target.value } })} />
                    <input placeholder="Bucket" value={settings.s3.bucket} onChange={(e) => updateSettings({ s3: { ...settings.s3, bucket: e.target.value } })} />
                    <input placeholder="Region" value={settings.s3.region} onChange={(e) => updateSettings({ s3: { ...settings.s3, region: e.target.value } })} />
                  </div>
                  <div className="storage-row">
                    <input placeholder="Access Key ID" value={settings.s3.accessKeyId} onChange={(e) => updateSettings({ s3: { ...settings.s3, accessKeyId: e.target.value } })} />
                    <input type="password" placeholder="Secret Access Key" value={settings.s3.secretAccessKey} onChange={(e) => updateSettings({ s3: { ...settings.s3, secretAccessKey: e.target.value } })} />
                    <button type="button" className="btn" onClick={() => void refreshList(tab, true)}>Refresh</button>
                  </div>
                </div>
              )}
              <label className="storage-check">
                <input
                  type="checkbox"
                  checked={settings.rememberCredentials}
                  onChange={(e) => updateSettings({ rememberCredentials: e.target.checked })}
                />
                <span>Remember tokens in browser storage</span>
              </label>
            </div>
          )}

          {tab !== "local-file" && tab !== "local-dir" && tab !== GITHUB_BACKEND_ID && (
            loading ? (
              <p className="storage-note">Loading…</p>
            ) : isCloudTab && !configured ? (
              <p className="storage-note">Enter your credentials above and click Refresh to list saved designs.</p>
            ) : projects.length === 0 ? (
              <p className="storage-note">No saved designs found here yet.</p>
            ) : (
              <ProjectGrid
                items={projects}
                previews={previews}
                onSelect={doLoad}
                {...(tab === OPFS_BACKEND_ID ? { onDelete: handleDeleteOpfs } : {})}
              />
            )
          )}

          {error && <div className="storage-error">{error}</div>}
        </div>

        <div className="storage-footer">
          <button type="button" className="btn" disabled={loading} onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}

function ProjectGrid({
  items,
  previews,
  onSelect,
  onDelete,
}: {
  readonly items: readonly ProjectSummary[];
  readonly previews: Readonly<Record<string, string>>;
  readonly onSelect: (locator: ProjectLocator) => void;
  readonly onDelete?: (locator: ProjectLocator) => void;
}) {
  return (
    <div className="project-grid">
      {items.map((item) => {
        const cardKey = locatorKey(item.locator);
        const thumb = previews[cardKey];
        return (
          <div
            key={cardKey}
            className="project-card"
            role="button"
            tabIndex={0}
            onClick={() => onSelect(item.locator)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(item.locator);
              }
            }}
          >
            <div className="project-thumb">
              {thumb ? <img src={thumb} alt={item.name} /> : <span className="project-no-thumb">No preview</span>}
              <span className="project-badge">{item.encoding === "directory" ? "DIR" : "ZIP"}</span>
            </div>
            <div className="project-card-foot">
              <div className="project-card-title" title={item.locator.displayPath}>{item.name}</div>
              {onDelete && (
                <button
                  type="button"
                  className="project-del"
                  title="Delete from Browser Workspace"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(item.locator);
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  ×
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
