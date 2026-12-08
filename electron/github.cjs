/**
 * GitHub storage for drawings, kept in the main process so the access token never
 * reaches the web page. The token is encrypted with the OS keychain (safeStorage).
 *
 * Drawings are ordinary `.excalidraw` files in a repository folder, written with the
 * GitHub "contents" API, so every save is a commit and older versions stay in history.
 */
const { app, net, safeStorage } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");

// Overridable for tests and for GitHub Enterprise (e.g. https://ghe.example.com/api/v3).
const API = (process.env.INKBOARD_GITHUB_API || "https://api.github.com").replace(/\/+$/, "");
const EXT = ".excalidraw";

const configFile = () => path.join(app.getPath("userData"), "github.json");

/** @type {{owner?:string, repo?:string, branch?:string, folder?:string, token?:string, login?:string} | null} */
let cache = null;

async function loadConfig() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(await fs.readFile(configFile(), "utf8"));
    let token;
    if (raw.tokenEnc) {
      const buf = Buffer.from(raw.tokenEnc, "base64");
      token = raw.encrypted ? safeStorage.decryptString(buf) : buf.toString("utf8");
    }
    cache = { owner: raw.owner, repo: raw.repo, branch: raw.branch, folder: raw.folder ?? "", login: raw.login, token };
  } catch {
    cache = {};
  }
  return cache;
}

async function saveConfig(cfg) {
  const encrypted = safeStorage.isEncryptionAvailable();
  const tokenEnc = cfg.token
    ? (encrypted ? safeStorage.encryptString(cfg.token) : Buffer.from(cfg.token, "utf8")).toString("base64")
    : undefined;
  const { token, ...rest } = cfg;
  await fs.mkdir(path.dirname(configFile()), { recursive: true });
  await fs.writeFile(configFile(), JSON.stringify({ ...rest, tokenEnc, encrypted }, null, 2), { mode: 0o600 });
  cache = { ...cfg };
}

class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(token, method, url, body) {
  const res = await net.fetch(`${API}${url}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Inkboard",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data?.message || `${res.status} ${res.statusText}`;
    const hint =
      res.status === 401 ? " — the token is invalid or expired." :
      res.status === 403 ? " — the token lacks permission (it needs Contents: read & write on this repository)." :
      res.status === 404 ? " — not found, or the token can't see this repository." : "";
    throw new GitHubError(`GitHub: ${msg}${hint}`, res.status);
  }
  return data;
}

const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
const cleanFolder = (f) => (f || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");

function requireConfig(cfg) {
  if (!cfg.token || !cfg.owner || !cfg.repo) {
    throw new GitHubError("GitHub isn't set up yet. Open GitHub → GitHub Settings… first.", 0);
  }
}

/** Public view of the config (never includes the token). */
async function getConfig() {
  const cfg = await loadConfig();
  return {
    owner: cfg.owner || "",
    repo: cfg.repo || "",
    branch: cfg.branch || "",
    folder: cfg.folder || "",
    login: cfg.login || "",
    hasToken: Boolean(cfg.token),
    secureStorage: safeStorage.isEncryptionAvailable(),
  };
}

/** Validates the settings against GitHub, then stores them. A blank token keeps the saved one. */
async function setConfig({ owner, repo, branch, folder, token }) {
  const current = await loadConfig();
  const tok = (token || "").trim() || current.token;
  owner = (owner || "").trim();
  repo = (repo || "").trim().replace(/\.git$/, "");
  if (!tok) throw new GitHubError("Enter a personal access token.", 0);
  if (!owner || !repo) throw new GitHubError("Enter the repository owner and name.", 0);

  const user = await request(tok, "GET", "/user");
  const info = await request(tok, "GET", `/repos/${enc(owner)}/${enc(repo)}`);
  if (info.permissions && !info.permissions.push) {
    throw new GitHubError(`Your account (${user.login}) can't write to ${owner}/${repo}.`, 403);
  }
  const cfg = {
    owner: info.owner?.login || owner,
    repo: info.name || repo,
    branch: (branch || "").trim() || info.default_branch || "main",
    folder: cleanFolder(folder),
    login: user.login,
    token: tok,
  };
  await saveConfig(cfg);
  return { ...(await getConfig()), private: info.private };
}

async function signOut() {
  const cfg = await loadConfig();
  await saveConfig({ ...cfg, token: undefined, login: undefined });
  return getConfig();
}

