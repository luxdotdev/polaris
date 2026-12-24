/** A statement read-only in `code-inline`, syntax-coloured, a long one folded to its start. */
import type { DataEngine } from "@polaris/protocol";
import { Button, cn } from "@polaris/ui";
import { useMemo, useState } from "react";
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

export const SqlStatement = ({
  sql,
  engine,
  hidden = NONE,
  className,
}: {
  readonly sql: string;
  /** The engine that reads the SQL; null while it isn't known. */
  readonly engine: DataEngine | null;
  /** Where `sql` stands in for a value it doesn't show. */
  readonly hidden?: ReadonlyArray<HiddenRange>;
  readonly className?: string;
}) => {
  const long = isLongSql(sql);
  const [open, setOpen] = useState(false);
  const folded = long && !open;

  const shown = useMemo(() => {
    const tokens = sqlTokens(sql, engine);

    return markHidden(folded ? cutTokens(tokens, foldedSql(sql).length) : tokens, hidden);
  }, [sql, engine, hidden, folded]);

  return (
    <div className={cn("bg-well flex flex-col rounded-[10px]", className)}>
      <pre
        className="text-code-inline text-text-default max-h-[320px] overflow-auto px-3 py-2.5 font-mono break-all whitespace-pre-wrap"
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
