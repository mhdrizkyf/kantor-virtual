// Pure helpers for the interactive HTML and PDF viewers.

export type HtmlViewerMode = "interactive" | "static" | "source";
export type HtmlViewportMode = "desktop" | "tablet" | "mobile";
export type PdfZoomMode = "fit" | number;

/**
 * Returns the iframe `sandbox` attribute for HTML previews.
 * - "interactive" allows scripts/forms/popups for rich HTML playbooks & charts,
 *   while deliberately OMITTING `allow-same-origin` so the document executes in an
 *   isolated opaque origin with zero access to Virtual Office cookies, DOM, or APIs.
 * - "static" disables scripts completely.
 */
export function htmlSandboxValue(mode: "interactive" | "static"): string {
  return mode === "interactive"
    ? "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
    : "";
}

/** Append query parameters safely whether `baseUrl` already has `?` or not. */
export function appendFileQuery(baseUrl: string, params: Record<string, string | undefined>): string {
  const entries = Object.entries(params).filter((pair): pair is [string, string] => pair[1] !== undefined && pair[1] !== "");
  if (!entries.length) return baseUrl;
  const sep = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${sep}${entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`;
}

/** Build a standards-compliant PDF open-parameters fragment (`#page=…&zoom=…` / `#view=FitH`). */
export function buildPdfFragment(opts: { page?: number | null; zoom?: PdfZoomMode }): string {
  const parts: string[] = [];
  if (typeof opts.page === "number" && Number.isFinite(opts.page) && opts.page >= 1) {
    parts.push(`page=${Math.floor(opts.page)}`);
  }
  if (opts.zoom === "fit" || opts.zoom === undefined) {
    parts.push("view=FitH");
  } else if (typeof opts.zoom === "number" && Number.isFinite(opts.zoom)) {
    const clamped = Math.max(50, Math.min(250, Math.round(opts.zoom)));
    parts.push(`zoom=${clamped}`);
  }
  return parts.length ? `#${parts.join("&")}` : "";
}
