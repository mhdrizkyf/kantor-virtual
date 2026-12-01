// Klien baca-saja untuk Multica Cloud API. Hanya dipakai di server (token tidak pernah dikirim ke browser).
import "server-only";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { digest } from "./digest";
import type { OfficeSchedule } from "./office-schedule";
import { mapLimit } from "./concurrency";
import { readJsonFile, writeJsonAtomic } from "./json-store";

export type Agent = {
  id: string; name: string; description: string; avatar_url: string | null;
  runtime_id: string; status: string; model: string; archived_at: string | null; thinking_level?: string | null;
};
/** Worker yang sementara dipindah ke mesin AI lain karena kuota mesin aslinya habis. */
export type Moved = Record<string, { from: string; to: string; at: string; resetAt: string | null; model: string; thinking: string }>;
export type Project = { id: string; title: string; icon: string | null; status: string; due_date: string | null; issue_count: number; done_count: number };
export type Runtime = { id: string; name: string; provider: string; status: string; last_seen_at: string; owner_id: string; visibility?: string; shared_with?: unknown[] };
export type Issue = {
  id: string; identifier: string; title: string; status: string; status_category?: string; status_name?: string;
  priority: string; due_date: string | null; start_date: string | null; project_id: string | null;
  assignee_type: "agent" | "member" | null; assignee_id: string | null; updated_at: string; last_activity_at: string; created_at?: string;
  metadata?: Record<string, unknown>;
};
export type Run = {
  id: string; agent_id: string; issue_id: string | null; status: string; error: string | null; failure_reason?: string | null;
  created_at: string; started_at: string | null; completed_at: string | null; runtime_id: string;
};
export type Member = { id: string; user_id: string; name: string; email: string; role: string };

const API = process.env.MULTICA_API_URL || "https://api.multica.ai";
export const APP_URL = process.env.MULTICA_APP_URL || "https://multica.ai";

/** Token: MULTICA_TOKEN, atau (hanya saat lokal) login Multica Desktop di laptop ini. */
function token(): string {
  if (process.env.MULTICA_TOKEN) return process.env.MULTICA_TOKEN;
  // Saat berjalan di laptop sendiri (bukan hosting), pakai login Multica Desktop pemilik laptop.
  if (!process.env.NETLIFY && !process.env.VERCEL) {
    const dir = join(homedir(), ".multica", "profiles");
    if (existsSync(dir)) {
      for (const p of readdirSync(dir)) {
        const f = join(dir, p, "config.json");
        if (!existsSync(f)) continue;
        try {
          const cfg = JSON.parse(readFileSync(f, "utf8"));
          if (cfg.token && String(cfg.server_url || "").startsWith(API)) return cfg.token;
        } catch { /* lewati profil rusak */ }
      }
    }
  }
  throw new Error("Not signed in to Multica on this laptop. Open Multica Desktop, sign in, then reload the page.");
}

async function call<T>(method: string, path: string, workspaceId?: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token()}`, Accept: "application/json" };
  if (workspaceId) headers["X-Workspace-ID"] = workspaceId;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(API + path, {
    method,
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => "");
    throw new Error(`Multica ${method} ${path} → ${res.status} ${msg.slice(0, 200)}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}
const get = <T,>(path: string, workspaceId?: string) => call<T>("GET", path, workspaceId);

export type Workspace = { id: string; name: string; slug: string };
/** Semua workspace yang bisa dibuka akun ini (= gedung kantor). */
let wsList: { at: number; data: Workspace[] } | null = null;
export async function workspaces(): Promise<Workspace[]> {
  if (wsList && Date.now() - wsList.at < 60_000) return wsList.data;
  const wss = list<Workspace>(await get("/api/workspaces"), "workspaces");
  if (!wss.length) throw new Error("This account has no Multica workspace yet.");
  wsList = { at: Date.now(), data: wss };
  return wss;
}
/** Workspace yang dipilih (id atau slug); kalau kosong, yang pertama. */
export async function workspace(pick?: string | null): Promise<Workspace> {
  const wss = await workspaces();
  return wss.find(w => w.id === pick || w.slug === pick) ?? wss.find(w => w.id === process.env.MULTICA_WORKSPACE_ID) ?? wss[0];
}

