"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { WaPre } from "./wa-card";
import { GrowText } from "./auto-grow";
import { useDraft, writeDraft } from "./drafts";
import remarkGfm from "remark-gfm";
import FilePicker, { uploadAll } from "./file-picker";
import FilePreview from "./file-preview";
import { sharedJson, useVisiblePoll } from "./visible-poll";
import { localAttachmentHref } from "@/lib/attachment-meta";
import { pickContinuitySession, readActiveChatId, writeActiveChatId } from "@/lib/chat-continuity";
import { emitChatActive, emitChatSent } from "@/lib/chat-reply-alerts";
import { MAX_CHAT_TITLE_LEN, normalizeChatTitle, shouldShowManagerHelp } from "@/lib/chat-panel-helpers";
import { MANAGER, isManager } from "@/lib/manager";
import { Px, PxSpan, rehypePx, type PxName } from "./pixel-icon";
import CharacterFace from "./character-face";
export { MANAGER, isManager };

type Session = { id: string; agentId: string; title: string; updatedAt: string; unread: number; last: string };
type Msg = { id: string; mine: boolean; text: string; when: string; failed: string | null; files: { id: string; name: string; url: string }[] };

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypePx];
const MemoChatMd = memo(function MemoChatMd({ text, ws }: { text: string; ws: string }) {
  const components = useMemo(
    () => ({ a: ({ node: _node, ...p }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) => <a {...p} href={localAttachmentHref(p.href, ws)} target="_blank" rel="noreferrer" />, span: PxSpan, pre: WaPre }),
    [ws]
  );
  return <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={components}>{text}</ReactMarkdown>;
});
const md = (t: string, ws: string) => <MemoChatMd text={t} ws={ws} />;

/** What the office manager can help with, shown as a reminder in the chat. */
const MIKA_CAN: { icon: PxName; label: string; hint: string; prompt: string }[] = [
  { icon: "idea", label: "Brainstorm", hint: "Throw in a rough idea, we shape it together", prompt: "I want to brainstorm about: " },
  { icon: "folder", label: "Start a project", hint: "A new room with a plan to go with it", prompt: "Help me set up a new project. The goal: " },
  { icon: "todo", label: "Create a task", hint: `${MANAGER} picks the agent and due date`, prompt: "Please create a new task: " },
  { icon: "hire", label: "Hire an agent", hint: "A new agent with a specific role", prompt: "I need a new agent for this role: " },
  { icon: "skill", label: "Teach an agent", hint: "Add a skill or change instructions", prompt: "Please add this skill to an agent: " },
  { icon: "clock", label: "Set up a routine", hint: "A task that runs every day or week", prompt: "I want a routine that runs automatically: " },
  { icon: "chart", label: "Team check-in", hint: "Who is busy, what is late, what is stuck", prompt: "How is the team doing right now? Anything late, stuck, or waiting on my decision?" },
];

type AgentInfo = { id: string; name: string; emoji: string | null; face?: string | null; role: string };
const dayOf = (iso: string) => new Date(iso).toDateString();
function groupOf(iso: string) {
  const d = new Date(iso), now = new Date();
  if (dayOf(iso) === now.toDateString()) return "Today";
  if (dayOf(iso) === new Date(now.getTime() - 86400000).toDateString()) return "Yesterday";
  if (now.getTime() - d.getTime() < 7 * 86400000) return "This week";
  return "Older";
}
const AgentIc = ({ a, size = 28 }: { a?: AgentInfo | null; size?: number }) => (
  <span className="ch-ic">
    {a ? <CharacterFace face={a.face} size={size} shape="rounded" /> : <Px name="agent" />}
  </span>
);

