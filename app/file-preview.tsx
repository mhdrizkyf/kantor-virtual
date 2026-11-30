"use client";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Px, PxSpan, rehypePx, type PxName } from "./pixel-icon";
import { localAttachmentHref } from "@/lib/attachment-meta";
import {
  appendFileQuery,
  buildPdfFragment,
  htmlSandboxValue,
  type HtmlViewerMode,
  type HtmlViewportMode,
  type PdfZoomMode,
} from "@/lib/viewer-utils";

type F = { id: string; name: string; url: string };
type Kind = "image" | "pdf" | "html" | "table" | "doc" | "text" | "slides" | "word" | "sheet" | "audio" | "video" | "other";

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypePx];
const PDF_ZOOM_STEPS = [75, 100, 125, 150, 175, 200] as const;

const ext = (n: string) => n.toLowerCase().split(".").pop() ?? "";
export function kindOf(name: string): Kind {
  const e = ext(name);
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(e)) return "image";
  if (e === "pdf") return "pdf";
  if (["mp3", "wav", "ogg", "m4a", "aac", "flac"].includes(e)) return "audio";
  if (["mp4", "webm", "mov", "m4v"].includes(e)) return "video";
  if (["html", "htm"].includes(e)) return "html";
  if (["csv", "tsv"].includes(e)) return "table";
  if (["md", "markdown"].includes(e)) return "doc";
  if (["txt", "json", "log", "yaml", "yml", "xml", "ts", "tsx", "js", "jsx", "py", "sh", "css", "sql"].includes(e)) return "text";
  if (e === "pptx") return "slides";
  if (e === "docx") return "word";
  if (e === "xlsx") return "sheet";
  return "other";
}
export const ICON: Record<Kind, PxName> = { image: "image", pdf: "pdf", html: "web", table: "chart", doc: "file", text: "file", slides: "board", word: "file", sheet: "chart", audio: "play", video: "play", other: "clip" };
export const LABEL: Record<Kind, string> = { image: "Image", pdf: "PDF", html: "Web page", table: "Table", doc: "Markdown", text: "Text", slides: "PowerPoint", word: "Word", sheet: "Excel", audio: "Audio", video: "Video", other: "File" };
const OFFICE: Kind[] = ["slides", "word", "sheet"];

function parseTable(text: string, sep: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

const MemoDocMarkdown = memo(function MemoDocMarkdown({ text, ws }: { text: string; ws: string }) {
  const components = useMemo(
    () => ({
      span: PxSpan,
      a: ({ node: _node, ...p }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) => (
        <a {...p} href={localAttachmentHref(p.href, ws)} target="_blank" rel="noreferrer" />
      ),
    }),
    [ws]
  );
  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={components}>
      {text}
    </ReactMarkdown>
  );
});

