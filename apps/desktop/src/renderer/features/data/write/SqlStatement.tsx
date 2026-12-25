/** A statement read-only in `code-inline`, syntax-coloured; a long one folds to its start unless it is `whole`. */
import type { DataEngine } from "@polaris/protocol";
import { Button, cn } from "@polaris/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { showBidi } from "../grid/value.ts";
import { foldedSql, type HiddenRange, isLongSql } from "./model.ts";
import { cutTokens, markHidden, sqlTokens } from "./sqlTokens.ts";
import { SQL_COLOUR } from "./SqlText.tsx";

/** A value the card doesn't show; set apart, as SQL can hold the same word. */
export const HiddenValue = () => (
  <span
    className="bg-fill-selected text-text-subtle rounded-[4px] px-1 font-sans italic"
    title="May be a credential: Polaris doesn't show its value"
    data-testid="hidden-value"
  >
    hidden
  </span>
);

const NONE: ReadonlyArray<HiddenRange> = [];

/** Whether the element's content is taller than the element, as it is laid out now. */
const useOverflows = (content: string) => {
  const ref = useRef<HTMLPreElement>(null);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;

    if (element === null) return;
    const read = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(read);

    read();
    observer.observe(element);

    return () => observer.disconnect();
  }, [content]);

  return { ref, overflows };
};

const lineCount = (sql: string) => sql.split("\n").length;

/** Under a statement taller than its box: a blank stretch can hide that more follows (V-563). */
const ScrollNote = ({ lines }: { readonly lines: number }) => (
  <p className="text-caption text-text-subtle px-3 pb-2" data-testid="data-write-more">
    {lines === 1 ? "Scroll to read all of it" : `Scroll to read all ${lines} lines`}
  </p>
);

export const SqlStatement = ({
  sql,
  engine,
  hidden = NONE,
  whole = false,
  className,
}: {
  readonly sql: string;
  /** The engine that reads the SQL; null while it isn't known. */
  readonly engine: DataEngine | null;
  /** Where `sql` stands in for a value it doesn't show. */
  readonly hidden?: ReadonlyArray<HiddenRange>;
  /** Never folds: the statement waits on the user, who answers for all of it (V-563). */
  readonly whole?: boolean;
  readonly className?: string;
}) => {
  const long = !whole && isLongSql(sql);
  const [open, setOpen] = useState(false);
  const folded = long && !open;
  const { ref, overflows } = useOverflows(sql);

  const shown = useMemo(() => {
    const tokens = sqlTokens(sql, engine);

    return markHidden(folded ? cutTokens(tokens, foldedSql(sql).length) : tokens, hidden);
  }, [sql, engine, hidden, folded]);

  return (
    <div className={cn("bg-well flex flex-col rounded-[10px]", className)}>
      <pre
        ref={ref}
        // The keyboard scrolls what it can focus.
        {...(overflows ? { tabIndex: 0, role: "region", "aria-label": "Statement" } : {})}
        className="text-code-inline text-text-default focus-visible:outline-starlight max-h-[320px] overflow-auto rounded-[10px] px-3 py-2.5 font-mono break-all whitespace-pre-wrap outline-none focus-visible:outline-2"
        data-testid="data-write-sql"
      >
        {shown.map((token, i) =>
          token.hidden ? (
            <HiddenValue key={i} />
          ) : (
            <span key={i} className={SQL_COLOUR[token.kind]}>
              {showBidi(token.text)}
            </span>
          )
        )}
        {folded ? <span className="text-text-faint">{"\n…"}</span> : null}
      </pre>
      {whole && overflows ? <ScrollNote lines={lineCount(sql)} /> : null}
      {long ? (
        <Button
          variant="ghost"
          size="xs"
          className="mx-1.5 mb-1.5 self-start"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {open ? "Show less" : "Show the whole statement"}
        </Button>
      ) : null}
    </div>
  );
};