/** Chat with your agents in a pop-up: continues the active conversation per agent by default, with explicit "+ New topic" for a separate thread. */
export default function ChatPanel({ ws, agent: start, laptopOn, initialPrompt, initialSessionId, startFresh, onClose, onMakeTask }: {
  ws: string; agent: AgentInfo;
  isMika?: boolean; projectId?: string | null; laptopOn: boolean; initialPrompt?: string;
  initialSessionId?: string | null; startFresh?: boolean;
  onClose: () => void; onMakeTask: (detail: string, agentId: string) => void;
}) {
  const [agents, setAgents] = useState<AgentInfo[]>([start]);
  const [agent, setAgent] = useState<AgentInfo>(start);
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [sid, setSid] = useState<string | null>(startFresh ? null : (initialSessionId ?? null));
  const [msgs, setMsgs] = useState<Msg[] | null>(startFresh || !initialSessionId ? [] : null);
  const [working, setWorking] = useState(false);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [onlyThis, setOnlyThis] = useState(true);
  const [histOpen, setHistOpen] = useState(false);
  const [pickAgent, setPickAgent] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingWhere, setEditingWhere] = useState<"side" | "head" | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);
  const [archivedUndo, setArchivedUndo] = useState<Session | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const hydratedRef = useRef(false);
  const [showHelp, setShowHelp] = useState(false);
  const isMika = isManager(agent.name);
  const isHydrating = !startFresh && sessions === null;
  // Unsent text is kept per chat (and per agent for a new chat), so closing the pop-up loses nothing.
  const draftKey = sid ? `chat:${sid}` : `chat:new:${agent.id}`;
  const draft = useMemo(() => ({ text }), [text]);
  const restore = useCallback((v: { text: string }) => setText(v.text ?? ""), []);
  useDraft(draftKey, draft, restore, { text: "" }, v => !v.text.trim());
  useEffect(() => { if (initialPrompt) setText(initialPrompt); }, [initialPrompt]);

  useEffect(() => {
    let alive = true;
    fetch(`/api/chat?ws=${ws}`).then(r => r.json()).then(j => {
      if (!alive) return;
      if (j.error) throw new Error(j.error);
      const list = (j.sessions ?? []) as Session[];
      const agentList = (j.agents ?? []) as AgentInfo[];
      if (agentList.length) setAgents(agentList);
      if (!hydratedRef.current) {
        hydratedRef.current = true;
        const picked = pickContinuitySession(list, start.id, {
          preferredId: initialSessionId,
          savedId: readActiveChatId(ws, start.id),
          startFresh,
        });
        if (picked) {
          const matched = agentList.find(a => a.id === picked.agentId);
          if (matched) setAgent(matched);
          setSid(picked.id);
          writeActiveChatId(ws, picked.agentId, picked.id);
          setSessions(list.map(x => x.id === picked.id ? { ...x, unread: 0 } : x));
          return;
        }
      }
      setSessions(list);
    }).catch(e => { if (alive) setErr(String(e.message ?? e)); });
    return () => { alive = false; };
  }, [ws, start.id, initialSessionId, startFresh]);
  const cancelRename = useCallback(() => {
    setEditingId(null);
    setEditingWhere(null);
    setEditTitle("");
  }, []);

  const beginRename = useCallback((id: string, currentTitle: string, where: "side" | "head") => {
    setErr(null);
    setPickAgent(false);
    setEditingId(id);
    setEditingWhere(where);
    setEditTitle(currentTitle);
  }, []);

  const commitRename = useCallback(async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!editingId || savingTitle) return;
    const targetId = editingId;
    const clean = normalizeChatTitle(editTitle);
    const prev = sessions?.find(x => x.id === targetId)?.title ?? "";
    if (!clean || clean === prev) {
      cancelRename();
      return;
    }
    setSavingTitle(true);
    setErr(null);
    setSessions(cur => cur?.map(x => x.id === targetId ? { ...x, title: clean } : x) ?? cur);
    cancelRename();
    try {
      const r = await fetch(`/api/chat/${encodeURIComponent(targetId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, title: clean }),
      });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || "Gagal mengganti judul topik.");
      if (typeof j.title === "string" && j.title.trim()) {
        setSessions(cur => cur?.map(x => x.id === targetId ? { ...x, title: j.title } : x) ?? cur);
      }
    } catch (e2) {
      setSessions(cur => cur?.map(x => x.id === targetId ? { ...x, title: prev } : x) ?? cur);
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setSavingTitle(false);
    }
  }, [editingId, savingTitle, editTitle, sessions, cancelRename, ws]);

  const archiveTopic = useCallback(async (target: Session) => {
    cancelRename();
    setErr(null);
    const remaining = (sessions ?? []).filter(x => x.id !== target.id);
    setSessions(remaining);
    setArchivedUndo(target);
    if (sid === target.id) {
      const next = remaining.find(x => x.agentId === agent.id) ?? null;
      if (next) {
        setSid(next.id);
        writeActiveChatId(ws, next.agentId, next.id);
      } else {
        setSid(null);
        setMsgs([]);
      }
    }
    try {
      const r = await fetch(`/api/chat/${encodeURIComponent(target.id)}?ws=${encodeURIComponent(ws)}`, { method: "DELETE" });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || "Gagal mengarsipkan topik.");
    } catch (e2) {
      setSessions(cur => [target, ...(cur ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      setArchivedUndo(null);
      setErr(e2 instanceof Error ? e2.message : String(e2));
    }
  }, [cancelRename, sessions, sid, agent.id, ws]);

  const undoArchive = useCallback(async () => {
    if (!archivedUndo) return;
    const restored = archivedUndo;
    setArchivedUndo(null);
    setSessions(cur => [restored, ...(cur ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    try {
      await fetch(`/api/chat/${encodeURIComponent(restored.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, archived: false }),
      });
    } catch { /* best-effort restore */ }
  }, [archivedUndo, ws]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editingId) { cancelRename(); return; }
      if (showHelp) { setShowHelp(false); return; }
      if (pickAgent) { setPickAgent(false); return; }
      onClose();
    };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, [onClose, editingId, cancelRename, showHelp, pickAgent]);
  useEffect(() => {
    emitChatActive({ open: true, sessionId: sid, agentId: agent.id });
    return () => { emitChatActive({ open: false, sessionId: null, agentId: null }); };
  }, [sid, agent.id]);
  useEffect(() => { document.getElementById("chat-msg")?.focus(); }, [sid, agent.id]);

  const load = useCallback(async (id: string) => {
    const j = await sharedJson<{ messages: Msg[]; working: boolean }>(`/api/chat/${id}?ws=${ws}`);
    setMsgs(j.messages); setWorking(j.working);
  }, [ws]);
  useEffect(() => { if (sid) { setMsgs(null); load(sid).catch(e => setErr(String(e.message ?? e))); } }, [sid, load]);
  useVisiblePoll(() => sid ? load(sid) : undefined, 3000, !!sid && working);
  useEffect(() => { requestAnimationFrame(() => body.current && (body.current.scrollTop = body.current.scrollHeight)); }, [msgs, sending, working, showHelp]);

  const byId = (id: string) => agents.find(a => a.id === id) ?? null;
  function openChat(sx: Session) {
    const a = byId(sx.agentId); if (a) setAgent(a);
    cancelRename();
    setErr(null); setWorking(false); setShowHelp(false); setSid(sx.id); setHistOpen(false); setPickAgent(false);
    writeActiveChatId(ws, sx.agentId, sx.id);
    setSessions(cur => cur?.map(x => x.id === sx.id ? { ...x, unread: 0 } : x) ?? cur);
  }
  function switchAgent(a: AgentInfo) {
    cancelRename();
    setAgent(a); setErr(null); setWorking(false); setShowHelp(false); setPickAgent(false); setHistOpen(false);
    const picked = pickContinuitySession(sessions ?? [], a.id, { savedId: readActiveChatId(ws, a.id) });
    if (picked) {
      setSid(picked.id);
      writeActiveChatId(ws, a.id, picked.id);
      setSessions(cur => cur?.map(x => x.id === picked.id ? { ...x, unread: 0 } : x) ?? cur);
    } else {
      setSid(null);
      setMsgs([]);
    }
  }
  function newChat(a: AgentInfo = agent) {
    cancelRename();
    setAgent(a); setSid(null); setMsgs([]); setWorking(false); setErr(null); setShowHelp(false); setPickAgent(false); setHistOpen(false);
  }

  async function send(content = text) {
    if (!content.trim() && !files.length) return;
    setErr(null); setShowHelp(false); setSending(content);
    try {
      let id = sid;
      if (!id) {
        const title = content.trim().split("\n")[0].slice(0, 60) || "New chat";
        const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ws, agentId: agent.id, title }) });
        const j = await r.json(); if (j.error) throw new Error(j.error);
        id = j.id as string;
        writeDraft(`chat:new:${agent.id}`, null); writeDraft(`chat:${id}`, { text: content }); // the draft moves to the new chat
        writeActiveChatId(ws, agent.id, id);
        setSid(id);
        setSessions(s => [{ id: id!, agentId: agent.id, title, updatedAt: new Date().toISOString(), unread: 0, last: content.trim().slice(0, 120) }, ...(s ?? [])]);
      } else {
        writeActiveChatId(ws, agent.id, id);
      }
      const fileIds = files.length ? await uploadAll(files, ws) : [];
      const r = await fetch(`/api/chat/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ws, text: content, files: fileIds }) });
      const j = await r.json(); if (j.error) throw new Error(j.error);
      setMsgs(j.messages); setWorking(true); setText(""); setFiles([]);
      emitChatSent({ ws, sessionId: id!, agentId: agent.id, text: content.trim() });
      setSessions(s => s?.map(x => x.id === id ? { ...x, updatedAt: new Date().toISOString(), last: content.trim().slice(0, 120) || x.last } : x).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) ?? s);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setSending(null); }
  }

  const lastReply = useMemo(() => [...(msgs ?? [])].reverse().find(m => !m.mine && m.text)?.text ?? "", [msgs]);
  const { shown, groups } = useMemo(() => {
    const list = (sessions ?? []).filter(x => !onlyThis || x.agentId === agent.id);
    const out: [string, Session[]][] = [];
    for (const x of list) {
      const g = groupOf(x.updatedAt);
      const last = out[out.length - 1];
      if (last?.[0] === g) last[1].push(x);
      else out.push([g, [x]]);
    }
    return { shown: list, groups: out };
  }, [sessions, onlyThis, agent.id]);
  const fresh = !sid;
  const activeSession = useMemo(() => (sid ? sessions?.find(x => x.id === sid) ?? null : null), [sid, sessions]);
  const showManagerHelp = shouldShowManagerHelp({
    isMika,
    isHydrating,
    isSending: sending !== null,
    isWorking: working,
    messageCount: msgs?.length ?? 0,
    showHelp,
  });

  return (
    <div className={`chatmodal ${histOpen ? "hist-open" : ""}`} role="dialog" aria-modal="true" aria-label={`Chat with ${agent.name}`}>
      <aside className="ch-side" aria-label="Chat history">
        <button className="btn primary ch-new" onClick={() => newChat()}><Px name="plus" size="0.9em" /> New topic</button>
        <div className="ch-filter" role="group" aria-label="Show chats">
          <button aria-pressed={onlyThis} onClick={() => setOnlyThis(true)}>This agent</button>
          <button aria-pressed={!onlyThis} onClick={() => setOnlyThis(false)}>All agents</button>
        </div>
        <div className="ch-list">
          {sessions === null && <div className="loading"><span className="spinner sm" /> Loading chats…</div>}
          {sessions && !shown.length && <p className="hint">No chats yet.</p>}
          {groups.map(([g, list]) => (
            <div key={g}>
              <div className="ch-group">{g}</div>
              {list.map(x => {
                const isEditingHere = editingId === x.id && editingWhere === "side";
                const isActive = x.id === sid;
                return isEditingHere ? (
                  <form key={x.id} className="ch-edit-form" onSubmit={commitRename}>
                    <input
                      type="text"
                      className="ch-edit-input"
                      value={editTitle}
                      maxLength={MAX_CHAT_TITLE_LEN}
                      autoFocus
                      onFocus={e => e.currentTarget.select()}
                      onChange={e => setEditTitle(e.target.value)}
                      aria-label="Ganti judul topik"
                    />
                    <button type="submit" className="ch-edit-act ok" title="Simpan judul (Enter)" aria-label="Simpan judul">
                      <Px name="check" size="0.9em" />
                    </button>
                    <button type="button" className="ch-edit-act" onClick={cancelRename} title="Batal (Esc)" aria-label="Batal">
                      <Px name="close" size="0.85em" />
                    </button>
                  </form>
                ) : (
                  <div key={x.id} className={`ch-item-row${isActive ? " is-active" : ""}`}>
                    <button
                      type="button"
                      className="ch-item"
                      aria-current={isActive ? "true" : undefined}
                      onClick={() => openChat(x)}
                      onDoubleClick={e => { e.preventDefault(); beginRename(x.id, x.title, "side"); }}
                      title={`${x.title} (double-click untuk ganti judul)`}
                    >
                      <AgentIc a={byId(x.agentId)} />
                      <span className="ch-t"><b>{x.title}</b><small>{byId(x.agentId)?.name ?? "Agent"}</small></span>
                      {x.unread > 0 && <span className="sl-badge">{x.unread}</span>}
                    </button>
                    <div className="ch-item-acts">
                      <button
                        type="button"
                        className="ch-rename-btn"
                        onClick={e => { e.stopPropagation(); beginRename(x.id, x.title, "side"); }}
                        title="Ganti judul topik"
                        aria-label={`Ganti judul topik ${x.title}`}
                      >
                        <Px name="edit" size="0.88em" />
                      </button>
                      <button
                        type="button"
                        className="ch-rename-btn ch-archive-btn"
                        onClick={e => { e.stopPropagation(); void archiveTopic(x); }}
                        title="Arsipkan topik"
                        aria-label={`Arsipkan topik ${x.title}`}
                      >
                        <Px name="close" size="0.8em" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {archivedUndo && (
          <div className="ch-undo" role="status">
            <span>Topik diarsipkan</span>
            <button type="button" className="linkish" onClick={() => void undoArchive()}>Undo</button>
            <button type="button" className="ch-edit-act" onClick={() => setArchivedUndo(null)} aria-label="Tutup">
              <Px name="close" size="0.75em" />
            </button>
          </div>
        )}
      </aside>

      <section className="ch-main">
        <div className="dhead">
          <button className="btn sm ch-histbtn" onClick={() => setHistOpen(o => !o)} aria-expanded={histOpen}><Px name="clock" /> History</button>
          <div className="ch-who">
            <div className="ch-who-inner">
              <button className="ch-agentbtn ch-avbtn" onClick={() => setPickAgent(p => !p)} aria-expanded={pickAgent}
                title="Switch agent (resumes their ongoing chat)">
                <span className="avatar"><CharacterFace face={agent.face} size={42} shape="circle" /></span>
              </button>
              <div className="meta">
                <button className="ch-agentbtn" onClick={() => setPickAgent(p => !p)} aria-expanded={pickAgent}
                  title="Switch agent (resumes their ongoing chat)">
                  <h2>{agent.name}<span className="caret"> ▾</span><span className="ch-kind-pill">Chat · bukan task</span></h2>
                </button>
                {!fresh && activeSession && editingId === activeSession.id && editingWhere === "head" ? (
                  <form className="ch-edit-form is-head" onSubmit={commitRename}>
                    <input
                      type="text"
                      className="ch-edit-input"
                      value={editTitle}
                      maxLength={MAX_CHAT_TITLE_LEN}
                      autoFocus
                      onFocus={e => e.currentTarget.select()}
                      onChange={e => setEditTitle(e.target.value)}
                      aria-label="Ganti judul topik"
                    />
                    <button type="submit" className="ch-edit-act ok" title="Simpan judul (Enter)" aria-label="Simpan judul">
                      <Px name="check" size="0.85em" />
                    </button>
                    <button type="button" className="ch-edit-act" onClick={cancelRename} title="Batal (Esc)" aria-label="Batal">
                      <Px name="close" size="0.8em" />
                    </button>
                  </form>
                ) : !fresh && activeSession ? (
                  <button
                    type="button"
                    className="ch-topic-btn"
                    onClick={() => beginRename(activeSession.id, activeSession.title, "head")}
                    title="Klik untuk ganti judul topik"
                  >
                    <span className="role">{activeSession.title}</span>
                    <span className="ch-topic-ic" aria-hidden="true"><Px name="edit" size="0.85em" /></span>
                  </button>
                ) : (
                  <span className="role">{fresh ? "Topik baru · tidak jadi task sampai kamu klik 'Turn into a task'" : "Active conversation"}</span>
                )}
              </div>
            </div>
            {pickAgent && (
              <div className="ch-agents" role="listbox" aria-label="Pick an agent">
                {agents.map(a => (
                  <button key={a.id} role="option" aria-selected={a.id === agent.id} className="ch-item" onClick={() => switchAgent(a)}>
                    <AgentIc a={a} /><span className="ch-t"><b>{a.name}</b><small>{a.role ? a.role.split(/[.:\n]/)[0].slice(0, 50) : "AI agent"}</small></span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {!fresh && <button className="btn sm" onClick={() => newChat()} title="Start a separate conversation for a new topic"><Px name="plus" size="0.85em" /> New topic</button>}
          {isMika && <button className="btn sm" onClick={() => setShowHelp(h => !h)} aria-expanded={showManagerHelp}><Px name="idea" /> What can {MANAGER} do?</button>}
          <button className="x" onClick={onClose} aria-label="Close"><Px name="close" size="1em" /></button>
        </div>

        <div className="dbody" ref={body}>
          {err && <div className="note bad">{err}</div>}
          {msgs === null || isHydrating ? <div className="loading"><span className="spinner" /> Opening chat…</div> : (
            <div className="thread">
              {msgs.length === 0 && !sending && !isMika && (
                <div className="ch-hello"><CharacterFace face={agent.face} size={56} shape="rounded" /><b>Chat with {agent.name}</b><span>Share an idea, ask for an opinion, or ask for an example.</span></div>
              )}
              {msgs.map(m => (
                <div key={m.id} className={`msg ${m.mine ? "me" : "bot"}`}>
                  <div className="from"><span className="from-who">{m.mine ? "You" : <><CharacterFace face={agent.face} size={18} shape="circle" /> {agent.name}</>}</span><span>{m.when}</span></div>
                  {m.text && <div className="md">{md(m.text, ws)}</div>}
                  {m.failed && <div className="note bad">{m.failed}</div>}
                  {m.files.map(f => <FilePreview key={f.id} f={f} />)}
                </div>
              ))}
              {sending !== null && <div className="msg me sending"><div className="from"><span>You</span><span><span className="spinner sm" /> sending…</span></div>{sending && <div className="md">{md(sending, ws)}</div>}</div>}
              {showManagerHelp && (
                <div className="mikahelp">
                  <div className="mh-head">
                    <b><Px name="wave" /> Hi! Here is what we can do together:</b>
                    {msgs.length > 0 && (
                      <button type="button" className="btn sm ghost mh-close" onClick={() => setShowHelp(false)} aria-label="Tutup menu bantuan">
                        <Px name="close" size="0.85em" /> Tutup
                      </button>
                    )}
                  </div>
                  <div className="mh-grid">
                    {MIKA_CAN.map(c => (
                      <button key={c.label} className="mh-item" onClick={() => { setText(c.prompt); setShowHelp(false); document.getElementById("chat-msg")?.focus(); }}>
                        <span className="mh-ic"><Px name={c.icon} /></span><span><b>{c.label}</b><small>{c.hint}</small></span>
                      </button>
                    ))}
                  </div>
                  <small className="mh-foot">Pick one to start. You can edit the message before sending it.</small>
                </div>
              )}
              {working && sending === null && (
                <div className="live live-running" role="status"><span className="dots"><i /><i /><i /></span>
                  {laptopOn ? `${agent.name} is typing…` : <><Px name="moon" /> Laptop off. {agent.name} replies when it is back on.</>}</div>
              )}
            </div>
          )}
        </div>

        <div className="compose">
          {lastReply && (
            <div className="chiprow proceed">
              <span className="hint">Happy with it?</span>
              <button className="btn sm" onClick={() => onMakeTask(lastReply, agent.id)}><Px name="todo" /> Turn into a task for {agent.name}</button>
              {isMika && <button className="btn sm" disabled={!!sending || working} onClick={() => send("OK, proceed. Please split what we discussed into tasks for the right agents (with due dates and who should review), create them, then list the tasks you created.")}><Px name="todo" /> Ask {MANAGER} to split it into team tasks</button>}
            </div>
          )}
          <GrowText id="chat-msg" value={text} onChange={e => setText(e.target.value)} placeholder={`Message ${agent.name}…`}
            onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }}
            onPaste={e => { const p = [...e.clipboardData.files]; if (p.length) { e.preventDefault(); setFiles([...files, ...p]); } }} />
          <FilePicker files={files} onChange={setFiles} />
          <div className="row">
            <span className="hint">Cmd+Enter to send</span>
            <button className="btn primary" disabled={(!text.trim() && !files.length) || sending !== null} onClick={() => send()}>{sending !== null ? <><span className="spinner sm" /> Sending…</> : "Send"}</button>
          </div>
        </div>
      </section>
    </div>
  );
}