const HtmlViewer = memo(function HtmlViewer({ name, html, tall }: { name: string; html: string; tall?: boolean }) {
  const [mode, setMode] = useState<HtmlViewerMode>("interactive");
  const [viewport, setViewport] = useState<HtmlViewportMode>("desktop");
  const [reloadKey, setReloadKey] = useState(0);
  const [copied, setCopied] = useState(false);

  const openInNewTab = useCallback(() => {
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    window.open(blobUrl, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  }, [html]);

  const copySource = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(html);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, [html]);

  const lineCount = useMemo(() => html.split(/\r?\n/).length, [html]);
  const frameHeight = tall ? "calc(100dvh - 232px)" : 480;

  return (
    <div className="pv-viewer pv-html-viewer">
      <div className="pv-vbar" role="toolbar" aria-label={`HTML viewer controls for ${name}`}>
        <div className="pv-vbar-group">
          <div className="pv-seg" role="group" aria-label="HTML view mode">
            <button type="button" className="pv-seg-btn" aria-pressed={mode === "interactive"} onClick={() => setMode("interactive")}>
              Preview
            </button>
            <button type="button" className="pv-seg-btn" aria-pressed={mode === "static"} onClick={() => setMode("static")} title="Render without scripts">
              Static
            </button>
            <button type="button" className="pv-seg-btn" aria-pressed={mode === "source"} onClick={() => setMode("source")}>
              Source
            </button>
          </div>
          {mode !== "source" && (
            <div className="pv-seg" role="group" aria-label="Viewport size">
              <button type="button" className="pv-seg-btn" aria-pressed={viewport === "desktop"} onClick={() => setViewport("desktop")}>
                Desktop
              </button>
              <button type="button" className="pv-seg-btn" aria-pressed={viewport === "tablet"} onClick={() => setViewport("tablet")}>
                Tablet
              </button>
              <button type="button" className="pv-seg-btn" aria-pressed={viewport === "mobile"} onClick={() => setViewport("mobile")}>
                Mobile
              </button>
            </div>
          )}
        </div>
        <div className="pv-vbar-group">
          {mode === "source" ? (
            <>
              <span className="pv-vbar-note">{lineCount.toLocaleString()} lines</span>
              <button type="button" className="btn sm" onClick={copySource}>{copied ? "Copied" : "Copy HTML"}</button>
            </>
          ) : (
            <button type="button" className="btn sm" onClick={() => setReloadKey(k => k + 1)} title="Reload HTML preview">
              <Px name="refresh" /> Reload
            </button>
          )}
          <button type="button" className="btn sm" onClick={openInNewTab} title="Open rendered HTML in a new browser tab">
            Open tab ↗
          </button>
        </div>
      </div>

      {mode === "source" ? (
        <pre className="pv-text pv-html-source" style={{ maxHeight: frameHeight }}>{html}</pre>
      ) : (
        <div className={`pv-html-stage is-${viewport}`}>
          <iframe
            key={`${mode}-${reloadKey}`}
            title={name}
            srcDoc={html}
            sandbox={htmlSandboxValue(mode)}
            referrerPolicy="no-referrer"
            className="pv-frame pv-html-frame"
            style={{ height: frameHeight }}
          />
        </div>
      )}
    </div>
  );
});

