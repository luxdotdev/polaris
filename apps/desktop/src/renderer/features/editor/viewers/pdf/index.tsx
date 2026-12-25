import { useCallback, useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { ViewerProps } from "../index.ts";
import { openPdf } from "./document.ts";
import { Page } from "./Page.tsx";
import { fitScale, matches, pdfError, zoomStep, type Zoom } from "./model.ts";
import { type OpenPdf, OpeningNotice, OpeningView, usePdfOpening } from "./opening.tsx";
import "./pdf.css";

const openWithPdfJs: OpenPdf = (file, failed) => {
  const { task, close } = openPdf(file, failed);

  return {
    promise: task.promise,
    onPassword: (ask) => {
      task.onPassword = ask;
    },
    close,
  };
};

export default function Viewer({ file, onClose, closeLabel }: ViewerProps) {
  const { view, submit, tryAgain } = usePdfOpening(file, openWithPdfJs);

  if (OpeningView.$is("Open")(view)) return <Document key={file.path} pdf={view.pdf} />;

  return (
    <OpeningNotice
      file={file}
      view={view}
      onSubmit={submit}
      onTryAgain={tryAgain}
      onClose={onClose}
      closeLabel={closeLabel}
    />
  );
}

function Document({ pdf }: { pdf: PDFDocumentProxy }) {
  "use no memo";
  const root = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [bounds, setBounds] = useState({ width: 800, height: 600 });
  const [zoom, setZoom] = useState<Zoom>("width");

  const [dimensions, setDimensions] = useState<Record<number, { width: number; height: number }>>(
    {}
  );

  const [query, setQuery] = useState("");
  const [finding, setFinding] = useState(false);
  const [results, setResults] = useState<Array<{ page: number; offset: number }>>([]);
  const [selected, setSelected] = useState(-1);
  const [searchError, setSearchError] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const first = dimensions[1] ?? { width: 612, height: 792 };
  const scale = fitScale(zoom, bounds.width, bounds.height, first.width, first.height);

  const measured = useCallback(
    (number: number, width: number, height: number) =>
      setDimensions((old) =>
        old[number]?.width === width && old[number]?.height === height
          ? old
          : { ...old, [number]: { width, height } }
      ),
    []
  );

  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual owns mutable measurements; this component opts out of compiler memoization.
  const virtual = useVirtualizer({
    count: pdf.numPages,
    getScrollElement: () => scroll.current,
    estimateSize: (index) => (dimensions[index + 1]?.height ?? first.height) * scale + 24,
    overscan: 1,
  });

  useEffect(() => {
    virtual.measure();
  }, [scale, dimensions, virtual]);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    const node = scroll.current!;

    const observer = new ResizeObserver(() =>
      setBounds({ width: node.clientWidth, height: node.clientHeight })
    );

    observer.observe(node);

    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    setResults([]);
    setSelected(-1);
    setSearchError("");

    if (!query) {
      setFinding(false);

      return;
    }

    setFinding(true);

    const timer = setTimeout(() => {
      const run = async () => {
        const found: Array<{ page: number; offset: number }> = [];

        for (let number = 1; number <= pdf.numPages && active; number++) {
          const page = await pdf.getPage(number);
          const content = await page.getTextContent();

          if (!active) return;
          const value = content.items.map((item) => ("str" in item ? item.str : "")).join("");

          for (const offset of matches(value, query)) found.push({ page: number, offset });
          // Visible pages own their render resources; cleanup defers while rendering.
          page.cleanup();
        }

        if (active) {
          setResults(found);
          setFinding(false);
        }
      };

      void run().catch((reason) => {
        if (active) {
          setSearchError(pdfError(reason));
          setFinding(false);
        }
      });
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pdf, query]);

  const go = (number: number) =>
    virtual.scrollToIndex(Math.max(0, Math.min(pdf.numPages - 1, number - 1)), { align: "start" });

  const next = (direction: number) => {
    if (!results.length) return;

    const index =
      selected < 0
        ? direction > 0
          ? 0
          : results.length - 1
        : (selected + direction + results.length) % results.length;

    setSelected(index);
    go(results[index]!.page);
  };

  const items = virtual.getVirtualItems();

  const current =
    (items.find((item) => item.end > (scroll.current?.scrollTop ?? 0) + 12)?.index ?? 0) + 1;

  return (
    <section
      className="pdf-viewer"
      ref={root}
      tabIndex={-1}
      onPointerDown={(event) => {
        if (event.target instanceof Element && !event.target.closest("button,input,select,a"))
          root.current?.focus({ preventScroll: true });
      }}
      aria-label="PDF viewer"
      onKeyDownCapture={(event) => {
        if (!(event.metaKey || event.ctrlKey)) return;

        if (event.key.toLowerCase() === "f") {
          event.preventDefault();
          event.stopPropagation();
          setFindOpen(true);
          requestAnimationFrame(() => search.current?.focus());
        }

        if (["=", "+", "-", "0"].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          setZoom(event.key === "0" ? "width" : zoomStep(scale, event.key === "-" ? -1 : 1));
        }
      }}
    >
      <div className="pdf-toolbar" role="toolbar" aria-label="PDF controls">
        <button aria-label="Previous page" disabled={current === 1} onClick={() => go(current - 1)}>
          ‹
        </button>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            go(Number(data.get("page")));
          }}
        >
          <label>
            Page{" "}
            <input
              key={current}
              name="page"
              aria-label="Go to page"
              type="number"
              min={1}
              max={pdf.numPages}
              defaultValue={current}
              style={{ width: 64 }}
            />{" "}
            of {pdf.numPages}
          </label>
        </form>
        <button
          aria-label="Next page"
          disabled={current === pdf.numPages}
          onClick={() => go(current + 1)}
        >
          ›
        </button>
        <button aria-label="Zoom out" onClick={() => setZoom(zoomStep(scale, -1))}>
          −
        </button>
        <span>{Math.round(scale * 100)}%</span>
        <button aria-label="Zoom in" onClick={() => setZoom(zoomStep(scale, 1))}>
          +
        </button>
        <select
          aria-label="Page fit"
          value={zoom === "width" || zoom === "page" ? zoom : "custom"}
          onChange={(event) => setZoom(event.target.value === "page" ? "page" : "width")}
        >
          <option value="width">Fit width</option>
          <option value="page">Fit page</option>
          <option value="custom" disabled>
            Custom zoom
          </option>
        </select>
        <button
          onClick={() => {
            setFindOpen(true);
            requestAnimationFrame(() => search.current?.focus());
          }}
        >
          Find
        </button>
        {findOpen && (
          <>
            <input
              ref={search}
              aria-label="Find in PDF"
              placeholder="Find in document"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  next(event.shiftKey ? -1 : 1);
                }

                if (event.key === "Escape") {
                  setFindOpen(false);
                  setQuery("");
                }
              }}
            />
            <span role="status">
              {searchError || (finding ? "Searching…" : `${selected + 1} of ${results.length}`)}
            </span>
            <button aria-label="Previous match" disabled={!results.length} onClick={() => next(-1)}>
              ↑
            </button>
            <button aria-label="Next match" disabled={!results.length} onClick={() => next(1)}>
              ↓
            </button>
            <button
              aria-label="Close find"
              onClick={() => {
                setFindOpen(false);
                setQuery("");
              }}
            >
              ×
            </button>
          </>
        )}
      </div>
      <div className="pdf-scroll" ref={scroll}>
        <div
          style={{
            height: virtual.getTotalSize(),
            position: "relative",
            minWidth: first.width * scale + 48,
          }}
        >
          {items.map((item) => (
            <div
              key={item.key}
              data-index={item.index}
              ref={virtual.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                display: "flex",
                justifyContent: "center",
                padding: "12px 24px",
                transform: `translateY(${item.start}px)`,
              }}
            >
              <Page
                pdf={pdf}
                number={item.index + 1}
                scale={scale}
                query={query}
                activeOffset={
                  results[selected]?.page === item.index + 1 ? results[selected].offset : null
                }
                measured={measured}
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
