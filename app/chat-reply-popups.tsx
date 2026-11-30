"use client";
// Global top-right pop-up cards when an agent replies to your chat, with inline quick-reply & 1-click Open Chat.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CharacterFace from "./character-face";
import { Px } from "./pixel-icon";
import { useVisiblePoll } from "./visible-poll";
import { writeActiveChatId } from "@/lib/chat-continuity";
import {
  CHAT_ACTIVE_EVENT,
  CHAT_SENT_EVENT,
  detectNewChatReplies,
  emitChatSent,
  pruneExpiredWatches,
  type ChatActiveDetail,
  type ChatAgentSummary,
  type ChatReplyAlert,
  type ChatSentDetail,
  type ChatSessionSummary,
  type SessionSnapshot,
  type WatchedChatEntry,
} from "@/lib/chat-reply-alerts";

export type ChatReplyOpenTarget = {
  agentId: string;
  agentName: string;
  agentFace: string | null;
  agentRole: string;
  sessionId: string;
};

const MAX_CARDS = 3;
const AUTO_HIDE_MS = 15_000;
const FAST_POLL_MS = 4_000;
const IDLE_POLL_MS = 25_000;
const DESKTOP_NOTIF_KEY = "kantor-desktop-notif";

function relativeAgo(iso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000));
  if (diffSec < 45) return "baru saja";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m lalu`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}j lalu`;
}

function ChatReplyCard({
  ws,
  alert,
  onDismiss,
  onOpenChat,
}: {
  ws: string;
  alert: ChatReplyAlert;
  onDismiss: (key: string, markRead?: boolean) => void;
  onOpenChat: (target: ChatReplyOpenTarget) => void;
}) {
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [sentOk, setSentOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const paused = hovered || focused || !!reply.trim() || sending || sentOk;

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (paused) return;
    const t = setTimeout(() => onDismiss(alert.key, false), AUTO_HIDE_MS);
    return () => clearTimeout(t);
  }, [paused, alert.key, onDismiss]);

  async function sendQuickReply(e: React.FormEvent) {
    e.preventDefault();
    const text = reply.trim();
    if (!text || sending) return;
    setSending(true);
    setErr(null);
    try {
      const res = await fetch(`/api/chat/${encodeURIComponent(alert.sessionId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, text, files: [] }),
      });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || "Gagal mengirim balasan.");
      writeActiveChatId(ws, alert.agentId, alert.sessionId);
      emitChatSent({ ws, sessionId: alert.sessionId, agentId: alert.agentId, text });
      window.dispatchEvent(new CustomEvent("kantor:letter", { detail: { agentId: alert.agentId } }));
      setReply("");
      setSentOk(true);
      setTimeout(() => onDismiss(alert.key, false), 1300);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setSending(false);
    }
  }

  const showTopic =
    alert.title &&
    alert.title.toLowerCase() !== "chat" &&
    alert.title.toLowerCase() !== "new chat" &&
    !alert.preview.toLowerCase().startsWith(alert.title.toLowerCase().slice(0, 24));

  return (
    <article
      className={`crp-card${paused ? " is-paused" : ""}${sentOk ? " is-sent" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={e => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDismiss(alert.key, false);
        }
      }}
    >
      <div className="crp-head">
        <button
          type="button"
          className="crp-who"
          onClick={() => {
            onDismiss(alert.key, false);
            onOpenChat({
              agentId: alert.agentId,
              agentName: alert.agentName,
              agentFace: alert.agentFace,
              agentRole: alert.agentRole,
              sessionId: alert.sessionId,
            });
          }}
        >
          <span className="crp-av">
            <CharacterFace face={alert.agentFace} size={34} shape="circle" />
            <i className="crp-live" aria-hidden="true" />
          </span>
          <span className="crp-meta">
            <span className="crp-name-row">
              <b>{alert.agentName}</b>
              <span className="crp-pill">Balas chat</span>
            </span>
            <small>{relativeAgo(alert.updatedAt, nowMs)}</small>
          </span>
        </button>
        <button
          type="button"
          className="crp-x"
          onClick={() => onDismiss(alert.key, false)}
          aria-label="Tutup notifikasi chat"
          title="Tutup"
        >
          <Px name="close" size="0.95em" />
        </button>
      </div>

      <div className="crp-body">
        {showTopic && <div className="crp-topic">{alert.title}</div>}
        <p className="crp-preview">{alert.preview}</p>
      </div>

      {sentOk ? (
        <div className="crp-sent-bar" role="status">
          <Px name="check" size="0.95em" /> Balasan terkirim · menunggu respon berikutnya…
        </div>
      ) : (
        <form className="crp-reply" onSubmit={sendQuickReply}>
          <input
            type="text"
            className="crp-input"
            placeholder={`Balas cepat ke ${alert.agentName}…`}
            value={reply}
            disabled={sending}
            onChange={e => setReply(e.target.value)}
            aria-label={`Balas cepat ke ${alert.agentName}`}
          />
          <button
            type="submit"
            className="btn primary sm crp-send"
            disabled={sending || !reply.trim()}
            title="Kirim balasan (Enter)"
          >
            {sending ? <span className="spinner sm" /> : "Kirim"}
          </button>
        </form>
      )}

      {err && <div className="crp-err">{err}</div>}

      <div className="crp-foot">
        <button
          type="button"
          className="crp-link"
          onClick={() => onDismiss(alert.key, true)}
        >
          Tandai dibaca
        </button>
        <button
          type="button"
          className="crp-open"
          onClick={() => {
            onDismiss(alert.key, false);
            onOpenChat({
              agentId: alert.agentId,
              agentName: alert.agentName,
              agentFace: alert.agentFace,
              agentRole: alert.agentRole,
              sessionId: alert.sessionId,
            });
          }}
        >
          Open Chat →
        </button>
      </div>
    </article>
  );
}

