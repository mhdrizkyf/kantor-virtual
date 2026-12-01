import "server-only";
import { join } from "node:path";
import { readJsonFile, updateJsonLocked } from "./json-store";
import { normalizeChatTitle } from "./chat-panel-helpers";

const defaultPath = () => join(process.cwd(), "data", "chat-titles.json");

export function readChatTitles(filePath = defaultPath()): Record<string, string> {
  const raw = readJsonFile<Record<string, unknown>>(filePath, () => ({}), { tolerateInvalid: true });
  const out: Record<string, string> = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
  }
  return out;
}

export async function saveChatTitle(sessionId: string, rawTitle: string, filePath = defaultPath()): Promise<string> {
  const id = sessionId.trim();
  if (!id) throw new Error("Chat session ID is required.");
  const title = normalizeChatTitle(rawTitle);
  if (!title) throw new Error("Judul topik tidak boleh kosong.");
  return updateJsonLocked<Record<string, string>, string>(
    "chat-titles",
    filePath,
    () => ({}),
    current => ({
      next: { ...current, [id]: title },
      result: title,
    }),
    { tolerateInvalid: true }
  );
}
