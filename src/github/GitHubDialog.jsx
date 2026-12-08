import { useEffect, useMemo, useRef, useState } from "react";
import "./github.css";

const gh = window.desktop?.github;

/** Unwraps the { ok, result | error } envelope from the main process. */
async function call(fn, ...args) {
  const r = await fn(...args);
  if (!r.ok) throw new Error(r.error);
  return r.result;
}

const fmtSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function Modal({ title, theme, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={`gh-backdrop excalidraw ${theme === "dark" ? "theme--dark" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {/* stopPropagation keeps typing here from triggering canvas shortcuts */}
      <div className={`gh-modal ${wide ? "gh-modal--wide" : ""}`} role="dialog" aria-label={title} onKeyDown={(e) => e.stopPropagation()}>
        <div className="gh-modal__head">
          <h2>{title}</h2>
          <button className="gh-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------- Settings ----------

export function GitHubSettings({ theme, onClose, onSaved }) {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState({ owner: "", repo: "", branch: "", folder: "", token: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    call(gh.getConfig).then((c) => {
      setCfg(c);
      setForm({ owner: c.owner, repo: c.repo, branch: c.branch, folder: c.folder, token: "" });
    }).catch((e) => setError(e.message));
  }, []);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Accept a pasted repository URL in the owner field ("https://github.com/me/drawings").
  const onOwnerPaste = (e) => {
    const m = e.clipboardData.getData("text").match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)/);
    if (m) {
      e.preventDefault();
      setForm((f) => ({ ...f, owner: m[1], repo: m[2].replace(/\.git$/, "") }));
    }
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      const c = await call(gh.setConfig, form);
      setCfg(c);
      setForm((f) => ({ ...f, token: "", branch: c.branch }));
      setNotice(`Connected as ${c.login} to ${c.owner}/${c.repo} (${c.private ? "private" : "public"} repository).`);
      onSaved?.(c);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    const c = await call(gh.signOut);
    setCfg(c);
    setNotice("Signed out. The token was removed from this computer.");
  };

  return (
    <Modal title="GitHub storage" theme={theme} onClose={onClose}>
      <form className="gh-form" onSubmit={save}>
        <p className="gh-muted">
          Drawings are saved as <code>.excalidraw</code> files in a GitHub repository, so they are backed up, versioned
          and available from any computer. Use a private repository to keep them private.
        </p>
        <div className="gh-row">
          <label>Owner<input value={form.owner} onChange={set("owner")} onPaste={onOwnerPaste} placeholder="your-username" required autoFocus /></label>
          <label>Repository<input value={form.repo} onChange={set("repo")} placeholder="drawings" required /></label>
        </div>
        <div className="gh-row">
          <label>Branch<input value={form.branch} onChange={set("branch")} placeholder="default branch" /></label>
          <label>Folder<input value={form.folder} onChange={set("folder")} placeholder="(repository root)" /></label>
        </div>
        <label>
          Personal access token
          <input
            type="password"
            value={form.token}
            onChange={set("token")}
            placeholder={cfg?.hasToken ? "•••••••• saved — leave empty to keep it" : "github_pat_…"}
            autoComplete="off"
          />
        </label>
        <p className="gh-muted">
          Create a{" "}
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">fine-grained token</a>{" "}
          with access to this repository and <b>Contents: Read and write</b> permission.{" "}
          {cfg && !cfg.secureStorage
            ? "⚠ This system has no keychain available, so the token is stored unencrypted in the app's settings folder."
            : "It is stored encrypted with your system keychain and only sent to GitHub."}
        </p>
        {error && <p className="gh-error">{error}</p>}
        {notice && <p className="gh-ok">{notice}</p>}
        <div className="gh-actions">
          {cfg?.hasToken && <button type="button" className="gh-btn gh-btn--ghost" onClick={signOut}>Sign out{cfg.login ? ` (${cfg.login})` : ""}</button>}
          <span className="gh-spacer" />
          <button type="button" className="gh-btn" onClick={onClose}>Close</button>
          <button type="submit" className="gh-btn gh-btn--primary" disabled={busy}>{busy ? "Checking…" : "Save & connect"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------- Open (browse) ----------

export function GitHubOpen({ theme, onClose, onOpen, onSettings }) {
  const [cfg, setCfg] = useState(null);
  const [files, setFiles] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busyPath, setBusyPath] = useState(null);

  const load = async () => {
    setError(""); setFiles(null);
    try {
      const c = await call(gh.getConfig);
      setCfg(c);
      if (!c.hasToken || !c.owner) return;
      const r = await call(gh.list);
      setFiles(r.files);
      setTruncated(r.truncated);
    } catch (e) {
      setError(e.message);
      setFiles([]);
    }
  };
  useEffect(() => { load(); }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (files || []).filter((f) => f.name.toLowerCase().includes(q));
  }, [files, query]);

  const open = async (f) => {
    setBusyPath(f.path); setError("");
    try {
      await onOpen(await call(gh.read, f.path));
    } catch (e) {
      setError(e.message);
      setBusyPath(null);
    }
  };

  const configured = cfg?.hasToken && cfg?.owner;

  return (
    <Modal title="Open from GitHub" theme={theme} onClose={onClose} wide>
      {cfg && !configured ? (
        <div className="gh-empty">
          <p>Connect a GitHub repository to store and open drawings online.</p>
          <button className="gh-btn gh-btn--primary" onClick={onSettings}>Set up GitHub…</button>
        </div>
      ) : (
        <>
          <div className="gh-toolbar">
            <input className="gh-search" type="search" placeholder="Search drawings…" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
            <button className="gh-btn" onClick={load} title="Refresh">↻</button>
          </div>
          {cfg && (
            <p className="gh-muted">
              {cfg.owner}/{cfg.repo} · {cfg.branch}{cfg.folder ? ` · /${cfg.folder}` : ""} ·{" "}
              <button className="gh-link" onClick={onSettings}>change</button>
            </p>
          )}
          {error && <p className="gh-error">{error}</p>}
          <div className="gh-list">
            {files === null && <p className="gh-muted gh-pad">Loading…</p>}
            {files && shown.length === 0 && (
              <p className="gh-muted gh-pad">{files.length ? "No drawings match your search." : "No drawings in this repository yet. Use GitHub → Save to GitHub As… to add one."}</p>
            )}
            {shown.map((f) => (
              <button key={f.path} className="gh-file" onClick={() => open(f)} disabled={Boolean(busyPath)}>
                <span className="gh-file__name">{f.name.replace(/\.excalidraw$/i, "")}</span>
                <span className="gh-muted">{busyPath === f.path ? "Opening…" : fmtSize(f.size)}</span>
              </button>
            ))}
          </div>
          {truncated && <p className="gh-muted">This repository is very large; some files may not be listed.</p>}
        </>
      )}
    </Modal>
  );
}

// ---------- Save as ----------

export function GitHubSaveAs({ theme, defaultName, onClose, onSave, onSettings }) {
  const [cfg, setCfg] = useState(null);
  const [name, setName] = useState(defaultName || "Untitled");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef(null);

  useEffect(() => {
    call(gh.getConfig).then(setCfg).catch((e) => setError(e.message));
  }, []);
  useEffect(() => { input.current?.select(); }, [cfg]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const path = await call(gh.resolvePath, name);
      const done = await onSave(path);
      if (done) onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (cfg && !(cfg.hasToken && cfg.owner)) {
    return (
      <Modal title="Save to GitHub" theme={theme} onClose={onClose}>
        <div className="gh-empty">
          <p>Connect a GitHub repository to store drawings online.</p>
          <button className="gh-btn gh-btn--primary" onClick={onSettings}>Set up GitHub…</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Save to GitHub" theme={theme} onClose={onClose}>
      <form className="gh-form" onSubmit={submit}>
        <label>
          File name
          <input ref={input} value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        {cfg && (
          <p className="gh-muted">
            Saved as <code>{cfg.folder ? `${cfg.folder}/` : ""}{name.trim().replace(/\.excalidraw$/i, "") || "…"}.excalidraw</code> in{" "}
            {cfg.owner}/{cfg.repo} ({cfg.branch}). Use <code>/</code> for sub-folders.
          </p>
        )}
        {error && <p className="gh-error">{error}</p>}
        <div className="gh-actions">
          <span className="gh-spacer" />
          <button type="button" className="gh-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="gh-btn gh-btn--primary" disabled={busy || !cfg}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}
