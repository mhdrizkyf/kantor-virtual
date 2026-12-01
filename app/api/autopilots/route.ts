import { NextResponse } from "next/server";
import { autopilots, loadDirectory, setAutopilotStatus, triggerAutopilot, workspace } from "@/lib/multica";
import { assignUniqueFaces, defaultFace } from "@/lib/character-presets";
import { readCharacters } from "@/lib/characters";
import { emitOfficeChange } from "@/lib/office-events";

export const dynamic = "force-dynamic";

export type AutopilotView = {
  id: string;
  title: string;
  status: "active" | "paused" | string;
  description: string | null;
  schedule: string | null;
  timezone: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  agent: { id: string; name: string; face: string | null } | null;
};

export async function GET(req: Request) {
  const ws = new URL(req.url).searchParams.get("ws");
  try {
    const [list, dir] = await Promise.all([
      autopilots(ws).catch(() => []),
      loadDirectory(ws),
    ]);
    const faces = assignUniqueFaces(dir.agents.map(a => a.id), readCharacters(dir.workspace.id));
    const items: AutopilotView[] = list.map(ap => {
      const aid = ap.assignee_id ?? ap.agent_id ?? null;
      const ag = aid ? dir.agents.find(a => a.id === aid) : undefined;
      return {
        id: ap.id,
        title: ap.title || "Untitled routine",
        status: ap.status || "paused",
        description: ap.description ?? null,
        schedule: ap.schedule ?? ap.cron ?? null,
        timezone: ap.timezone ?? null,
        lastRunAt: ap.last_run_at ?? null,
        nextRunAt: ap.next_run_at ?? null,
        agent: ag ? { id: ag.id, name: ag.name, face: faces[ag.id] ?? defaultFace(ag.id) } : null,
      };
    });
    return NextResponse.json({ workspaceId: dir.workspace.id, autopilots: items });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const b = (await req.json()) as { ws?: string; id?: string; status?: "active" | "paused" };
    if (!b.id) return NextResponse.json({ error: "Autopilot ID is required." }, { status: 400 });
    if (b.status !== "active" && b.status !== "paused") {
      return NextResponse.json({ error: "Status must be active or paused." }, { status: 400 });
    }
    const wsObj = await workspace(b.ws ?? null);
    await setAutopilotStatus(wsObj.id, b.id, b.status);
    emitOfficeChange(wsObj.id, "autopilot.updated");
    return NextResponse.json({ ok: true, id: b.id, status: b.status });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const b = (await req.json()) as { ws?: string; id?: string; action?: "trigger" };
    if (!b.id) return NextResponse.json({ error: "Autopilot ID is required." }, { status: 400 });
    if (b.action !== "trigger") return NextResponse.json({ error: "Unsupported autopilot action." }, { status: 400 });
    const wsObj = await workspace(b.ws ?? null);
    await triggerAutopilot(wsObj.id, b.id);
    emitOfficeChange(wsObj.id, "autopilot.triggered");
    return NextResponse.json({ ok: true, id: b.id, message: "Routine triggered in Multica." });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}
