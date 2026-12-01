// Pure client/server helpers for ChatPanel topic titles and Office Manager starter menu visibility.

export const MAX_CHAT_TITLE_LEN = 100;

/** Clean user-entered topic title: collapse line breaks/whitespace and cap length. */
export function normalizeChatTitle(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_CHAT_TITLE_LEN);
}

/** Prefer user-renamed local title over remote Multica title. */
export function resolveChatTitle(
  sessionId: string,
  remoteTitle?: string | null,
  customTitles?: Record<string, string>
): string {
  const custom = customTitles?.[sessionId]?.trim();
  if (custom) return custom;
  const fallback = (remoteTitle ?? "").trim();
  return fallback || "Chat";
}

/**
 * Determine whether the Office Manager "Hi! Here is what we can do together:" menu should appear.
 * - Never auto-appears in an ongoing chatroom that already has messages.
 * - Never appears while hydrating initial history, sending a message, or waiting for a reply.
 * - Only appears automatically on a genuinely empty new topic, or when explicitly toggled via `showHelp`.
 */
export function shouldShowManagerHelp(opts: {
  isMika: boolean;
  isHydrating: boolean;
  isSending: boolean;
  isWorking: boolean;
  messageCount: number;
  showHelp: boolean;
}): boolean {
  if (!opts.isMika || opts.isHydrating || opts.isSending || opts.isWorking) return false;
  if (opts.messageCount === 0) return true;
  return opts.showHelp;
}
