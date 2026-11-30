import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanReplyPreview,
  detectNewChatReplies,
  pruneExpiredWatches,
  replyAlertKey,
  type ChatAgentSummary,
  type ChatSessionSummary,
  type SessionSnapshot,
} from "../lib/chat-reply-alerts";

test("Top-Right Chat Reply Pop-ups: detection, suppression, markdown cleanup, and lightweight sessions API", async t => {
  await t.test("cleanReplyPreview strips markdown syntax and truncates cleanly", () => {
    const raw = "## Draft **Final**\n- Cek [dokumen](https://example.com) dulu\n```ts\nconst x = 1;\n```\nSip, lanjut!";
    const cleaned = cleanReplyPreview(raw, 120);
    assert.doesNotMatch(cleaned, /\*\*|##|```|https:\/\/example\.com/);
    assert.match(cleaned, /Draft Final/);
    assert.match(cleaned, /• Cek dokumen dulu/);
    assert.match(cleaned, /\[code\]/);
    assert.ok(cleaned.length <= 120);
  });

  await t.test("detectNewChatReplies suppresses initial backlog, detects replies, respects active chat & dismiss", () => {
    const agents = new Map<string, ChatAgentSummary>([
      ["a1", { id: "a1", name: "Rara", face: "ayla", role: "Researcher" }],
      ["a2", { id: "a2", name: "Bima", face: "raka", role: "Designer" }],
    ]);

    const t0 = Date.parse("2026-11-30T06:00:00Z");
    const initialSessions: ChatSessionSummary[] = [
      { id: "s1", agentId: "a1", title: "Survei AI", updatedAt: "2026-11-30T05:50:00Z", unread: 2, last: "Pesan lama sebelum buka tab", lastRole: "assistant", lastId: "m0" },
    ];

    // 1. Initial hydration must not flood pop-ups for old unread threads
    const first = detectNewChatReplies(new Map<string, SessionSnapshot>(), initialSessions, agents, {
      initialized: false,
      activeSessionId: null,
      activeAgentId: null,
      watched: {},
      dismissedKeys: new Set(),
      now: t0,
    });
    assert.equal(first.alerts.length, 0);
    assert.equal(first.nextSnapshot.size, 1);

    // 2. User sends a message on s2; watched reply arrives even when Multica omits lastRole and unread=0
    const watched = {
      s2: { sentAt: t0, sentText: "Tolong cek copy broadcast ya", agentId: "a2" },
    };
    const afterUserSend: ChatSessionSummary[] = [
      ...initialSessions,
      { id: "s2", agentId: "a2", title: "Copy Broadcast", updatedAt: "2026-11-30T06:00:05Z", unread: 0, last: "Tolong cek copy broadcast ya", lastRole: "user", lastId: "m1" },
    ];
    const stepUser = detectNewChatReplies(first.nextSnapshot, afterUserSend, agents, {
      initialized: true,
      activeSessionId: null,
      activeAgentId: null,
      watched,
      dismissedKeys: new Set(),
      now: t0 + 5_000,
    });
    assert.equal(stepUser.alerts.length, 0, "user's own message must never trigger a pop-up");

    const afterAgentReply: ChatSessionSummary[] = [
      ...initialSessions,
      { id: "s2", agentId: "a2", title: "Copy Broadcast", updatedAt: "2026-11-30T06:00:14Z", unread: 0, last: "**Sudah saya rapikan**, tinggal review di baris kedua.", lastRole: null, lastId: "m2" },
    ];
    const stepReply = detectNewChatReplies(stepUser.nextSnapshot, afterAgentReply, agents, {
      initialized: true,
      activeSessionId: null,
      activeAgentId: null,
      watched,
      dismissedKeys: new Set(),
      now: t0 + 14_000,
    });
    assert.equal(stepReply.alerts.length, 1);
    assert.equal(stepReply.alerts[0].agentName, "Bima");
    assert.equal(stepReply.alerts[0].preview, "Sudah saya rapikan, tinggal review di baris kedua.");
    assert.deepEqual(stepReply.resolvedWatchedIds, ["s2"]);

    // 3. Active ChatPanel on s1 suppresses pop-up even when unread increases
    const s1Replied: ChatSessionSummary[] = [
      { id: "s1", agentId: "a1", title: "Survei AI", updatedAt: "2026-11-30T06:01:00Z", unread: 3, last: "Hasil survei sudah siap!", lastRole: "assistant", lastId: "m3" },
      ...afterAgentReply.slice(1),
    ];
    const suppressed = detectNewChatReplies(stepReply.nextSnapshot, s1Replied, agents, {
      initialized: true,
      activeSessionId: "s1",
      activeAgentId: "a1",
      watched: {},
      dismissedKeys: new Set(),
      now: t0 + 60_000,
    });
    assert.equal(suppressed.alerts.length, 0);

    // 4. Dismissed reply key does not re-trigger
    const dismissed = new Set([replyAlertKey(s1Replied[0])]);
    const afterDismiss = detectNewChatReplies(stepReply.nextSnapshot, s1Replied, agents, {
      initialized: true,
      activeSessionId: null,
      activeAgentId: null,
      watched: {},
      dismissedKeys: dismissed,
      now: t0 + 61_000,
    });
    assert.equal(afterDismiss.alerts.length, 0);

    // 5. Watch pruning drops entries older than TTL
    const pruned = pruneExpiredWatches(
      { old: { sentAt: t0 - 200_000, sentText: "hi", agentId: "a1" }, fresh: { sentAt: t0 - 10_000, sentText: "yo", agentId: "a2" } },
      t0,
      180_000,
    );
    assert.deepEqual(Object.keys(pruned), ["fresh"]);
  });

  await t.test("GET /api/chat?sessionsOnly=1 skips directory calls and POST /api/chat/[sid] markRead works", async () => {
    const before = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "kantor-crp-"));
    process.chdir(dir);
    process.env.MULTICA_TOKEN = "test-token";
    process.env.MULTICA_API_URL = "http://multica.test";

    const calledPaths: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      calledPaths.push(url.pathname);
      const respond = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/workspaces") return respond({ workspaces: [{ id: "w1", name: "Main HQ", slug: "main" }] });
      if (url.pathname === "/api/chat/sessions") {
        return respond({
          sessions: [{
            id: "s1",
            agent_id: "a1",
            project_id: null,
            title: "Sync pagi",
            status: "active",
            updated_at: "2026-11-30T06:10:00Z",
            created_at: "2026-11-30T06:00:00Z",
            unread_count: 1,
            last_message: { id: "m99", role: "assistant", content: "Siap, sudah saya update deck-nya!" },
          }],
        });
      }
      if (url.pathname === "/api/chat/sessions/s1/read") return respond({ ok: true });
      return respond({ error: `unexpected ${url.pathname}` }, 500);
    }) as typeof fetch;

    try {
      const { GET: chatGet } = await import("../app/api/chat/route");
      const { POST: chatSidPost } = await import("../app/api/chat/[sid]/route");

      const res = await chatGet(new Request("http://localhost/api/chat?ws=w1&sessionsOnly=1"));
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.sessions.length, 1);
      assert.equal(json.sessions[0].lastRole, "assistant");
      assert.equal(json.sessions[0].lastId, "m99");
      assert.equal(json.agents, undefined);
      assert.ok(!calledPaths.includes("/api/agents"), "sessionsOnly=1 must not fetch full directory");

      const readRes = await chatSidPost(
        new Request("http://localhost/api/chat/s1", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ws: "w1", markRead: true }),
        }),
        { params: Promise.resolve({ sid: "s1" }) },
      );
      assert.equal(readRes.status, 200);
      const readJson = await readRes.json();
      assert.equal(readJson.ok, true);
      assert.ok(calledPaths.includes("/api/chat/sessions/s1/read"));
    } finally {
      globalThis.fetch = originalFetch;
      process.chdir(before);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