/** Lists every .excalidraw file under the configured folder (recursively). */
async function list() {
  const cfg = await loadConfig();
  requireConfig(cfg);
  let tree;
  try {
    tree = await request(cfg.token, "GET", `/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/git/trees/${enc(cfg.branch)}?recursive=1`);
  } catch (err) {
    // A brand-new repository (no commits) or a missing branch simply has no drawings yet.
    if (err.status === 409 || err.status === 404) return { files: [], truncated: false };
    throw err;
  }
  const prefix = cfg.folder ? `${cfg.folder}/` : "";
  const files = (tree.tree || [])
    .filter((n) => n.type === "blob" && n.path.toLowerCase().endsWith(EXT) && n.path.startsWith(prefix))
    .map((n) => ({ path: n.path, name: n.path.slice(prefix.length), size: n.size, sha: n.sha }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { files, truncated: Boolean(tree.truncated) };
}

const htmlUrl = (cfg, p) => `https://github.com/${cfg.owner}/${cfg.repo}/blob/${enc(cfg.branch)}/${enc(p)}`;

/** Reads a drawing. Returns its text plus the blob sha needed to save it back safely. */
async function read(filePath) {
  const cfg = await loadConfig();
  requireConfig(cfg);
  const meta = await request(cfg.token, "GET",
    `/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/contents/${enc(filePath)}?ref=${encodeURIComponent(cfg.branch)}`);
  let contents;
  if (meta.encoding === "base64" && meta.content) {
    contents = Buffer.from(meta.content, "base64").toString("utf8");
  } else {
    // Files over 1 MB come without inline content; fetch them through the blob API.
    const blob = await request(cfg.token, "GET", `/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/git/blobs/${meta.sha}`);
    contents = Buffer.from(blob.content, "base64").toString("utf8");
  }
  return { path: meta.path, sha: meta.sha, contents, htmlUrl: htmlUrl(cfg, meta.path), repo: `${cfg.owner}/${cfg.repo}` };
}

/** Current sha of a file, or null if it doesn't exist. */
async function currentSha(cfg, filePath) {
  try {
    const meta = await request(cfg.token, "GET",
      `/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/contents/${enc(filePath)}?ref=${encodeURIComponent(cfg.branch)}`);
    return meta.sha;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** Turns a user-typed name into a repository path inside the configured folder. */
async function resolvePath(name) {
  const cfg = await loadConfig();
  let p = (name || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
  p = p.split("/").filter((s) => s && s !== "." && s !== "..").join("/");
  if (!p) throw new GitHubError("Enter a file name.", 0);
  if (!p.toLowerCase().endsWith(EXT)) p += EXT;
  return cfg.folder ? `${cfg.folder}/${p}` : p;
}

/**
 * Writes a drawing as a commit.
 * - sha: the version this edit was based on (null for a new file).
 * - overwrite: ignore remote changes and replace whatever is on GitHub.
 * Returns { conflict: true } if the file changed on GitHub (or already exists) and overwrite is false.
 */
async function write({ path: filePath, contents, sha, overwrite }) {
  const cfg = await loadConfig();
  requireConfig(cfg);
  const remoteSha = await currentSha(cfg, filePath);
  if (remoteSha && remoteSha !== sha && !overwrite) {
    return { conflict: true, exists: true, path: filePath };
  }
  const name = path.posix.basename(filePath);
  const res = await request(cfg.token, "PUT", `/repos/${enc(cfg.owner)}/${enc(cfg.repo)}/contents/${enc(filePath)}`, {
    message: remoteSha ? `Update ${name}` : `Add ${name}`,
    content: Buffer.from(contents, "utf8").toString("base64"),
    branch: cfg.branch,
    ...(remoteSha ? { sha: remoteSha } : {}),
  });
  return {
    path: res.content.path,
    sha: res.content.sha,
    htmlUrl: htmlUrl(cfg, res.content.path),
    repo: `${cfg.owner}/${cfg.repo}`,
    commitUrl: res.commit?.html_url,
  };
}

/** Registers IPC handlers. Errors come back as { error } so the page can show them nicely. */
function registerGitHubIpc(ipcMain, onDocument) {
  const wrap = (fn) => async (e, arg) => {
    try {
      const result = await fn(arg, e);
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err.message || String(err), status: err.status ?? null };
    }
  };
  ipcMain.handle("gh:get-config", wrap(() => getConfig()));
  ipcMain.handle("gh:set-config", wrap((cfg) => setConfig(cfg || {})));
  ipcMain.handle("gh:sign-out", wrap(() => signOut()));
  ipcMain.handle("gh:list", wrap(() => list()));
  ipcMain.handle("gh:resolve-path", wrap((name) => resolvePath(name)));
  ipcMain.handle("gh:read", wrap(async (p, e) => {
    const r = await read(p);
    onDocument(e.sender, r);
    return r;
  }));
  ipcMain.handle("gh:write", wrap(async (args, e) => {
    const r = await write(args || {});
    if (!r.conflict) onDocument(e.sender, r);
    return r;
  }));
}

module.exports = { registerGitHubIpc };
