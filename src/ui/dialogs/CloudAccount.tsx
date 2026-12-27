// A storage service's account in the Save and Open dialogs: Connect, waiting for the service's page, connected. Where
// this page can't sign in (canSignIn) a field for an access token takes its place; GitHub has the field beside Connect
// too, since a personal access token can reach what the GitHub App can't (create a repository, one it isn't installed on).

import { useEffect, useRef, useState } from "react";
import { GITHUB_DEVICE_PAGE, GITHUB_INSTALL_PAGE, SIGN_IN_PROVIDERS, type SignInProvider } from "../../storage/signIn";
import { errorText } from "../../util/error";
import { canSignIn } from "../cloudSignIn";
import { desktop } from "../desktop";
import { connectCloud, disconnectCloud, SIGN_IN_KEYS, TOKEN_KEYS, useStorageUI } from "../storage";

const TOKEN_LABELS: Readonly<Record<SignInProvider, string>> = {
  dropbox: "Dropbox access token",
  onedrive: "OneDrive access token",
  gdrive: "Google Drive access token (drive.file)",
  github: "GitHub personal access token",
};

export function CloudAccount({ provider, onChange, action = "Refresh", busy = false }: {
  readonly provider: SignInProvider;
  /** The account changed, or the user asks for its contents again (the button `action`). */
  readonly onChange?: () => void;
  readonly action?: string;
  readonly busy?: boolean;
}) {
  const { label } = SIGN_IN_PROVIDERS[provider];
  const signedIn = useStorageUI((s) => s.settings[SIGN_IN_KEYS[provider]] !== null);
  const token = useStorageUI((s) => s.settings[TOKEN_KEYS[provider]]);
  const updateSettings = useStorageUI((s) => s.updateSettings);
  const [waiting, setWaiting] = useState(false);
  /** The code to type into GitHub's page, once GitHub gave one. */
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  // The dialog closed or shows another service: nobody waits for this one any more.
  useEffect(() => () => abort.current?.abort(), []);

  const connect = async () => {
    const a = new AbortController();
    abort.current = a;
    setWaiting(true);
    setCode(null);
    setError(null);
    try {
      await connectCloud(provider, a.signal, (c) => abort.current === a && setCode(c));
      if (!a.signal.aborted) onChange?.();
    } catch (e) {
      if (!a.signal.aborted) setError(errorText(e));
    } finally {
      if (abort.current === a) setWaiting(false);
    }
  };
  const openGitHub = () => {
    if (code) void navigator.clipboard?.writeText(code).catch(() => undefined);
    window.open(GITHUB_DEVICE_PAGE, "_blank", "noopener");
  };
  const again = onChange && <button type="button" className="btn" disabled={busy} onClick={onChange}>{busy ? "Loading…" : action}</button>;
  const tokenField = (
    <label className="storage-field">
      <span>{TOKEN_LABELS[provider]}</span>
      <div className="storage-row">
        <input type="password" placeholder={provider === "github" ? "github_pat_..." : undefined} value={token} onChange={(e) => updateSettings({ [TOKEN_KEYS[provider]]: e.target.value })} />
        {again}
      </div>
    </label>
  );
  if (!signedIn && !canSignIn(provider)) return tokenField;

  return (
    <div className="storage-group">
      <div className="storage-row">
        {signedIn ? (
          <>
            <span className="cloud-account">Connected to {label}</span>
            {provider === "github" && <button type="button" className="btn" onClick={() => window.open(GITHUB_INSTALL_PAGE, "_blank", "noopener")}>Choose Repositories…</button>}
            {again}
            <button type="button" className="btn" onClick={() => (disconnectCloud(provider), onChange?.())}>Disconnect</button>
          </>
        ) : waiting ? (
          <>
            <span className="cloud-account" role="status">
              {provider !== "github" ? `Finish signing in to ${label} in the browser window…` : code ? <>Enter this code on GitHub: <strong className="cloud-code">{code}</strong></> : "Asking GitHub for a code…"}
            </span>
            {code && <button type="button" className="btn ok" onClick={openGitHub}>Copy Code and Open GitHub</button>}
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>Cancel</button>
          </>
        ) : (
          <button type="button" className="btn ok" onClick={() => void connect()}>Connect to {label}</button>
        )}
      </div>
      <p className="storage-note">
        {provider === "github"
          ? "NuoCAD can only use the repositories you choose for it on GitHub, and only the files in them."
          : provider === "gdrive"
          ? `NuoCAD can only use the files it made in your Google Drive. It can't see your other files.${desktop() ? "" : " In the browser, Google ends the connection after an hour; then connect again."}`
          : `NuoCAD can only use its own folder in your ${label}, inside Apps. It can't see your other files.`}
      </p>
      {error && <div className="storage-error" role="alert">{error}</div>}
      {provider === "github" && !signedIn && !waiting && (
        <details className="cloud-token" open={token !== ""}>
          <summary>Use a personal access token instead</summary>
          {tokenField}
        </details>
      )}
    </div>
  );
}
