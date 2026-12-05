/**
 * The Editor's syntax roles (desktop `editor/cm/theme.ts`, `SYNTAX`) for a figure's few lines
 * of TypeScript: keywords, strings and numbers, types, functions, punctuation, plain text.
 */
import { cn } from "@polaris/ui";

const KEYWORDS = new Set([
  "async",
  "await",
  "catch",
  "const",
  "export",
  "for",
  "from",
  "function",
  "if",
  "import",
  "let",
  "return",
  "try",
]);

const TOKEN = /("[^"]*"|\d+|[A-Za-z_$][\w$]*|\s+|.)/g;

/** The role's token class; a word before "(" is a function, as tree-sitter marks calls. */
function tone(token: string, next: string): string {
  if (token.startsWith('"') || /^\d/.test(token)) return "text-syntax-string";

  if (KEYWORDS.has(token)) return "text-syntax-keyword";

  if (/^[A-Z][a-z]/.test(token)) return "text-syntax-type";

  if (/^[A-Za-z_$]/.test(token)) return next === "(" ? "text-syntax-function" : "text-text-default";

  // syntax-punctuation is 4.2:1 on the light well; text-subtle is the same hue in dark and passes AA.
  return "text-text-subtle";
}

/** `text`, highlighted; `after` is the code that follows it on the line, for the call rule. */
export function Syntax({
  text,
  after = "",
  className,
}: {
  readonly text: string;
  readonly after?: string;
  readonly className?: string;
}) {
  const tokens = text.match(TOKEN) ?? [];

  return (
    <span className={className}>
      {tokens.map((token, i) => (
        <span
          key={i}
          className={cn(
            /^\s+$/.test(token) ? undefined : tone(token, tokens[i + 1] ?? after[0] ?? "")
          )}
        >
          {token}
        </span>
      ))}
    </span>
  );
}