export type Attachment = { id: string; filename: string; url: string; download_url: string; content_type?: string; created_at?: string; uploader_type?: string; uploader_id?: string };
export type Comment = {
  id: string; author_type: "agent" | "member" | string; author_id: string; content: string; type: string;
  parent_id: string | null; created_at: string; attachments?: Attachment[]; deleted_at?: string;
};
export type IssueFull = Issue & { description: string | null; metadata?: Record<string, unknown> };

export async function issueDetail(id: string, wsPick?: string | null) {
  const ws = await workspace(wsPick);
  const [issue, comments, attachments, me] = await Promise.all([
    get<IssueFull>(`/api/issues/${id}`, ws.id),
    get<unknown>(`/api/issues/${id}/comments`, ws.id).then(d => list<Comment>(d, "comments")),
    get<unknown>(`/api/issues/${id}/attachments`, ws.id).then(d => list<Attachment>(d, "attachments")).catch(() => [] as Attachment[]),
    get<{ id: string; name: string }>("/api/me"),
  ]);
  return { issue, comments, attachments, me };
}

export async function addComment(wsPick: string | null | undefined, issueId: string, content: string, suppressAgentIds: string[] = [], attachmentIds: string[] = [], parentId?: string | null) {
  const ws = await workspace(wsPick);
  return call("POST", `/api/issues/${issueId}/comments`, ws.id, {
    content,
    type: "comment",
    suppress_agent_ids: suppressAgentIds,
    attachment_ids: attachmentIds,
    ...(parentId ? { parent_id: parentId } : {}),
  });
}

/** Run yang sedang berjalan / antre untuk satu task. */
export async function activeRuns(wsPick: string | null | undefined, issueId: string) {
  const ws = await workspace(wsPick);
  return get<unknown>(`/api/issues/${issueId}/active-task`, ws.id).then(d => list<Run>(d, "tasks")).catch(() => [] as Run[]);
}

/** Unggah satu file ke Multica (opsional langsung ke sebuah task). */
export async function uploadFile(wsPick: string | null | undefined, file: File, issueId?: string) {
  const ws = await workspace(wsPick);
  const form = new FormData();
  form.append("file", file, file.name);
  if (issueId) form.append("issue_id", issueId);
  const res = await fetch(API + "/api/upload-file", { method: "POST", headers: { Authorization: `Bearer ${token()}`, "X-Workspace-ID": ws.id }, body: form });
  if (!res.ok) throw new Error(`Uploading ${file.name} failed (${res.status}) ${(await res.text().catch(() => "")).slice(0, 150)}`);
  return res.json() as Promise<{ id: string; filename: string; url: string }>;
}

/** Siapa yang sedang membuka kantor (detak tiap 2 menit dari app yang terbuka).
 *  Disimpan di metadata sebuah task tersembunyi, satu key per orang: semua anggota boleh menulisnya
 *  (pengaturan workspace hanya boleh diubah owner/admin, jadi detak anggota biasa dulu ditolak diam-diam). */
export const PRESENCE_TAG = "kantor_presence";
export const PRESENCE_TITLE = "🟢 Virtual Office · who's in";
const seenKey = (userId: string) => `kantor_seen_${userId.replace(/[^0-9a-zA-Z]/g, "_")}`;
const presenceIssueId = new Map<string, string>();
const isPresence = (i: Issue) => !!(i.metadata ?? {})[PRESENCE_TAG] || i.title === PRESENCE_TITLE;
/** Task tersembunyi milik Virtual Office (chat antar orang, papan kehadiran): tidak pernah tampil sebagai pekerjaan. */
export const isHiddenIssue = (i: Issue) => isPresence(i) || isReminder(i) || !!(i.metadata ?? {}).kantor_dm || i.title.startsWith("💬 Chat");
/** A Telegram reminder (see lib/reminders.ts): kept out of the board and the office. */
export const REMIND_PREFIX = "⏰";
export const isReminder = (i: Issue) => i.title.startsWith(REMIND_PREFIX) || !!(i.metadata ?? {}).kantor_remind_at;

async function presenceIssue(wsId: string) {
  const hit = presenceIssueId.get(wsId);
  if (hit) return hit;
  const found = (await allIssues(wsId)).filter(isPresence).sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""))[0];
  let id = found?.id;
  if (!id) {
    id = (await createIssue(wsId, {
      title: PRESENCE_TITLE, status: "backlog", priority: "none",
      description: "Used by Virtual Office to show who has the office open. Please leave it unassigned and in backlog.",
    })).id;
    await setIssueMeta(wsId, id, PRESENCE_TAG, "1");
  }
  presenceIssueId.set(wsId, id);
  return id;
}