export default function ChatReplyPopups({
  ws,
  roster,
  onOpenChat,
}: {
  ws: string;
  roster: { agentId: string; name: string; description: string; face: string | null }[];
  onOpenChat: (target: ChatReplyOpenTarget) => void;
}) {
  const [alerts, setAlerts] = useState<ChatReplyAlert[]>([]);
  const [watchCount, setWatchCount] = useState(0);

  const prevSnapRef = useRef<Map<string, SessionSnapshot>>(new Map());
  const initializedRef = useRef(false);
  const dismissedRef = useRef<Set<string>>(new Set());
  const watchedRef = useRef<Record<string, WatchedChatEntry>>({});
  const activeRef = useRef<ChatActiveDetail>({ open: false, sessionId: null, agentId: null });
  const extraAgentsRef = useRef<Map<string, ChatAgentSummary>>(new Map());
  const fetchedDirectoryRef = useRef(false);
  const inFlightRef = useRef(false);
  const wsRef = useRef(ws);

  const rosterMap = useMemo(() => {
    const m = new Map<string, ChatAgentSummary>();
    for (const r of roster) {
      m.set(r.agentId, { id: r.agentId, name: r.name, face: r.face, role: r.description });
    }
    return m;
  }, [roster]);

  // Reset tracking when switching workspaces
  useEffect(() => {
    if (wsRef.current === ws) return;
    wsRef.current = ws;
    prevSnapRef.current = new Map();
    initializedRef.current = false;
    dismissedRef.current = new Set();
    watchedRef.current = {};
    extraAgentsRef.current = new Map();
    fetchedDirectoryRef.current = false;
    setWatchCount(0);
    setAlerts([]);
  }, [ws]);

  // Listen for outgoing chat sends (from Composer, ChatPanel, Klipi, or inline reply)
  useEffect(() => {
    const onSent = (ev: Event) => {
      const detail = (ev as CustomEvent<ChatSentDetail>).detail;
      if (!detail || (detail.ws && detail.ws !== ws)) return;
      const pruned = pruneExpiredWatches(watchedRef.current);
      pruned[detail.sessionId] = {
        sentAt: Date.now(),
        sentText: detail.text ?? "",
        agentId: detail.agentId,
      };
      watchedRef.current = pruned;
      setWatchCount(Object.keys(pruned).length);
    };

    const onActive = (ev: Event) => {
      const detail = (ev as CustomEvent<ChatActiveDetail>).detail;
      if (!detail) return;
      activeRef.current = detail;
      if (detail.open) {
        setAlerts(cur =>
          cur.filter(a => {
            if (detail.sessionId && a.sessionId === detail.sessionId) return false;
            if (!detail.sessionId && detail.agentId && a.agentId === detail.agentId) return false;
            return true;
          }),
        );
      }
    };

    window.addEventListener(CHAT_SENT_EVENT, onSent);
    window.addEventListener(CHAT_ACTIVE_EVENT, onActive);
    return () => {
      window.removeEventListener(CHAT_SENT_EVENT, onSent);
      window.removeEventListener(CHAT_ACTIVE_EVENT, onActive);
    };
  }, [ws]);

  const checkReplies = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const needAgents = rosterMap.size === 0 && !fetchedDirectoryRef.current;
      const url = needAgents
        ? `/api/chat?ws=${encodeURIComponent(ws)}`
        : `/api/chat?ws=${encodeURIComponent(ws)}&sessionsOnly=1`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        sessions?: ChatSessionSummary[];
        agents?: ChatAgentSummary[];
        error?: string;
      };
      if (data.error || !Array.isArray(data.sessions)) return;

      if (Array.isArray(data.agents) && data.agents.length) {
        fetchedDirectoryRef.current = true;
        const m = new Map<string, ChatAgentSummary>();
        for (const a of data.agents) m.set(a.id, a);
        extraAgentsRef.current = m;
      }

      const agents = new Map<string, ChatAgentSummary>(extraAgentsRef.current);
      for (const [id, ag] of rosterMap.entries()) agents.set(id, ag);

      const prunedWatch = pruneExpiredWatches(watchedRef.current);
      watchedRef.current = prunedWatch;

      const { alerts: found, nextSnapshot, resolvedWatchedIds } = detectNewChatReplies(
        prevSnapRef.current,
        data.sessions,
        agents,
        {
          initialized: initializedRef.current,
          activeSessionId: activeRef.current.open ? activeRef.current.sessionId : null,
          activeAgentId: activeRef.current.open ? activeRef.current.agentId : null,
          watched: prunedWatch,
          dismissedKeys: dismissedRef.current,
        },
      );

      prevSnapRef.current = nextSnapshot;
      initializedRef.current = true;

      if (resolvedWatchedIds.length) {
        for (const id of resolvedWatchedIds) delete watchedRef.current[id];
      }
      setWatchCount(Object.keys(watchedRef.current).length);

      if (found.length) {
        setAlerts(cur => {
          const bySession = new Map<string, ChatReplyAlert>();
          for (const a of found) bySession.set(a.sessionId, a);
          for (const existing of cur) {
            if (!bySession.has(existing.sessionId)) bySession.set(existing.sessionId, existing);
          }
          return [...bySession.values()]
            .sort((a, b) => b.arrivedAt - a.arrivedAt)
            .slice(0, MAX_CARDS);
        });

        // Also send native OS notification if the tab is backgrounded and Desktop Notifications are opted in
        if (
          typeof document !== "undefined" &&
          document.visibilityState !== "visible" &&
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        ) {
          let notifOn = false;
          try { notifOn = localStorage.getItem(DESKTOP_NOTIF_KEY) === "1"; } catch { /* ignore */ }
          if (notifOn) {
            const first = found[0];
            try {
              const n = new Notification(`${first.agentName} membalas chat`, {
                body: first.preview,
                tag: `kantor-chat-${first.sessionId}`,
              });
              n.onclick = () => {
                window.focus();
                n.close();
                onOpenChat({
                  agentId: first.agentId,
                  agentName: first.agentName,
                  agentFace: first.agentFace,
                  agentRole: first.agentRole,
                  sessionId: first.sessionId,
                });
              };
            } catch { /* ignore OS notification error */ }
          }
        }
      }
    } catch {
      // transient network error; next poll will recover
    } finally {
      inFlightRef.current = false;
    }
  }, [ws, rosterMap, onOpenChat]);

  // Baseline hydration once on mount / workspace switch
  useEffect(() => {
    void checkReplies();
  }, [checkReplies]);

  // Adaptive visible-only polling: 4s when waiting on a sent chat, 25s when idle
  useVisiblePoll(checkReplies, watchCount > 0 ? FAST_POLL_MS : IDLE_POLL_MS, true);

  const dismiss = useCallback((key: string, markRead = false) => {
    dismissedRef.current.add(key);
    let sessionIdToRead: string | null = null;
    setAlerts(cur => {
      const hit = cur.find(a => a.key === key);
      if (hit) sessionIdToRead = hit.sessionId;
      return cur.filter(a => a.key !== key);
    });
    if (markRead && sessionIdToRead) {
      fetch(`/api/chat/${encodeURIComponent(sessionIdToRead)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, markRead: true }),
      }).catch(() => {});
    }
  }, [ws]);

  if (!alerts.length) return null;

  return (
    <aside className="crp-stack" aria-label="Balasan chat agent" aria-live="polite">
      {alerts.map(alert => (
        <ChatReplyCard
          key={alert.key}
          ws={ws}
          alert={alert}
          onDismiss={dismiss}
          onOpenChat={onOpenChat}
        />
      ))}
    </aside>
  );
}