const PdfViewer = memo(function PdfViewer({ f, tall }: { f: F; tall?: boolean }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [sizeBytes, setSizeBytes] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [zoom, setZoom] = useState<PdfZoomMode>("fit");
  const [pageInput, setPageInput] = useState("1");
  const [page, setPage] = useState<number>(1);

  const inlineUrl = useMemo(() => appendFileQuery(f.url, { name: f.name }), [f.url, f.name]);
  const downloadUrl = useMemo(() => appendFileQuery(f.url, { name: f.name, download: "1" }), [f.url, f.name]);

  useEffect(() => {
    let alive = true;
    let created: string | null = null;
    const ctrl = new AbortController();
    setErr(null);
    setBlobUrl(null);
    fetch(inlineUrl, { signal: ctrl.signal })
      .then(async r => {
        if (!r.ok) throw new Error(`Could not load PDF (${r.status})`);
        const buf = await r.arrayBuffer();
        if (!buf.byteLength) throw new Error("PDF file is empty.");
        const blob = new Blob([buf], { type: "application/pdf" });
        created = URL.createObjectURL(blob);
        if (alive) {
          setSizeBytes(buf.byteLength);
          setBlobUrl(created);
        } else {
          URL.revokeObjectURL(created);
        }
      })
      .catch(e => {
        if (!alive || (e instanceof DOMException && e.name === "AbortError")) return;
        setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
      ctrl.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [inlineUrl, reloadTick]);

  const fragment = useMemo(() => buildPdfFragment({ page, zoom }), [page, zoom]);
  const framedUrl = blobUrl ? `${blobUrl}${fragment}` : null;
  const frameHeight = tall ? "calc(100dvh - 232px)" : 540;

  const stepZoom = (dir: -1 | 1) => {
    setZoom(cur => {
      const currentNum = cur === "fit" ? 100 : cur;
      const idx = PDF_ZOOM_STEPS.findIndex(v => v >= currentNum);
      const base = idx < 0 ? PDF_ZOOM_STEPS.length - 1 : idx;
      const next = Math.max(0, Math.min(PDF_ZOOM_STEPS.length - 1, base + dir));
      return PDF_ZOOM_STEPS[next];
    });
  };

  const applyPage = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Math.max(1, Math.floor(Number(pageInput) || 1));
    setPage(parsed);
    setPageInput(String(parsed));
  };

  return (
    <div className="pv-viewer pv-pdf-viewer">
      <div className="pv-vbar" role="toolbar" aria-label={`PDF viewer controls for ${f.name}`}>
        <div className="pv-vbar-group">
          <div className="pv-seg" role="group" aria-label="PDF zoom">
            <button type="button" className="pv-seg-btn" onClick={() => stepZoom(-1)} disabled={!blobUrl} title="Zoom out" aria-label="Zoom out">−</button>
            <button type="button" className="pv-seg-btn" aria-pressed={zoom === "fit"} onClick={() => setZoom("fit")} disabled={!blobUrl} title="Fit width">
              {zoom === "fit" ? "Fit" : `${zoom}%`}
            </button>
            <button type="button" className="pv-seg-btn" onClick={() => stepZoom(1)} disabled={!blobUrl} title="Zoom in" aria-label="Zoom in">+</button>
          </div>
          <form className="pv-page-form" onSubmit={applyPage}>
            <label className="pv-vbar-note" htmlFor={`pdf-pg-${f.id}`}>Hal.</label>
            <input
              id={`pdf-pg-${f.id}`}
              type="number"
              min={1}
              className="pv-page-input"
              value={pageInput}
              disabled={!blobUrl}
              onChange={e => setPageInput(e.target.value)}
            />
            <button type="submit" className="btn sm" disabled={!blobUrl}>Go</button>
          </form>
        </div>
        <div className="pv-vbar-group">
          {sizeBytes !== null && (
            <span className="pv-vbar-note">
              {sizeBytes < 1048576 ? `${(sizeBytes / 1024).toFixed(0)} KB` : `${(sizeBytes / 1048576).toFixed(1)} MB`}
            </span>
          )}
          {blobUrl && (
            <a className="btn sm" href={blobUrl} target="_blank" rel="noreferrer" title="Open PDF in native browser viewer tab">
              Open tab ↗
            </a>
          )}
          <a className="btn sm" href={downloadUrl} download={f.name}>Download</a>
        </div>
      </div>

      {err ? (
        <div className="pv-pdf-fallback">
          <p className="desc">PDF preview unavailable ({err}).</p>
          <div className="pv-vbar-group">
            <button type="button" className="btn sm" onClick={() => setReloadTick(t => t + 1)}>Retry</button>
            <a className="btn sm primary" href={downloadUrl} download={f.name}>Download PDF</a>
          </div>
        </div>
      ) : !framedUrl ? (
        <div className="loading pv-pdf-loading"><span className="spinner sm" /> Loading PDF…</div>
      ) : (
        <div className="pv-pdf-stage" style={{ height: frameHeight }}>
          <object
            key={`${blobUrl}-${fragment}`}
            data={framedUrl}
            type="application/pdf"
            className="pv-pdf-obj"
            aria-label={f.name}
          >
            <iframe title={f.name} src={framedUrl} className="pv-frame pv-pdf-frame" />
          </object>
        </div>
      )}
    </div>
  );
});

export const AttachmentBody = memo(function AttachmentBody({ f, kind, tall }: { f: F; kind: Kind; tall?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const office = OFFICE.includes(kind);
  const needsText = kind === "html" || kind === "table" || kind === "doc" || kind === "text" || office;
  useEffect(() => {
    if (!needsText) return;
    let alive = true;
    setText(null);
    setErr(null);
    const reqUrl = office
      ? appendFileQuery(f.url, { mode: "office", name: f.name })
      : appendFileQuery(f.url, { mode: "text", name: f.name });
    fetch(reqUrl)
      .then(async r => { if (!r.ok) throw new Error(await r.text()); return r.text(); })
      .then(t => { if (alive) setText(t); })
      .catch(e => { if (alive) setErr(String(e.message ?? e)); });
    return () => { alive = false; };
  }, [f.url, f.name, needsText, office]);

  const ws = useMemo(() => new URL(f.url, "http://localhost").searchParams.get("ws") ?? "", [f.url]);
  const tableRows = useMemo(
    () => (kind === "table" && text !== null ? parseTable(text, ext(f.name) === "tsv" ? "\t" : ",") : null),
    [kind, text, f.name]
  );
  const formattedText = useMemo(() => {
    if (kind !== "text" || text === null) return text;
    if (ext(f.name) === "json") {
      try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
    }
    return text;
  }, [kind, text, f.name]);

  const h = tall ? "75vh" : 360;
  if (kind === "image") return <img src={f.url} alt={f.name} className="pv-img" />;
  if (kind === "pdf") return <PdfViewer f={f} tall={tall} />;
  if (kind === "audio") return <div className="pv-media"><audio src={f.url} controls preload="metadata" aria-label={f.name} /></div>;
  if (kind === "video") return <div className="pv-media"><video src={f.url} controls preload="metadata" aria-label={f.name} /></div>;
  if (err) return <p className="desc pv-err">Preview unavailable ({err.slice(0, 120)}). Download the file to open it.</p>;
  if (needsText && text === null) return <div className="loading"><span className="spinner sm" /> Loading preview…</div>;
  // Office files come back as a static page; the empty sandbox blocks scripts, forms and links.
  if (office) return <iframe title={f.name} srcDoc={text!} sandbox="" className="pv-frame" style={{ height: tall ? "78vh" : kind === "slides" ? 460 : h, background: "#eceaf0" }} />;
  if (kind === "html") return <HtmlViewer name={f.name} html={text!} tall={tall} />;
  if (kind === "table" && tableRows) {
    const [head, ...rest] = tableRows;
    return (
      <div className="pv-table" style={{ maxHeight: h }}>
        <table><thead><tr>{head?.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
          <tbody>{rest.slice(0, 300).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>
        {rest.length > 300 && <p className="desc">Showing 300 of {rest.length} rows.</p>}
      </div>
    );
  }
  if (kind === "doc") {
    return <div className="md pv-doc" style={{ maxHeight: h }}><MemoDocMarkdown text={text!} ws={ws} /></div>;
  }
  if (kind === "text") {
    return <pre className="pv-text" style={{ maxHeight: h }}>{formattedText}</pre>;
  }
  return <p className="desc pv-err">This file can&apos;t be previewed here. Download it to open.</p>;
});

/** Kartu lampiran dengan pratinjau seperti di Claude: halaman web, tabel, dokumen, gambar, PDF. */
const FilePreview = memo(function FilePreview({ f, startOpen }: { f: F; startOpen?: boolean }) {
  const kind = kindOf(f.name);
  const [open, setOpen] = useState(startOpen ?? (kind === "image" || kind === "pdf" || kind === "html" || kind === "table" || kind === "doc" || OFFICE.includes(kind)));
  const [full, setFull] = useState(false);
  const ws = useMemo(() => new URL(f.url, "http://localhost").searchParams.get("ws"), [f.url]);
  const isLocalFiles = f.url.startsWith("/api/files");
  const viewer = !isLocalFiles ? `/lampiran/${encodeURIComponent(f.id)}${ws ? `?ws=${encodeURIComponent(ws)}` : ""}` : null;
  const download = appendFileQuery(f.url, { download: "1" });
  return (
    <div className="pv">
      <div className="pv-head">
        <span className="pv-name"><Px name={ICON[kind]} /> {f.name} <small>{LABEL[kind]}</small></span>
        <span className="pv-actions">
          {kind !== "other" && <button className="btn sm" onClick={() => setOpen(!open)}>{open ? "Hide" : "View"}</button>}
          {kind !== "other" && <button className="btn sm" onClick={() => setFull(true)}>⤢ Expand</button>}
          {viewer && <a className="btn sm" href={viewer} target="_blank" rel="noreferrer">Open viewer</a>}
          <a className="btn sm" href={download} download={f.name}>Download</a>
        </span>
      </div>
      {open && <div className="pv-body"><AttachmentBody f={f} kind={kind} /></div>}
      {full && (
        <>
          <div className="scrim" style={{ zIndex: 40 }} onClick={() => setFull(false)} />
          <div className="modal pv-modal" role="dialog" aria-modal="true" aria-label={f.name} style={{ zIndex: 41 }}>
            <div className="pv-head"><b><Px name={ICON[kind]} /> {f.name}</b><button className="x" onClick={() => setFull(false)} aria-label="Close"><Px name="close" size="1em" /></button></div>
            <AttachmentBody f={f} kind={kind} tall />
          </div>
        </>
      )}
    </div>
  );
});

export default FilePreview;