export async function heartbeat(wsPick: string | null | undefined, name: string) {
  const ws = await workspace(wsPick);
  const [mine, id] = await Promise.all([me(), presenceIssue(ws.id)]);
  try { await setIssueMeta(ws.id, id, seenKey(mine.id), `${new Date().toISOString()}|${name}`); }
  catch (e) { presenceIssueId.delete(ws.id); throw e; } // task-nya mungkin dihapus: cari/buat ulang di detak berikutnya
}

/** Kapan tiap orang terakhir membuka kantor: { nama: waktu ISO }. */
export async function presence(wsPick?: string | null, issues?: Issue[], workspaceSettings?: Record<string, unknown>): Promise<Record<string, string>> {
  const ws = await workspace(wsPick);
  const out: Record<string, string> = {};
  const put = (name: string, at: string) => { if (name && at && (!out[name] || at > out[name])) out[name] = at; };
  // Data lama (dari pengaturan workspace) tetap dibaca supaya tidak hilang.
  const settings = workspaceSettings ?? (await get<{ settings?: Record<string, unknown> | null }>(`/api/workspaces/${ws.id}`, ws.id).catch(() => ({ settings: null }))).settings ?? {};
  for (const [n, at] of Object.entries((settings.kantor_presence as Record<string, string>) ?? {})) put(n, at);
  for (const i of (issues ?? await allIssues(ws.id)).filter(isPresence)) {
    for (const [k, v] of Object.entries(i.metadata ?? {})) {
      if (!k.startsWith("kantor_seen_") || typeof v !== "string") continue;
      const bar = v.indexOf("|");
      if (bar > 0) put(v.slice(bar + 1), v.slice(0, bar));
    }
  }
  return out;
}
export async function updateIssue(wsPick: string | null | undefined, issueId: string, patch: Record<string, unknown>) {
  const ws = await workspace(wsPick);
  return call("PUT", `/api/issues/${issueId}`, ws.id, patch);
}
export async function setIssueMeta(wsPick: string | null | undefined, issueId: string, key: string, value: unknown) {
  const ws = await workspace(wsPick);
  return call("PUT", `/api/issues/${issueId}/metadata/${encodeURIComponent(key)}`, ws.id, { value });
}
export async function createIssue(wsPick: string | null | undefined, body: Record<string, unknown>) {
  const ws = await workspace(wsPick);
  return call<{ id: string }>("POST", "/api/issues", ws.id, body);
}
export async function me() { return get<{ id: string; name: string }>("/api/me"); }

// ---- Kabar masuk (inbox Multica milik pemilik token) ----
export type InboxItem = {
  id: string; type: string; severity?: string; issue_id: string | null; title: string; body: string | null;
  read: boolean; archived?: boolean; created_at: string; actor_type?: string | null; actor_id?: string | null;
};
export async function inbox(wsPick?: string | null) {
  const ws = await workspace(wsPick);
  return get<unknown>("/api/inbox", ws.id).then(d => list<InboxItem>(d, "items"));
}
export async function inboxUnread(wsPick?: string | null) {
  const ws = await workspace(wsPick);
  return get<{ count: number }>("/api/inbox/unread-count", ws.id).then(d => d?.count ?? 0).catch(() => 0);
}
export async function markInboxRead(wsPick: string | null | undefined, id: string) {
  const ws = await workspace(wsPick);
  return call("POST", `/api/inbox/${id}/read`, ws.id, {});
}
/** Mark every notification on one issue as read. Older Multica servers (e.g. self-hosted ones) don't have the
 *  per-issue endpoint yet, so fall back to marking each unread item on that issue one by one. */
let noIssueRead = false;
export async function markIssueInboxRead(wsId: string, issueId: string) {
  if (!noIssueRead) {
    try { await call("POST", `/api/inbox/issues/${issueId}/read`, wsId, {}); return; }
    catch (e) { if (!/→ (404|405)\b/.test(String((e as Error).message))) throw e; noIssueRead = true; }
  }
  const d = await call<unknown>("GET", "/api/inbox", wsId);
  const items = (Array.isArray(d) ? d : (d as { items?: unknown[] })?.items ?? []) as { id: string; issue_id: string | null; read: boolean }[];
  await Promise.all(items.filter(i => i.issue_id === issueId && !i.read).map(i => call("POST", `/api/inbox/${i.id}/read`, wsId, {})));
}
export async function markAllInboxRead(wsPick?: string | null) {
  const ws = await workspace(wsPick);
  return call("POST", "/api/inbox/mark-all-read", ws.id, {});
}

