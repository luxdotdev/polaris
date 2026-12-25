/** SQL as coloured runs in the surrounding text style: keywords, strings, numbers, comments. */
import type { DataEngine } from "@polaris/protocol";
import { useMemo } from "react";
import { showBidi } from "../grid/value.ts";
import { type SqlTokenKind, sqlTokens } from "./sqlTokens.ts";

export const SQL_COLOUR: Record<SqlTokenKind, string> = {
  keyword: "text-syntax-keyword",
  string: "text-syntax-string",
  number: "text-syntax-type",
  comment: "text-syntax-comment",
  punctuation: "text-syntax-punctuation",
  plain: "",
};

export const SqlText = ({
  text,
  engine,
}: {
  readonly text: string;
  /** The engine that reads the SQL; null while it isn't known. */
  readonly engine: DataEngine | null;
}) => {
  const tokens = useMemo(() => sqlTokens(text, engine), [text, engine]);

  return tokens.map((t, i) => (
    <span key={i} className={SQL_COLOUR[t.kind]}>
      {showBidi(t.text)}
    </span>
  ));
};
