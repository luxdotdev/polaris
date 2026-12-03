import { useEffect, useRef, useState, type CSSProperties } from "react";
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from "pdfjs-dist";
import { Schema } from "effect";
import { TextLayer as PdfTextLayer } from "./document.ts";
import { polaris } from "../../../bridge.ts";
import { matches, pdfError } from "./model.ts";

const Link = Schema.Struct({
  subtype: Schema.Literal("Link"),
  url: Schema.String,
  rect: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
});

function linkRect(rect: readonly number[], transform: number[]) {
  const point = (x: number, y: number) => [
    transform[0]! * x + transform[2]! * y + transform[4]!,
    transform[1]! * x + transform[3]! * y + transform[5]!,
  ];

  const a = point(rect[0]!, rect[1]!);
  const b = point(rect[2]!, rect[3]!);

  return [
    Math.min(a[0]!, b[0]!),
    Math.min(a[1]!, b[1]!),
    Math.max(a[0]!, b[0]!),
    Math.max(a[1]!, b[1]!),
  ];
}

export function Page({
  pdf,
  number,
  scale,
  query,
  activeOffset,
  measured,
}: {
  pdf: PDFDocumentProxy;
  number: number;
  scale: number;
  query: string;
  activeOffset: number | null;
  measured: (number: number, width: number, height: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [links, setLinks] = useState<Array<{ url: string; rect: number[] }>>([]);
  const [size, setSize] = useState({ width: 612 * scale, height: 792 * scale });
  const [ready, setReady] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let page: PDFPageProxy | undefined;
    let render: RenderTask | undefined;
    let layer: TextLayer | undefined;
    const surface = canvas.current!;
    const container = text.current!;

    const run = async () => {
      page = await pdf.getPage(number);

      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      setSize({ width: viewport.width, height: viewport.height });
      measured(number, viewport.width / scale, viewport.height / scale);

      const ratio = Math.min(
        window.devicePixelRatio || 1,
        Math.sqrt(16_777_216 / (viewport.width * viewport.height))
      );

      surface.width = Math.ceil(viewport.width * ratio);
      surface.height = Math.ceil(viewport.height * ratio);
      render = page.render({ canvas: surface, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      layer = new PdfTextLayer({
        container,
        viewport,
        textContentSource: page.streamTextContent(),
      });

      const [, , annotations]: [unknown, unknown, unknown[]] = await Promise.all([
        render.promise,
        layer.render(),
        page.getAnnotations(),
      ]);

      if (!cancelled)
        setLinks(
          annotations.flatMap((link) =>
            Schema.is(Link)(link) && /^https?:\/\//i.test(link.url)
              ? [{ url: link.url, rect: linkRect(link.rect, viewport.transform) }]
              : []
          )
        );

      if (!cancelled) setReady((v) => v + 1);
    };

    void run()
      .catch((reason) => {
        if (!cancelled) setError(pdfError(reason));
      })
      .finally(() => {
        if (cancelled) page?.cleanup();
      });

    return () => {
      cancelled = true;
      render?.cancel();
      layer?.cancel();
      container.replaceChildren();
      surface.width = surface.height = 0;
      page?.cleanup();
    };
  }, [pdf, number, scale, measured]);
  useEffect(() => {
    const container = text.current!;

    const spans = [...container.querySelectorAll("span")].filter(
      (span) => span.firstChild?.nodeType === Node.TEXT_NODE
    );

    let offset = 0;

    const runs = spans.map((span) => {
      const start = offset;
      offset += span.textContent.length;

      return { span, start, end: offset };
    });

    const hits = matches(spans.map((span) => span.textContent).join(""), query);

    for (const old of container.querySelectorAll(".pdf-match")) old.remove();
    const origin = container.getBoundingClientRect();

    for (const hit of hits) {
      const first = runs.find((run) => run.end > hit);
      const last = runs.find((run) => run.end >= hit + query.length);

      if (!first || !last) continue;
      const range = document.createRange();
      range.setStart(first.span.firstChild!, hit - first.start);
      range.setEnd(last.span.firstChild!, hit + query.length - last.start);

      for (const rect of range.getClientRects()) {
        const mark = document.createElement("div");
        mark.className = hit === activeOffset ? "pdf-match pdf-match-current" : "pdf-match";
        Object.assign(mark.style, {
          left: `${rect.left - origin.left}px`,
          top: `${rect.top - origin.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        });
        container.append(mark);

        if (hit === activeOffset) mark.scrollIntoView({ block: "center", inline: "nearest" });
      }
    }
  }, [query, ready, activeOffset]);

  const pageStyle: CSSProperties & { "--total-scale-factor": number } = {
    ...size,
    "--total-scale-factor": scale,
  };

  return (
    <div className="pdf-page" style={pageStyle} aria-label={`Page ${number}`}>
      <canvas ref={canvas} style={size} />
      <div ref={text} className="textLayer" />
      {links.map((link, index) => (
        <a
          key={index}
          href={link.url}
          aria-label={link.url}
          title={link.url}
          style={{
            position: "absolute",
            left: link.rect[0],
            top: link.rect[1],
            width: link.rect[2]! - link.rect[0]!,
            height: link.rect[3]! - link.rect[1]!,
          }}
          onClick={(event) => {
            event.preventDefault();
            void polaris().request("shell.openExternal", { url: link.url });
          }}
        />
      ))}
      {error && (
        <p role="status" className="pdf-page-error">
          {error}
        </p>
      )}
    </div>
  );
}