// ---- Anggota & rekrutmen ----
export type Invitation = { id: string; invitee_email: string; role: string; status?: string; created_at: string; expires_at?: string };
export async function invitations(wsPick?: string | null) {
  const ws = await workspace(wsPick);
  return get<unknown>(`/api/workspaces/${ws.id}/invitations`, ws.id).then(d => list<Invitation>(d, "invitations")).catch(() => [] as Invitation[]);
}
/** Undang manusia lewat email. Multica mengirim email undangan; dia jadi anggota setelah menerima. */
export async function inviteMember(wsPick: string | null | undefined, email: string, role: "member" | "admin" = "member") {
  const ws = await workspace(wsPick);
  return call("POST", `/api/workspaces/${ws.id}/members`, ws.id, { email, role });
}
export async function createAgent(wsPick: string | null | undefined, body: Record<string, unknown>) {
  const ws = await workspace(wsPick);
  return call<Agent>("POST", "/api/agents", ws.id, body);
}
/** Create a workspace (a new office). The slug is made from the name; a short suffix is added if it is taken. */
export async function createWorkspace(name: string, description?: string) {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "office";
  let last: unknown = null;
  for (let i = 0; i < 4; i++) {
    const slug = i === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`;
    try {
      const ws = await call<Workspace>("POST", "/api/workspaces", undefined, { name: name.trim(), slug, description: description?.trim() || null });
      wsList = null; // refresh the workspace list on the next request
      return ws;
    } catch (e) {
      last = e;
      if (!/409|already|exists|taken|duplicate|reserved/i.test(String(e))) throw e;
    }
  }
  throw last;
}
export async function createProject(wsPick: string | null | undefined, body: Record<string, unknown>) {
  const ws = await workspace(wsPick);
  return call<Project>("POST", "/api/projects", ws.id, body);
}

const list = <T,>(d: unknown, key: string): T[] =>
  Array.isArray(d) ? (d as T[]) : ((d as Record<string, unknown>)?.[key] as T[]) ?? [];

/** Data ringan (tanpa issue dan riwayat kerja), cukup untuk membuka detail task. */
export async function loadDirectory(wsPick?: string | null) {
  const ws = await workspace(wsPick);
  const id = ws.id;
  const [agents, projects, runtimes, members] = await Promise.all([
    get<unknown>("/api/agents", id).then(d => list<Agent>(d, "agents").filter(a => !a.archived_at)),
    get<unknown>("/api/projects", id).then(d => list<Project>(d, "projects")),
    get<unknown>("/api/runtimes", id).then(d => list<Runtime>(d, "runtimes")),
    get<unknown>(`/api/workspaces/${id}/members`, id).then(d => list<Member>(d, "members")).catch(() => [] as Member[]),
  ]);
  return { workspace: ws, agents, projects, runtimes, members };
}

export async function allIssues(id: string) {
  const issues: Issue[] = [];
  for (let offset = 0; offset < 4000; offset += 200) {
    const page = await get<{ issues: Issue[]; has_more: boolean }>(`/api/issues?limit=200&offset=${offset}`, id);
    issues.push(...page.issues);
    if (!page.has_more) break;
  }
  return issues;
}

const MULTICA_CONCURRENCY = 6;
const DISK_WARM_MAX_AGE_MS = 5 * 60_000;

type SerializedSnapshot = Omit<Snapshot, "asking"> & { asking: string[] };
type DiskSnapshotStore = Record<string, { at: number; data: SerializedSnapshot }>;
type DigestEntry = { at: string; asking: boolean; summary: string[]; questionCount: number };

const snapshotCache = new Map<string, { at: number; data: Snapshot }>();
const inFlightLoad = new Map<string, Promise<Snapshot>>();
const inFlightRefresh = new Map<string, Promise<void>>();

const snapKey = (wsId: string) => `${process.cwd()}::${wsId}`;
const snapCacheFile = () => join(process.cwd(), "data", "cache", "snapshots.json");
const digestCacheFile = () => join(process.cwd(), "data", "cache", "digests.json");

function saveDiskSnapshot(wsId: string, data: Snapshot, at = Date.now()) {
  try {
    const file = snapCacheFile();
    const cur = readJsonFile<DiskSnapshotStore>(file, () => ({}), { tolerateInvalid: true });
    const serialized: SerializedSnapshot = { ...data, asking: [...(data.asking ?? [])] };
    cur[wsId] = { at, data: serialized };
    writeJsonAtomic(file, cur);
  } catch { /* ignore disk cache write errors */ }
}

function readDiskSnapshot(wsId: string, maxAgeMs = DISK_WARM_MAX_AGE_MS): { at: number; data: Snapshot } | null {
  try {
    const store = readJsonFile<DiskSnapshotStore>(snapCacheFile(), () => ({}), { tolerateInvalid: true });
    const hit = store[wsId];
    if (!hit || !hit.data || Date.now() - hit.at > maxAgeMs) return null;
    return {
      at: hit.at,
      data: { ...hit.data, asking: new Set(Array.isArray(hit.data.asking) ? hit.data.asking : []) },
    };
  } catch {
    return null;
  }
}

function clearDiskSnapshot(wsId?: string | null) {
  try {
    const file = snapCacheFile();
    if (!existsSync(file)) return;
    if (!wsId) {
      writeJsonAtomic(file, {});
      return;
    }
    const cur = readJsonFile<DiskSnapshotStore>(file, () => ({}), { tolerateInvalid: true });
    if (wsId in cur) {
      delete cur[wsId];
      writeJsonAtomic(file, cur);
    }
  } catch { /* ignore disk cache errors */ }
}

export function invalidateWorkspaceCache(wsId?: string | null) {
  if (wsId) {
    snapshotCache.delete(snapKey(wsId));
    clearDiskSnapshot(wsId);
  } else {
    const prefix = `${process.cwd()}::`;
    for (const k of [...snapshotCache.keys()]) {
      if (k.startsWith(prefix)) snapshotCache.delete(k);
    }
    clearDiskSnapshot(null);
  }
}

async function loadWorkspaceSingleFlight(wsId: string): Promise<Snapshot> {
  const key = snapKey(wsId);
  const existing = inFlightLoad.get(key);
  if (existing) return existing;
  const p = loadWorkspace(wsId).then(data => {
    const at = Date.now();
    snapshotCache.set(key, { at, data });
    saveDiskSnapshot(wsId, data, at);
    return data;
  }).finally(() => {
    inFlightLoad.delete(key);
  });
  inFlightLoad.set(key, p);
  return p;
}

function triggerBackgroundRefresh(wsId: string) {
  const key = snapKey(wsId);
  if (inFlightRefresh.has(key) || inFlightLoad.has(key)) return;
  const p = loadWorkspaceSingleFlight(wsId).then(() => undefined, () => undefined).finally(() => {
    inFlightRefresh.delete(key);
  });
  inFlightRefresh.set(key, p);
}

export async function loadWorkspaceCached(
  wsPick?: string | null,
  ttlMs = 5000,
  opts?: { swrMs?: number; allowDiskWarm?: boolean; maxDiskAgeMs?: number }
): Promise<Snapshot> {
  const ws = await workspace(wsPick);
  const key = snapKey(ws.id);
  const hit = snapshotCache.get(key);
  const now = Date.now();
  if (hit) {
    const age = now - hit.at;
    if (age < ttlMs) return hit.data;
    if (opts?.swrMs && age < opts.swrMs) {
      triggerBackgroundRefresh(ws.id);
      return hit.data;
    }
  } else if (opts?.allowDiskWarm) {
    const warm = readDiskSnapshot(ws.id, opts.maxDiskAgeMs ?? DISK_WARM_MAX_AGE_MS);
    if (warm) {
      snapshotCache.set(key, warm);
      triggerBackgroundRefresh(ws.id);
      return warm.data;
    }
  }
  return loadWorkspaceSingleFlight(ws.id);
}

export async function loadWorkspace(wsPick?: string | null) {
  const ws = await workspace(wsPick);
  const id = ws.id;
  // Semua permintaan berjalan bersamaan supaya kantor cepat terbuka.
  const [dir, everything] = await Promise.all([loadDirectory(id), allIssues(id)]);
  // Private chats and the presence board are stored as hidden issues; they never show up as work.
  const issues = everything.filter(i => !isHiddenIssue(i));
  const [runs, settings] = await Promise.all([
    // Bounded concurrency keeps cold loads smooth even for workspaces with 20-50+ agents.
    mapLimit(dir.agents, MULTICA_CONCURRENCY, a =>
      get<unknown>(`/api/agents/${a.id}/tasks?limit=20`, id).then(d => list<Run>(d, "tasks")).catch(() => [] as Run[])
    ).then(pages => pages.flat()),
    get<WorkspaceFull>(`/api/workspaces/${id}`, id).then(f => (f.settings ?? {}) as Record<string, unknown>).catch(() => ({} as Record<string, unknown>)),
  ]);
  const seen = await presence(id, everything, settings).catch(() => ({} as Record<string, string>));
  // Multica yang menyala di laptop seseorang (runtime online) juga dihitung "di kantor", jadi orang yang
  // memakai VO versi lain atau tidak membuka VO tetap terlihat. Runtime yang mati hanya memberi "terakhir terlihat".
  const OFFICE_MS = 5 * 60000;
  for (const r of dir.runtimes) {
    const m = dir.members.find(x => x.user_id === r.owner_id);
    const t = Date.parse(r.last_seen_at);
    if (!m || !Number.isFinite(t)) continue;
    const at = new Date(r.status === "online" ? Math.max(t, Date.now() - 60000) : Math.min(t, Date.now() - OFFICE_MS - 1000)).toISOString();
    if (!seen[m.name] || at > seen[m.name]) seen[m.name] = at;
  }
  const { asking, digests } = await inspectReviewDigests(id, issues, runs).catch(() => ({ asking: new Set<string>(), digests: {} as Record<string, IssueDigestHint> }));
  const kantor = (settings.kantor ?? {}) as KantorSettings;
  const moved = (((settings.kantor_watch ?? {}) as { moved?: Moved }).moved ?? {}) as Moved;
  const reminders = everything.filter(isReminder);
  return { ...dir, workspace: ws, issues, reminders, runs, kantor, seen, moved, asking, digests };
}
export type IssueDigestHint = { summary: string[]; questionCount: number };
export type Snapshot = Omit<Awaited<ReturnType<typeof loadWorkspace>>, "digests"> & { digests?: Record<string, IssueDigestHint> };

// Agents sometimes ask a question and stop, leaving the task "in progress" or "in_review".
// Cache both the unanswered-question status and short summary bullets keyed by issue.updated_at,
// persisted locally under data/cache/digests.json so server restarts skip unchanged comment threads.
const RUNNING = new Set(["queued", "dispatched", "running", "in_progress", "preparing", "started"]);
const askCachesByCwd = new Map<string, Map<string, DigestEntry>>();

function getDigestCache(): Map<string, DigestEntry> {
  const cwd = process.cwd();
  let cache = askCachesByCwd.get(cwd);
  if (cache) return cache;
  cache = new Map();
  const saved = readJsonFile<Record<string, DigestEntry>>(digestCacheFile(), () => ({}), { tolerateInvalid: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v && typeof v.at === "string") cache.set(k, v);
  }
  if (askCachesByCwd.size > 16) {
    const oldest = askCachesByCwd.keys().next().value;
    if (oldest !== undefined) askCachesByCwd.delete(oldest);
  }
  askCachesByCwd.set(cwd, cache);
  return cache;
}

function flushDigestCache(cache: Map<string, DigestEntry>) {
  try {
    const obj: Record<string, DigestEntry> = {};
    for (const [k, v] of cache) obj[k] = v;
    writeJsonAtomic(digestCacheFile(), obj);
  } catch { /* ignore disk cache errors */ }
}

async function inspectReviewDigests(wsId: string, issues: Issue[], runs: Run[]) {
  const busy = new Set(runs.filter(r => r.issue_id && RUNNING.has(r.status)).map(r => r.issue_id!));
  const candidates = issues.filter(i => i.assignee_type === "agent" && ["todo", "in_progress", "in_review"].includes(i.status) && !busy.has(i.id));
  const asking = new Set<string>();
  const digests: Record<string, IssueDigestHint> = {};
  const cache = getDigestCache();
  let dirty = false;
  await mapLimit(candidates, MULTICA_CONCURRENCY, async i => {
    const cacheId = `${wsId}:${i.id}`;
    const hit = cache.get(cacheId);
    let entry = hit?.at === i.updated_at ? hit : null;
    if (!entry) {
      const comments = await get<unknown>(`/api/issues/${i.id}/comments`, wsId).then(d => list<Comment>(d, "comments")).catch(() => null);
      if (!comments) return;
      const ordered = comments.filter(c => !c.deleted_at).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
      const last = ordered[ordered.length - 1];
      const lastAgent = [...ordered].reverse().find(c => c.author_type === "agent" && c.content?.trim());
      const dg = lastAgent ? digest(lastAgent.content) : null;
      const openQuestions = !!last && last.author_type === "agent" ? (dg?.questions.length ?? 0) : 0;
      entry = {
        at: i.updated_at,
        asking: openQuestions > 0 && ["todo", "in_progress"].includes(i.status),
        summary: dg?.summary.slice(0, 3) ?? [],
        questionCount: openQuestions,
      };
      if (cache.size >= 600) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(cacheId, entry);
      dirty = true;
    }
    if (entry.asking) asking.add(i.id);
    if (entry.summary.length || entry.questionCount > 0) {
      digests[i.id] = { summary: entry.summary, questionCount: entry.questionCount };
    }
  });
  if (dirty) flushDigestCache(cache);
  return { asking, digests };
}

// ---- Buka/Tutup kantor ----
export type KantorSettings = {
  open?: boolean; changedAt?: string; changedBy?: string;
  pausedAutopilots?: string[];
  transition?: { action: "open" | "close"; stopRunning?: boolean };
  schedule?: OfficeSchedule;
  autoHealStuck?: boolean;
};
type WorkspaceFull = Workspace & { settings?: Record<string, unknown> | null };

export async function kantorSettings(wsPick?: string | null): Promise<KantorSettings> {
  const ws = await workspace(wsPick);
  const full = await get<WorkspaceFull>(`/api/workspaces/${ws.id}`, ws.id);
  return ((full.settings ?? {}) as Record<string, unknown>).kantor as KantorSettings ?? {};
}
/** Simpan status kantor di pengaturan workspace (digabung, pengaturan lain tidak disentuh). */
export async function saveKantorSettings(wsPick: string | null | undefined, k: KantorSettings) {
  const ws = await workspace(wsPick);
  const full = await get<WorkspaceFull>(`/api/workspaces/${ws.id}`, ws.id);
  const settings = { ...(full.settings ?? {}), kantor: k };
  return call("PATCH", `/api/workspaces/${ws.id}`, ws.id, { settings });
}

export type Autopilot = {
  id: string;
  title: string;
  status: string;
  description?: string | null;
  assignee_id?: string | null;
  agent_id?: string | null;
  schedule?: string | null;
  cron?: string | null;
  timezone?: string | null;
  next_run_at?: string | null;
  last_run_at?: string | null;
  updated_at?: string | null;
};
export async function autopilots(wsPick?: string | null) {
  const ws = await workspace(wsPick);
  return get<unknown>("/api/autopilots", ws.id).then(d => list<Autopilot>(d, "autopilots"));
}
export async function setAutopilotStatus(wsPick: string | null | undefined, id: string, status: "active" | "paused") {
  const ws = await workspace(wsPick);
  return call("PATCH", `/api/autopilots/${id}`, ws.id, { status });
}
export async function triggerAutopilot(wsPick: string | null | undefined, id: string) {
  const ws = await workspace(wsPick);
  try {
    return await call("POST", `/api/autopilots/${id}/trigger`, ws.id, {});
  } catch {
    return call("POST", `/api/autopilots/${id}/run`, ws.id, {});
  }
}
/** Ubah sebagian pengaturan worker (mis. pindah mesin AI). Field lain tidak disentuh. */
export async function updateAgent(workspaceId: string, agentId: string, patch: Record<string, unknown>) {
  return call("PUT", `/api/agents/${agentId}`, workspaceId, patch);
}
export async function rerunIssue(wsPick: string | null | undefined, issueId: string) {
  const ws = await workspace(wsPick);
  return call("POST", `/api/issues/${issueId}/rerun`, ws.id, {});
}
export async function cancelRun(wsPick: string | null | undefined, issueId: string, taskId: string) {
  const ws = await workspace(wsPick);
  return call("POST", `/api/issues/${issueId}/tasks/${taskId}/cancel`, ws.id, {});
}
export async function deleteIssueMeta(wsPick: string | null | undefined, issueId: string, key: string) {
  const ws = await workspace(wsPick);
  return call("DELETE", `/api/issues/${issueId}/metadata/${encodeURIComponent(key)}`, ws.id);
}

// ---- Ngobrol dengan worker (chat Multica) ----
export type ChatSession = {
  id: string; agent_id: string; project_id: string | null; title: string; status: string;
  updated_at: string; created_at: string;
  last_message?: { id?: string; role?: string; content?: string; created_at?: string } | null;
  unread_count?: number;
};
export type ChatMessage = { id: string; role: string; content: string; created_at: string; failure_reason: string | null; message_kind?: string; attachments?: Attachment[]; task_id?: string | null };

export async function chatSessions(wsPick: string | null | undefined) {
  const ws = await workspace(wsPick);
  return get<unknown>("/api/chat/sessions", ws.id).then(d => list<ChatSession>(d, "sessions"));
}
export async function createChat(wsPick: string | null | undefined, agentId: string, title: string, projectId?: string | null) {
  const ws = await workspace(wsPick);
  return call<ChatSession>("POST", "/api/chat/sessions", ws.id, { agent_id: agentId, title, project_id: projectId ?? null });
}
export async function chatMessages(wsPick: string | null | undefined, sessionId: string) {
  const ws = await workspace(wsPick);
  return get<unknown>(`/api/chat/sessions/${sessionId}/messages`, ws.id).then(d => list<ChatMessage>(d, "messages"));
}
export async function chatPending(wsPick: string | null | undefined, sessionId: string) {
  const ws = await workspace(wsPick);
  return get<{ task_id?: string; status?: string }>(`/api/chat/sessions/${sessionId}/pending-task`, ws.id).catch(() => ({} as { task_id?: string; status?: string }));
}
export async function sendChat(wsPick: string | null | undefined, sessionId: string, content: string, attachmentIds: string[] = []) {
  const ws = await workspace(wsPick);
  return call("POST", `/api/chat/sessions/${sessionId}/messages`, ws.id, { content, attachment_ids: attachmentIds });
}
export async function markChatRead(wsPick: string | null | undefined, sessionId: string) {
  const ws = await workspace(wsPick);
  return call("POST", `/api/chat/sessions/${sessionId}/read`, ws.id, {}).catch(() => null);
}
export async function renameChat(wsPick: string | null | undefined, sessionId: string, title: string) {
  const ws = await workspace(wsPick);
  return call("PATCH", `/api/chat/sessions/${sessionId}`, ws.id, { title }).catch(() => null);
}
export async function archiveChat(wsPick: string | null | undefined, sessionId: string) {
  const ws = await workspace(wsPick);
  try {
    return await call("PATCH", `/api/chat/sessions/${sessionId}`, ws.id, { status: "archived" });
  } catch {
    return call("DELETE", `/api/chat/sessions/${sessionId}`, ws.id).catch(() => null);
  }
}

// ---- File: isi teks (untuk pratinjau) dan file asli ----
const MAX_PREVIEW_TEXT_BYTES = 16 * 1024 * 1024; // 16 MB safe cap for HTML/text previews

async function readTextLimited(res: Response, maxBytes = MAX_PREVIEW_TEXT_BYTES): Promise<string> {
  const len = Number(res.headers.get("content-length"));
  if (Number.isFinite(len) && len > maxBytes) {
    await res.body?.cancel();
    throw new Error(`File is too large to preview (${Math.round(len / 1048576)} MB, max ${Math.round(maxBytes / 1048576)} MB).`);
  }
  if (!res.body) return res.text();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`File is too large to preview (max ${Math.round(maxBytes / 1048576)} MB).`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

export async function fileText(wsPick: string | null | undefined, id: string) {
  const ws = await workspace(wsPick);
  const res = await fetch(`${API}/api/attachments/${id}/content`, { headers: { Authorization: `Bearer ${token()}`, "X-Workspace-ID": ws.id }, cache: "no-store" });
  if (res.ok) return readTextLimited(res);
  // Multica's /content endpoint returns 413/415 for larger HTML/text playbooks; fall back to raw /download stream.
  if (res.status === 413 || res.status === 415 || res.status === 404) {
    await res.body?.cancel();
    const raw = await fileRaw(ws.id, id);
    if (!raw.ok) throw new Error(`Could not read the file (${raw.status})`);
    return readTextLimited(raw);
  }
  throw new Error(`Could not read the file (${res.status})`);
}
export async function fileRaw(wsPick: string | null | undefined, id: string, range?: string | null) {
  const ws = await workspace(wsPick);
  return fetch(`${API}/api/attachments/${id}/download`, { headers: { Authorization: `Bearer ${token()}`, "X-Workspace-ID": ws.id, ...(range ? { Range: range } : {}) }, cache: "no-store", redirect: "follow" });
}
export const call_ = call;
