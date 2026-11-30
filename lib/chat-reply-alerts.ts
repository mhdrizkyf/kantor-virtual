// Pure detection logic & cross-component event helpers for Top-Right Chat Reply Pop-ups.

export type ChatSessionSummary = {
  id: string;
  agentId: string;
  title: string;
  updatedAt: string;
  unread: number;
  last: string;
  lastRole?: string | null;
  lastId?: string | null;
};

export type ChatAgentSummary = {
  id: string;
  name: string;
  emoji?: string | null;
  face?: string | null;
  role?: string;
};

export type ChatReplyAlert = {
  key: string;
  sessionId: string;
  agentId: string;
  agentName: string;
  agentFace: string | null;
  agentRole: string;
  title: string;
  preview: string;
  updatedAt: string;
  unread: number;
  arrivedAt: number;
};

export type SessionSnapshot = {
  updatedAt: string;
  unread: number;
  last: string;
  lastId: string | null;
  lastRole: string | null;
};

export type WatchedChatEntry = {
  sentAt: number;
  sentText: string;
  agentId: string;
};

export type ChatSentDetail = {
  ws: string;
  sessionId: string;
  agentId: string;
  text: string;
};

export type ChatActiveDetail = {
  open: boolean;
  sessionId: string | null;
  agentId: string | null;
};

export const CHAT_SENT_EVENT = "kantor:chat-sent";
export const CHAT_ACTIVE_EVENT = "kantor:chat-active";
export const WATCH_TTL_MS = 3 * 60_000;

export function emitChatSent(detail: ChatSentDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ChatSentDetail>(CHAT_SENT_EVENT, { detail }));
}

export function emitChatActive(detail: ChatActiveDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ChatActiveDetail>(CHAT_ACTIVE_EVENT, { detail }));
}

/** Collapse markdown formatting into a clean, single-paragraph snippet suitable for a compact notification card. */
export function cleanReplyPreview(raw: string, maxLen = 190): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function replyAlertKey(s: Pick<ChatSessionSummary, "id" | "lastId" | "updatedAt">): string {
  return `${s.id}:${s.lastId || s.updatedAt}`;
}

export function isAssistantReply(session: ChatSessionSummary, watched?: WatchedChatEntry): boolean {
  const role = session.lastRole?.toLowerCase();
  if (role === "user") return false;
  if (role === "assistant" || role === "agent") return true;
  // When Multica omits last_message.role, treat unread sessions or changed text on a watched session as an agent reply.
  if (session.unread > 0) return true;
  if (watched && session.last.trim() && session.last.trim() !== watched.sentText.trim()) return true;
  return false;
}

export function pruneExpiredWatches(
  watched: Record<string, WatchedChatEntry>,
  now = Date.now(),
  ttlMs = WATCH_TTL_MS,
): Record<string, WatchedChatEntry> {
  const out: Record<string, WatchedChatEntry> = {};
  for (const [sid, entry] of Object.entries(watched)) {
    if (now - entry.sentAt <= ttlMs) out[sid] = entry;
  }
  return out;
}

export function detectNewChatReplies(
  prev: Map<string, SessionSnapshot>,
  next: ChatSessionSummary[],
  agents: Map<string, ChatAgentSummary>,
  opts: {
    initialized: boolean;
    activeSessionId: string | null;
    activeAgentId: string | null;
    watched: Record<string, WatchedChatEntry>;
    dismissedKeys: Set<string>;
    now?: number;
  },
): {
  alerts: ChatReplyAlert[];
  nextSnapshot: Map<string, SessionSnapshot>;
  resolvedWatchedIds: string[];
} {
  const now = opts.now ?? Date.now();
  const nextSnapshot = new Map<string, SessionSnapshot>();
  const alerts: ChatReplyAlert[] = [];
  const resolvedWatchedIds: string[] = [];

  for (const s of next) {
    nextSnapshot.set(s.id, {
      updatedAt: s.updatedAt,
      unread: s.unread,
      last: s.last,
      lastId: s.lastId ?? null,
      lastRole: s.lastRole ?? null,
    });

    const watched = opts.watched[s.id];
    const isViewing =
      (opts.activeSessionId !== null && opts.activeSessionId === s.id) ||
      (opts.activeSessionId === null && opts.activeAgentId !== null && opts.activeAgentId === s.agentId);

    // On initial hydration, never flood with historical unreads unless the user is actively watching a just-sent chat.
    if (!opts.initialized && !watched) continue;

    const preview = cleanReplyPreview(s.last);
    if (!preview) continue;
    if (s.lastRole?.toLowerCase() === "user") continue;

    const old = prev.get(s.id);
    const key = replyAlertKey(s);

    const unreadIncreased = s.unread > (old?.unread ?? 0);
    const updatedMs = Date.parse(s.updatedAt);
    const watchedReplied =
      !!watched &&
      s.last.trim() !== watched.sentText.trim() &&
      ((Number.isFinite(updatedMs) && updatedMs > watched.sentAt) ||
        (old !== undefined && (s.updatedAt !== old.updatedAt || s.last !== old.last || (s.lastId && s.lastId !== old.lastId)))) &&
      isAssistantReply(s, watched);
    const assistantUpdated =
      old !== undefined &&
      (s.updatedAt !== old.updatedAt || (!!s.lastId && s.lastId !== old.lastId)) &&
      s.last !== old.last &&
      (s.lastRole?.toLowerCase() === "assistant" || s.lastRole?.toLowerCase() === "agent");

    if (!unreadIncreased && !watchedReplied && !assistantUpdated) continue;

    if (watchedReplied || (watched && isViewing && isAssistantReply(s, watched))) {
      resolvedWatchedIds.push(s.id);
    }

    if (isViewing) continue;
    if (opts.dismissedKeys.has(key)) continue;

    const ag = agents.get(s.agentId);
    alerts.push({
      key,
      sessionId: s.id,
      agentId: s.agentId,
      agentName: ag?.name ?? "Agent",
      agentFace: ag?.face ?? null,
      agentRole: ag?.role ?? "",
      title: s.title || "Chat",
      preview,
      updatedAt: s.updatedAt,
      unread: s.unread,
      arrivedAt: now,
    });
  }

  alerts.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return { alerts, nextSnapshot, resolvedWatchedIds };
}
