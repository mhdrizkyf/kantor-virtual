import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MULTICA_API_URL = "http://mock.multica.local";
process.env.MULTICA_TOKEN = "test-token";

test("Multica interactive 4-pack: Autopilots, Model/Thinking, Threaded Replies + Chat Archive, Member Presence", async t => {
  const dir = mkdtempSync(join(tmpdir(), "kantor-m4-"));
  const before = process.cwd();
  process.chdir(dir);

  let autopilotStatus = "active";
  let triggeredCount = 0;
  let lastAgentPatch: Record<string, unknown> | null = null;
  let lastCommentBody: Record<string, unknown> | null = null;
  let archivedRemotely = false;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const respond = (v: unknown, status = 200) =>
      new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

    if (path === "/api/workspaces") return respond({ workspaces: [{ id: "w1", name: "Studio", slug: "studio" }] });
    if (path === "/api/me") return respond({ id: "u1", name: "Rizky" });
    if (path === "/api/workspaces/w1") return respond({ id: "w1", name: "Studio", slug: "studio", settings: { kantor: { open: true } } });
    if (path === "/api/agents") {
      return respond({
        agents: [
          { id: "a1", name: "Mika", description: "Manager", avatar_url: null, runtime_id: "r1", status: "online", model: "gpt-5.3-codex", thinking_level: "medium", archived_at: null },
        ],
      });
    }
    if (path === "/api/projects") return respond({ projects: [] });
    if (path === "/api/runtimes") return respond({ runtimes: [{ id: "r1", name: "Codex", provider: "codex", status: "online", last_seen_at: new Date().toISOString(), owner_id: "u1" }] });
    if (path === "/api/workspaces/w1/members") return respond({ members: [{ id: "m1", user_id: "u1", name: "Rizky", email: "r@example.com", role: "owner" }] });

    // Autopilots
    if (path === "/api/autopilots" && method === "GET") {
      return respond({
        autopilots: [{ id: "ap1", title: "Daily Standup Digest", status: autopilotStatus, assignee_id: "a1", schedule: "0 9 * * 1-5", timezone: "Asia/Jakarta" }],
      });
    }
    if (path === "/api/autopilots/ap1" && method === "PATCH") {
      autopilotStatus = body.status;
      return respond({ id: "ap1", status: autopilotStatus });
    }
    if (path === "/api/autopilots/ap1/trigger" && method === "POST") {
      triggeredCount++;
      return respond({ ok: true });
    }

    // Agent model & thinking level
    if (path === "/api/agents/a1" && method === "PUT") {
      lastAgentPatch = body;
      return respond({ id: "a1", ...body });
    }

    // Chat sessions + archive
    if (path === "/api/chat/sessions" && method === "GET") {
      return respond({
        sessions: [
          { id: "s1", agent_id: "a1", project_id: null, title: "Topic One", status: "active", updated_at: "2026-12-01T06:00:00Z", created_at: "2026-12-01T05:00:00Z" },
        ],
      });
    }
    if (path === "/api/chat/sessions/s1" && method === "PATCH") {
      if (body.status === "archived") archivedRemotely = true;
      return respond({ ok: true });
    }

    // Threaded task comment
    if (path === "/api/issues/i1" && method === "GET") {
      return respond({
        id: "i1", identifier: "ST-1", title: "Review deck", status: "in_review", priority: "medium",
        due_date: null, start_date: null, project_id: null, assignee_type: "agent", assignee_id: "a1",
        updated_at: "2026-12-01T06:00:00Z", last_activity_at: "2026-12-01T06:00:00Z", description: "",
      });
    }
    if (path === "/api/issues/i1/comments" && method === "GET") {
      return respond({
        comments: [
          { id: "c1", author_type: "agent", author_id: "a1", content: "Draft ready", type: "comment", parent_id: null, created_at: "2026-12-01T05:00:00Z" },
          ...(lastCommentBody ? [{ id: "c2", author_type: "member", author_id: "u1", content: String(lastCommentBody.content), type: "comment", parent_id: lastCommentBody.parent_id ?? null, created_at: "2026-12-01T06:00:00Z" }] : []),
        ],
      });
    }
    if (path === "/api/issues/i1/comments" && method === "POST") {
      lastCommentBody = body;
      return respond({ id: "c2" });
    }
    if (path === "/api/issues/i1/attachments" || path === "/api/issues/i1/active-task") return respond({ attachments: [], tasks: [] });
    if (path === "/api/issues/i1" && method === "PUT") return respond({ ok: true });
    if (path.startsWith("/api/inbox")) return respond({ items: [], count: 0 });

    return respond({});
  }) as typeof fetch;

  try {
    await t.test("Autopilots API lists, pauses/resumes, and triggers routines", async () => {
      const { GET, PATCH, POST } = await import("../app/api/autopilots/route");
      const list = await (await GET(new Request("http://localhost/api/autopilots?ws=w1"))).json();
      assert.equal(list.autopilots.length, 1);
      assert.equal(list.autopilots[0].agent.name, "Mika");
      assert.equal(list.autopilots[0].status, "active");

      const paused = await PATCH(new Request("http://localhost/api/autopilots", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws: "w1", id: "ap1", status: "paused" }),
      }));
      assert.equal(paused.status, 200);
      assert.equal(autopilotStatus, "paused");

      const trig = await POST(new Request("http://localhost/api/autopilots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws: "w1", id: "ap1", action: "trigger" }),
      }));
      assert.equal(trig.status, 200);
      assert.equal(triggeredCount, 1);
    });

    await t.test("PATCH /api/crew updates agent AI model and thinking level", async () => {
      const { PATCH } = await import("../app/api/crew/route");
      const bad = await PATCH(new Request("http://localhost/api/crew", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws: "w1", agentId: "a1", thinkingLevel: "ultra-invalid" }),
      }));
      assert.equal(bad.status, 400);

      const ok = await PATCH(new Request("http://localhost/api/crew", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws: "w1", agentId: "a1", model: "claude-opus-4-6", thinkingLevel: "high" }),
      }));
      assert.equal(ok.status, 200);
      assert.deepEqual(lastAgentPatch, { model: "claude-opus-4-6", thinking_level: "high" });
    });

    await t.test("Threaded comment reply forwards parent_id and Chat DELETE archives with undo restore", async () => {
      const { POST: taskPost } = await import("../app/api/task/[id]/route");
      const replyRes = await taskPost(
        new Request("http://localhost/api/task/i1", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ws: "w1", action: "reply", text: "Looks great, please tweak slide 3", parentId: "c1" }),
        }),
        { params: Promise.resolve({ id: "i1" }) }
      );
      assert.equal(replyRes.status, 200);
      assert.equal(lastCommentBody?.parent_id, "c1");
      const detail = await replyRes.json();
      assert.equal(detail.messages.find((m: { id: string }) => m.id === "c2")?.parentId, "c1");

      const { DELETE: chatDelete, PATCH: chatPatch } = await import("../app/api/chat/[sid]/route");
      const { GET: chatGet } = await import("../app/api/chat/route");
      const del = await chatDelete(new Request("http://localhost/api/chat/s1?ws=w1", { method: "DELETE" }), { params: Promise.resolve({ sid: "s1" }) });
      assert.equal(del.status, 200);
      assert.equal(archivedRemotely, true);
      const afterDel = await (await chatGet(new Request("http://localhost/api/chat?ws=w1&sessionsOnly=1"))).json();
      assert.equal(afterDel.sessions.length, 0);

      // Undo restore brings topic back cleanly
      const restore = await chatPatch(
        new Request("http://localhost/api/chat/s1", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ws: "w1", archived: false }),
        }),
        { params: Promise.resolve({ sid: "s1" }) }
      );
      assert.equal(restore.status, 200);
      const afterRestore = await (await chatGet(new Request("http://localhost/api/chat?ws=w1&sessionsOnly=1"))).json();
      assert.equal(afterRestore.sessions.length, 1);
    });

    await t.test("buildBoard exposes meId, onlineMemberIds, and member online presence on cards", async () => {
      const { buildBoard } = await import("../lib/crew");
      const nowIso = new Date().toISOString();
      const board = buildBoard(
        {
          workspace: { id: "w1", name: "Studio", slug: "studio" },
          agents: [],
          projects: [],
          runtimes: [],
          members: [{ id: "m1", user_id: "u1", name: "Rizky", email: "r@example.com", role: "owner" }],
          issues: [
            {
              id: "i9", identifier: "ST-9", title: "Approve budget", status: "todo", priority: "high",
              due_date: null, start_date: null, project_id: null, assignee_type: "member", assignee_id: "u1",
              updated_at: nowIso, last_activity_at: nowIso,
            },
          ],
          runs: [],
          seen: { Rizky: nowIso },
        } as any,
        "u1"
      );
      assert.equal(board.meId, "u1");
      assert.deepEqual(board.onlineMemberIds, ["u1"]);
      assert.equal(board.cards[0].who?.kind, "member");
      assert.equal(board.cards[0].who?.online, true);
    });
  } finally {
    globalThis.fetch = originalFetch;
    process.chdir(before);
    rmSync(dir, { recursive: true, force: true });
  }
});
