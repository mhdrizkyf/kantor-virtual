"use client";
import { useCallback, useEffect, useState } from "react";
import type { WorkspaceMetrics } from "@/lib/metrics";
import type { IntegrationHealthItem } from "./api/integrations/route";
import type { AutopilotView } from "./api/autopilots/route";
import CharacterFace from "./character-face";
import { Px, PxText } from "./pixel-icon";

type ChainStepView = {
  id: string;
  stage: number;
  key: string;
  title: string;
  status: string;
  assignee: string | null;
  started: boolean;
};

type ChainView = {
  id: string;
  ws: string;
  title: string;
  status: "active" | "paused" | "completed" | "cancelled";
  paused: boolean;
  stageCount: number;
  totalSteps: number;
  doneSteps: number;
  createdAt: string | null;
  updatedAt: string | null;
  steps: ChainStepView[];
};

export default function WorkflowHubModal({
  ws,
  workspaceName,
  initialTab = "chains",
  onOpenTask,
  onClose,
}: {
  ws: string;
  workspaceName: string;
  initialTab?: "chains" | "autopilots" | "metrics" | "integrations";
  onOpenTask: (id: string, ws: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"chains" | "autopilots" | "metrics" | "integrations">(initialTab);
  const [chains, setChains] = useState<ChainView[] | null>(null);
  const [autopilotsList, setAutopilotsList] = useState<AutopilotView[] | null>(null);
  const [autopilotMsg, setAutopilotMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [metrics, setMetrics] = useState<WorkspaceMetrics | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationHealthItem[] | null>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookMsg, setWebhookMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadChains = useCallback(async () => {
    setErr(null);
    const r = await fetch(`/api/chains?ws=${encodeURIComponent(ws)}`);
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || "Could not load chains.");
    setChains(j.chains ?? []);
  }, [ws]);

  const loadAutopilots = useCallback(async () => {
    setErr(null);
    const r = await fetch(`/api/autopilots?ws=${encodeURIComponent(ws)}`);
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || "Could not load autopilots.");
    setAutopilotsList(j.autopilots ?? []);
  }, [ws]);

  const loadMetrics = useCallback(async () => {
    setErr(null);
    const r = await fetch(`/api/metrics?ws=${encodeURIComponent(ws)}`);
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || "Could not load metrics.");
    setMetrics(j);
  }, [ws]);

  const loadIntegrations = useCallback(async () => {
    setErr(null);
    const r = await fetch(`/api/integrations?ws=${encodeURIComponent(ws)}`);
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(j.error || "Could not load integrations.");
    setIntegrations(j.items ?? []);
  }, [ws]);

  useEffect(() => {
    if (tab === "chains") {
      loadChains().catch(e => setErr(e instanceof Error ? e.message : String(e)));
    } else if (tab === "autopilots") {
      loadAutopilots().catch(e => setErr(e instanceof Error ? e.message : String(e)));
    } else if (tab === "metrics") {
      loadMetrics().catch(e => setErr(e instanceof Error ? e.message : String(e)));
    } else {
      loadIntegrations().catch(e => setErr(e instanceof Error ? e.message : String(e)));
    }
  }, [tab, loadChains, loadAutopilots, loadMetrics, loadIntegrations]);

  async function toggleAutopilot(ap: AutopilotView) {
    const next = ap.status === "active" ? "paused" : "active";
    setBusyId(`ap:${ap.id}`);
    setAutopilotMsg(null);
    setErr(null);
    try {
      const r = await fetch("/api/autopilots", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, id: ap.id, status: next }),
      });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || "Could not update autopilot.");
      setAutopilotsList(cur => cur?.map(x => x.id === ap.id ? { ...x, status: next } : x) ?? cur);
      setAutopilotMsg({ ok: true, text: `"${ap.title}" ${next === "active" ? "diaktifkan" : "dijeda"}.` });
    } catch (e) {
      setAutopilotMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  }

  async function runAutopilotNow(ap: AutopilotView) {
    setBusyId(`ap-run:${ap.id}`);
    setAutopilotMsg(null);
    setErr(null);
    try {
      const r = await fetch("/api/autopilots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, id: ap.id, action: "trigger" }),
      });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || "Could not trigger autopilot.");
      setAutopilotMsg({ ok: true, text: `"${ap.title}" dipicu untuk berjalan sekarang.` });
      await loadAutopilots().catch(() => {});
    } catch (e) {
      setAutopilotMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId(null);
    }
  }

  async function testWebhook() {
    setTestingWebhook(true);
    setWebhookMsg(null);
    try {
      const r = await fetch("/api/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, action: "test-webhook" }),
      });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || "Webhook test failed.");
      setWebhookMsg({ ok: !!j.ok, text: j.message });
    } catch (e) {
      setWebhookMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTestingWebhook(false);
    }
  }

  async function mutateChain(id: string, action: "pause" | "resume" | "cancel" | "skip" | "delete" | "run", issueId?: string) {
    setBusyId(`${id}:${action}:${issueId ?? ""}`);
    setErr(null);
    try {
      const r = await fetch("/api/chains", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws, id: id || undefined, action, issueId }),
      });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || "Chain update failed.");
      await loadChains();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <section className="modal wfhub-modal" role="dialog" aria-modal="true" aria-label="Workflows and Insights">
        <div className="standup-head">
          <div>
            <span className="hlabel">{workspaceName} · Multica Workflow Hub</span>
            <h2><Px name="rocket" /> Workflows &amp; Insights</h2>
          </div>
          <button type="button" className="x" onClick={onClose} aria-label="Close">
            <Px name="close" size="1em" />
          </button>
        </div>

        <div className="tabs" role="tablist" style={{ padding: 0 }}>
          <button type="button" role="tab" className="tab" aria-selected={tab === "chains"} aria-pressed={tab === "chains"} onClick={() => setTab("chains")}>
            <Px name="play" /> Task Chains {chains ? `(${chains.filter(c => c.status === "active" || c.status === "paused").length})` : ""}
          </button>
          <button type="button" role="tab" className="tab" aria-selected={tab === "autopilots"} aria-pressed={tab === "autopilots"} onClick={() => setTab("autopilots")}>
            <Px name="clock" /> Autopilots {autopilotsList ? `(${autopilotsList.filter(a => a.status === "active").length}/${autopilotsList.length})` : ""}
          </button>
          <button type="button" role="tab" className="tab" aria-selected={tab === "metrics"} aria-pressed={tab === "metrics"} onClick={() => setTab("metrics")}>
            <Px name="sparkle" /> Operational Insights
          </button>
          <button type="button" role="tab" className="tab" aria-selected={tab === "integrations"} aria-pressed={tab === "integrations"} onClick={() => setTab("integrations")}>
            <Px name="gear" /> Integrations
          </button>
        </div>

        {err && <div className="note bad">{err}</div>}

        {tab === "chains" && (
          <div className="wfhub-body">
            <div className="wfhub-bar">
              <span className="desc">Sequential &amp; staged workflows with automatic handoff context.</span>
              <button
                type="button"
                className="btn sm"
                disabled={!!busyId}
                onClick={() => mutateChain("", "run")}
              >
                <Px name="refresh" /> Check &amp; advance now
              </button>
            </div>
            {!chains ? (
              <div className="loading"><span className="spinner" /> Loading chains…</div>
            ) : chains.length === 0 ? (
              <p className="desc">No task chains yet. Use the Delegate bar in the Office to launch a sequential or staged workflow.</p>
            ) : (
              <div className="wfhub-chains">
                {chains.map(c => {
                  const pct = c.totalSteps ? Math.round((c.doneSteps / c.totalSteps) * 100) : 0;
                  const active = c.status === "active" || c.status === "paused";
                  return (
                    <article key={c.id} className={`wf-chain st-${c.status}`}>
                      <header className="wf-chain-head">
                        <div>
                          <b><PxText text={c.title} /></b>
                          <small>
                            {c.doneSteps}/{c.totalSteps} steps done · {c.stageCount} stage{c.stageCount === 1 ? "" : "s"} · {c.status}
                          </small>
                        </div>
                        <div className="wf-chain-actions">
                          {c.status === "active" && (
                            <button type="button" className="btn sm" disabled={!!busyId} onClick={() => mutateChain(c.id, "pause")}>Pause</button>
                          )}
                          {c.status === "paused" && (
                            <button type="button" className="btn sm primary" disabled={!!busyId} onClick={() => mutateChain(c.id, "resume")}>Resume</button>
                          )}
                          {active ? (
                            <button type="button" className="btn sm" disabled={!!busyId} onClick={() => mutateChain(c.id, "cancel")}>Cancel</button>
                          ) : (
                            <button type="button" className="btn sm" disabled={!!busyId} onClick={() => mutateChain(c.id, "delete")}>Remove</button>
                          )}
                        </div>
                      </header>
                      <div className="wf-progress" aria-label={`${pct}% complete`}><i style={{ width: `${pct}%` }} /></div>
                      <ol className="wf-steps">
                        {c.steps.map(st => {
                          const done = /^(done|cancelled|canceled|completed|skipped)$/.test(st.status);
                          return (
                            <li key={st.id} className={done ? "is-done" : st.started ? "is-live" : ""}>
                              <span className="wf-stage-tag">S{st.stage}</span>
                              <button type="button" className="wf-step-link" onClick={() => { onClose(); onOpenTask(st.id, c.ws); }}>
                                <b><PxText text={st.title} /></b>
                                <small>{st.key}{st.assignee ? ` · ${st.assignee}` : ""} · {st.status}</small>
                              </button>
                              {active && !done && (
                                <button type="button" className="btn sm" disabled={!!busyId} onClick={() => mutateChain(c.id, "skip", st.id)} title="Skip this step so the next stage can start">
                                  Skip
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === "metrics" && (
          <div className="wfhub-body">
            {!metrics ? (
              <div className="loading"><span className="spinner" /> Computing workspace insights…</div>
            ) : (
              <>
                <div className="wf-kpi-grid">
                  <div className="wf-kpi">
                    <small>Task run success rate</small>
                    <strong>{metrics.runs.successRate !== null ? `${metrics.runs.successRate}%` : "—"}</strong>
                    <span>{metrics.runs.completed} ok · {metrics.runs.failed} failed{metrics.runs.chatRuns > 0 ? ` · ${metrics.runs.chatRuns} chat replies excluded` : ""}</span>
                  </div>
                  <div className="wf-kpi">
                    <small>First-pass approval</small>
                    <strong>{metrics.review.firstPassRate !== null ? `${metrics.review.firstPassRate}%` : "—"}</strong>
                    <span>{metrics.review.approvedRecent} approved · {metrics.review.revisedRecent} revised</span>
                  </div>
                  <div className="wf-kpi">
                    <small>Avg run duration</small>
                    <strong>{metrics.runs.avgDurationMin !== null ? `${metrics.runs.avgDurationMin}m` : "—"}</strong>
                    <span>{metrics.runs.active} active right now</span>
                  </div>
                  <div className="wf-kpi">
                    <small>Quota &amp; failovers</small>
                    <strong>{metrics.runs.quotaFailures}</strong>
                    <span>{metrics.runs.activeFailovers} switched · {metrics.review.waitingAnswerNow} waiting Q</span>
                  </div>
                </div>

                {metrics.providers.length > 0 && (
                  <div>
                    <div className="sect">AI Engines</div>
                    <div className="wf-prov-row">
                      {metrics.providers.map(p => (
                        <span key={p.provider} className="runtime-chip">
                          <i className={p.onlineRuntimes > 0 ? "on" : ""} />
                          {p.provider}: {p.onlineRuntimes}/{p.totalRuntimes} online · {p.completed} ok / {p.failed} fail
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="sect">Per-Agent Throughput &amp; Health</div>
                  <div className="wf-table-wrap">
                    <table className="wf-table">
                      <thead>
                        <tr>
                          <th>Agent</th>
                          <th>Open</th>
                          <th>Review</th>
                          <th>Runs (ok/fail)</th>
                          <th>Success</th>
                          <th>Avg time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {metrics.agents.map(a => (
                          <tr key={a.agentId}>
                            <td><b>{a.name}</b></td>
                            <td>{a.openTasks}</td>
                            <td>{a.inReview}</td>
                            <td>{a.completedRuns}/{a.failedRuns}</td>
                            <td>{a.successRate !== null ? `${a.successRate}%` : "—"}</td>
                            <td>{a.avgDurationMin !== null ? `${a.avgDurationMin}m` : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {tab === "autopilots" && (
          <div className="wfhub-body">
            <div className="wfhub-bar">
              <span className="desc">Rutinitas terjadwal Multica (Autopilots): aktifkan, jeda, atau jalankan langsung.</span>
              <button type="button" className="btn sm" onClick={() => loadAutopilots().catch(e => setErr(e instanceof Error ? e.message : String(e)))}>
                <Px name="refresh" /> Refresh
              </button>
            </div>
            {autopilotMsg && <div className={`note ${autopilotMsg.ok ? "good" : "bad"}`}>{autopilotMsg.text}</div>}
            {!autopilotsList ? (
              <div className="loading"><span className="spinner" /> Loading autopilots…</div>
            ) : !autopilotsList.length ? (
              <p className="desc">Belum ada Autopilot / rutinitas di workspace ini. Minta Office Manager di chat untuk membuat rutinitas harian atau mingguan.</p>
            ) : (
              <div className="int-grid">
                {autopilotsList.map(ap => {
                  const active = ap.status === "active";
                  const busyToggle = busyId === `ap:${ap.id}`;
                  const busyRun = busyId === `ap-run:${ap.id}`;
                  return (
                    <article key={ap.id} className={`int-card st-${active ? "connected" : "off"}`}>
                      <header className="int-head">
                        <b><PxText text={ap.title} /></b>
                        <span className={`pill ${active ? "p-done" : "p-paused"}`}>
                          {active ? "Active" : "Paused"}
                        </span>
                      </header>
                      {ap.description && <p className="int-sum">{ap.description}</p>}
                      <div className="ap-meta">
                        {ap.agent && (
                          <span className="ap-agent">
                            <CharacterFace face={ap.agent.face} size={18} shape="circle" />
                            <span>{ap.agent.name}</span>
                          </span>
                        )}
                        {ap.schedule && <span className="desc"><Px name="clock" /> {ap.schedule}{ap.timezone ? ` (${ap.timezone})` : ""}</span>}
                        {ap.lastRunAt && <small className="desc">Terakhir jalan: {new Date(ap.lastRunAt).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small>}
                        {ap.nextRunAt && <small className="desc">Berikutnya: {new Date(ap.nextRunAt).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small>}
                      </div>
                      <div className="int-foot">
                        <button type="button" className="btn sm" disabled={!!busyId} onClick={() => void toggleAutopilot(ap)}>
                          {busyToggle ? "Saving…" : active ? <><Px name="pause" /> Pause</> : <><Px name="play" /> Resume</>}
                        </button>
                        <button type="button" className="btn sm primary" disabled={!!busyId} onClick={() => void runAutopilotNow(ap)}>
                          {busyRun ? "Running…" : <><Px name="bolt" /> Run now</>}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === "integrations" && (
          <div className="wfhub-body">
            <div className="wfhub-bar">
              <span className="desc">Live health for outbound webhooks, Telegram, WhatsApp Assistant, Taiga &amp; Knowledge folders.</span>
              <button type="button" className="btn sm" onClick={() => loadIntegrations().catch(e => setErr(e instanceof Error ? e.message : String(e)))}>
                <Px name="refresh" /> Refresh
              </button>
            </div>
            {webhookMsg && <div className={`note ${webhookMsg.ok ? "good" : "bad"}`}>{webhookMsg.text}</div>}
            {!integrations ? (
              <div className="loading"><span className="spinner" /> Checking integrations…</div>
            ) : (
              <div className="int-grid">
                {integrations.map(item => (
                  <article key={item.id} className={`int-card st-${item.status}`}>
                    <header className="int-head">
                      <b>{item.name}</b>
                      <span className={`pill ${item.status === "connected" ? "p-done" : item.status === "warning" ? "p-paused" : "p-locked"}`}>
                        {item.status === "connected" ? "Connected" : item.status === "warning" ? "Needs attention" : "Off"}
                      </span>
                    </header>
                    <p className="int-sum">{item.summary}</p>
                    <small className="desc">{item.detail}</small>
                    {item.canTest && (
                      <div className="int-foot">
                        <button type="button" className="btn sm" disabled={testingWebhook} onClick={testWebhook}>
                          {testingWebhook ? "Testing…" : <><Px name="bolt" /> Test webhook</>}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </>
  );
}
