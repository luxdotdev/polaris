import { useEffect, useRef, useState } from "react";
import { Button } from "@polaris/ui";
import type { ViewerProps } from "../index.ts";
import { polaris } from "../../../bridge.ts";
import { editImageAsText } from "../../runtime/buffers.ts";
import { fitScale, panLimit, zoomScale, type Size } from "./geometry.ts";

export default function Viewer({ file }: ViewerProps) {
  const pane = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState(file);

  const [image, setImage] = useState<
    (Size & { url: string; ready: boolean; release: () => void }) | null
  >(null);

  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = useState<Size>({ width: 1, height: 1 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; origin: typeof pan } | null>(null);
  const svg = file.mimeType === "image/svg+xml";
  const scale = image === null ? 1 : (zoom ?? fitScale(image, size));

  if (source !== file) {
    setSource(file);
    setImage(null);
    setError(null);
    setZoom(null);
    setPan({ x: 0, y: 0 });
  }

  useEffect(() => {
    const abort = new AbortController();
    let url: string | null = null;

    const release = () => {
      if (url !== null) URL.revokeObjectURL(url);
      url = null;
    };

    void (async () => {
      const result = await polaris().request("images.read", {
        hostKey: file.hostKey,
        path: file.path,
      });

      if (!result.ok) throw new Error(result.error.message);
      abort.signal.throwIfAborted();
      const { bytes, mimeType, width, height } = result.value;
      url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
      setImage({ width, height, url, ready: false, release });
    })().catch((cause: unknown) => {
      if (!abort.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Image unavailable");
    });

    return () => {
      abort.abort();

      release();
    };
  }, [file]);

  useEffect(() => {
    const element = pane.current;

    if (element === null) return;

    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = pane.current;

    if (element === null) return;

    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom((value) => zoomScale(value ?? scale, Math.exp(-event.deltaY * 0.01)));
    };

    element.addEventListener("wheel", wheel, { passive: false });

    return () => element.removeEventListener("wheel", wheel);
  }, [scale]);

  const x = image === null ? 0 : panLimit(pan.x, image.width * scale, size.width);
  const y = image === null ? 0 : panLimit(pan.y, image.height * scale, size.height);

  const fit = () => {
    setZoom(null);
    setPan({ x: 0, y: 0 });
  };

  const changeZoom = (factor: number) => setZoom(zoomScale(scale, factor));

  return (
    <section
      role="presentation"
      className="text-text-default flex h-full min-h-0 flex-col"
      onKeyDown={(event) => {
        const moves = new Map<string, readonly [number, number]>([
          ["ArrowLeft", [40, 0]],
          ["ArrowRight", [-40, 0]],
          ["ArrowUp", [0, 40]],
          ["ArrowDown", [0, -40]],
        ]);

        const move = moves.get(event.key);

        if (move && event.target === pane.current) {
          event.preventDefault();
          setPan({ x: x + move[0], y: y + move[1] });
        }

        if (!(event.metaKey || event.ctrlKey)) return;

        if (event.key === "0") {
          event.preventDefault();
          event.stopPropagation();
          fit();
        }

        if (["=", "+", "-"].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          changeZoom(event.key === "-" ? 1 / 1.2 : 1.2);
        }
      }}
    >
      <div className="gap-gap border-hairline px-panel py-gap flex shrink-0 flex-wrap items-center border-b">
        <Button variant="ghost" size="sm" onClick={fit}>
          Fit
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          Actual size
        </Button>
        <Button variant="ghost" size="sm" aria-label="Zoom out" onClick={() => changeZoom(1 / 1.2)}>
          −
        </Button>
        <span className="text-caption text-text-subtle tabular-nums">
          {Math.round(scale * 100)}%
        </span>
        <Button variant="ghost" size="sm" aria-label="Zoom in" onClick={() => changeZoom(1.2)}>
          +
        </Button>
        {svg ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => editImageAsText(file.hostKey, file.path)}
          >
            Edit as text
          </Button>
        ) : null}
        <span className="text-caption text-text-subtle ml-auto tabular-nums">
          {image ? `${image.width} × ${image.height} · ` : ""}
          {file.size.toLocaleString()} bytes
        </span>
      </div>
      <div
        ref={pane}
        role="slider"
        aria-valuemin={5}
        aria-valuemax={3200}
        aria-valuenow={Math.round(scale * 100)}
        tabIndex={0}
        aria-label="Image preview; command plus or minus to zoom, command zero to fit"
        className="focus-visible:outline-starlight relative min-h-0 flex-1 overflow-hidden"
        style={{
          touchAction: "none",
          cursor:
            image && (image.width * scale > size.width || image.height * scale > size.height)
              ? "grab"
              : "default",
        }}
        onPointerDown={(event) => {
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, origin: { x, y } };
        }}
        onPointerMove={(event) => {
          const start = drag.current;

          if (start)
            setPan({
              x: start.origin.x + event.clientX - start.x,
              y: start.origin.y + event.clientY - start.y,
            });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        {error !== null || image === null ? (
          <div
            role="status"
            className="gap-gap p-panel absolute inset-0 flex flex-col items-center justify-center text-center"
          >
            <p className="text-body text-text-default">
              {error === null
                ? "Opening image…"
                : `Couldn't show ${file.path.split("/").pop() ?? "image"}`}
            </p>
            {error === null ? null : <p className="text-caption text-text-subtle">{error}</p>}
          </div>
        ) : (
          <img
            src={image.url}
            alt={file.path.split("/").pop() ?? "Image"}
            draggable={false}
            onLoad={(event) => {
              const element = event.currentTarget;
              setImage((current) =>
                current?.url !== element.src
                  ? current
                  : {
                      ...current,
                      ready: true,
                      width: element.naturalWidth,
                      height: element.naturalHeight,
                    }
              );
            }}
            onError={() => {
              image.release();
              setImage(null);
              setError("The image could not be decoded.");
            }}
            style={{
              visibility: image.ready ? "visible" : "hidden",
              position: "absolute",
              left: "50%",
              top: "50%",
              maxWidth: "none",
              width: image.width,
              height: image.height,
              transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${scale})`,
              backgroundColor: "var(--color-surface-sunken)",
              backgroundImage:
                "conic-gradient(var(--color-surface-raised) 25%, transparent 0 50%, var(--color-surface-raised) 0 75%, transparent 0)",
              backgroundSize: "16px 16px",
            }}
          />
        )}
      </div>
    </section>
  );
}
