import { Button } from "@polaris/ui";
import { useEffect, useId, useRef, useState } from "react";
import type { ViewerProps } from "../index.ts";
import { acceleratorLabel, matches, parseChord } from "../../../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../../../shared/keymap.ts";
import { COPY_LIMIT, fileSizeLabel, offsetLabel, parseOffset, ROW_BYTES } from "./model.ts";
import { HexRow } from "./HexRow.tsx";
import { selectionText } from "./copy.ts";
import { useHex } from "./useHex.ts";

export default function Viewer({ file }: ViewerProps) {
  return <HexViewer key={`${file.hostKey}:${file.path}:${file.size}`} file={file} />;
}

function HexViewer({ file }: Pick<ViewerProps, "file">) {
  const {
    viewport,
    probe,
    reader,
    first,
    scrollTop,
    start,
    end,
    geometry,
    rowHeight,
    onScroll,
    reveal,
  } = useHex(file);

  const id = useId();
  const goShortcut = acceleratorLabel(FIELD_CHORDS.goToOffset);
  const [selected, setSelected] = useState(false);
  const [anchor, setAnchor] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [offset, setOffset] = useState("");
  const [message, setMessage] = useState("");
  const [copying, setCopying] = useState(false);
  const offsetField = useRef<HTMLInputElement>(null);
  const copyController = useRef<AbortController | null>(null);
  const count = selected && file.size ? Math.abs(cursor - anchor) + 1 : 0;
  useEffect(() => () => copyController.current?.abort(), []);

  const select = (next: number, extend: boolean) => {
    if (!file.size) return;
    const clamped = Math.max(0, Math.min(file.size - 1, next));
    setSelected(true);
    setCursor(clamped);

    if (!extend || !selected) setAnchor(clamped);
    reveal(clamped);
    viewport.current?.focus();
  };

  const copy = async (text: boolean) => {
    if (!count || count > COPY_LIMIT || copying) return;
    const controller = new AbortController();
    copyController.current = controller;
    setCopying(true);
    setMessage("");

    try {
      const value = await selectionText(
        file,
        Math.min(anchor, cursor),
        Math.max(anchor, cursor) + 1,
        text,
        controller.signal
      );

      await navigator.clipboard.writeText(value);

      if (!controller.signal.aborted) setMessage(text ? "Copied as UTF-8 text" : "Copied as hex");
    } catch {
      if (!controller.signal.aborted) setMessage("Couldn't copy selection. Try again.");
    } finally {
      if (!controller.signal.aborted) setCopying(false);
    }
  };

  const keyDown = (event: KeyboardEvent) => {
    if (matches(parseChord(FIELD_CHORDS.goToOffset), event)) {
      event.preventDefault();
      event.stopPropagation();
      offsetField.current?.focus();
      offsetField.current?.select();

      return;
    }

    if (event.target !== viewport.current || event.altKey || event.metaKey || event.ctrlKey) return;

    if (event.key === "Escape") {
      event.preventDefault();
      setSelected(false);
      setMessage("");

      return;
    }

    const destination = navigation(event.key, cursor, file.size, geometry.visible);

    if (destination === null) return;
    event.preventDefault();
    event.stopPropagation();
    select(destination, event.shiftKey);
  };

  useEffect(() => {
    const element = viewport.current?.parentElement;
    element?.addEventListener("keydown", keyDown);

    return () => element?.removeEventListener("keydown", keyDown);
  });

  return (
    <div
      role="group"
      aria-label="Hex viewer"
      className="bg-panel text-text-default flex h-full min-h-0 flex-col font-sans"
    >
      <header className="border-hairline text-caption gap-gap px-row-x py-gap flex flex-wrap items-center border-b">
        <span
          className="text-text-subtle min-w-0 truncate"
          title={`${file.mimeType} · ${file.size.toLocaleString()} bytes`}
        >
          {file.mimeType} · {fileSizeLabel(file.size)}
        </span>
        <form
          className="border-hairline gap-gap pl-row-x ml-auto flex items-center border-l"
          onSubmit={(event) => {
            event.preventDefault();
            const next = parseOffset(offset, file.size);

            if (next === null) {
              setMessage("Enter a byte offset within the file (decimal or 0x hex).");

              return;
            }

            setMessage("");
            select(next, false);
          }}
        >
          <label htmlFor={`${id}-offset`}>Go to offset</label>
          <input
            ref={offsetField}
            id={`${id}-offset`}
            value={offset}
            onChange={(event) => setOffset(event.target.value)}
            placeholder="0x…"
            title={`Go to offset (${goShortcut})`}
            className="border-hairline bg-surface-sunken focus-visible:outline-starlight px-row-x py-gap w-[14ch] rounded border font-mono outline-offset-2"
          />
          <Button size="sm" type="submit" disabled={!file.size}>
            Go
          </Button>
        </form>
        {selected ? (
          <>
            <Button
              size="sm"
              disabled={!count || count > COPY_LIMIT || copying}
              onClick={() => void copy(false)}
            >
              Copy hex
            </Button>
            <Button
              size="sm"
              disabled={!count || count > COPY_LIMIT || copying}
              onClick={() => void copy(true)}
            >
              Copy text
            </Button>
          </>
        ) : null}
      </header>
      <p id={`${id}-help`} className="sr-only">
        Arrow keys move; Shift extends selection; Page Up/Down; Home/End; Escape clears selection;{" "}
        {goShortcut} goes to offset.
      </p>
      {reader?.error ? (
        <div role="alert" className="text-caption px-row-x py-gap">
          Couldn't read these bytes.{" "}
          <Button size="sm" onClick={() => reader?.retry()}>
            Retry
          </Button>
        </div>
      ) : null}
      <div ref={probe} aria-hidden="true" className="h-tree-row invisible absolute" />
      <div
        ref={viewport}
        role="grid"
        aria-label={`Hex bytes of ${file.path}`}
        aria-readonly="true"
        aria-multiselectable="true"
        aria-rowcount={geometry.rows}
        aria-colcount={17}
        aria-describedby={`${id}-help`}
        aria-activedescendant={
          selected &&
          file.size &&
          Math.floor(cursor / ROW_BYTES) >= start &&
          Math.floor(cursor / ROW_BYTES) < end
            ? `${id}-${cursor}`
            : undefined
        }
        tabIndex={0}
        onScroll={onScroll}
        onCopy={(event) => {
          event.preventDefault();
          void copy(false);
        }}
        className="text-code focus-visible:outline-starlight px-row-x min-h-0 flex-1 overflow-auto font-mono outline-offset-[-2px] focus-visible:outline"
      >
        {file.size === 0 ? (
          <p role="status">Empty file</p>
        ) : (
          <div
            className="relative min-w-max"
            style={{
              height: geometry.extent,
              width: `${Math.max(8, (file.size - 1).toString(16).length) + 72}ch`,
            }}
          >
            {Array.from({ length: end - start }, (_, index) => {
              const row = start + index;

              return (
                <HexRow
                  key={row}
                  row={row}
                  size={file.size}
                  reader={reader}
                  anchor={selected ? anchor : -1}
                  cursor={selected ? cursor : -1}
                  select={select}
                  id={id}
                  top={scrollTop + (row - first) * rowHeight}
                  height={rowHeight}
                />
              );
            })}
          </div>
        )}
      </div>
      <footer
        role="status"
        className="border-hairline text-caption text-text-subtle px-row-x py-gap border-t"
      >
        {message ||
          (copying
            ? "Copying…"
            : count === 0
              ? "No bytes selected"
              : `${count.toLocaleString()} ${count === 1 ? "byte" : "bytes"} selected · 0x${offsetLabel(cursor, file.size)}`)}
        {count > COPY_LIMIT ? " · Copy up to 1 MiB at a time" : ""}
      </footer>
    </div>
  );
}

function navigation(key: string, cursor: number, size: number, visible: number): number | null {
  const destinations = new Map(
    Object.entries({
      ArrowLeft: cursor - 1,
      ArrowRight: cursor + 1,
      ArrowUp: cursor - ROW_BYTES,
      ArrowDown: cursor + ROW_BYTES,
      PageUp: cursor - visible * ROW_BYTES,
      PageDown: cursor + visible * ROW_BYTES,
      Home: 0,
      End: Math.max(0, size - 1),
    })
  );

  return destinations.get(key) ?? null;
}
