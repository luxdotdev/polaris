"use client";

/**
 * Data's sidebar (apps/desktop features/data/ui/Sidebar.tsx): the sources tree, or the query log
 * with who ran each query, in which turn, against which data source.
 */
import {
  ChevronDownIcon,
  ChevronRightIcon,
  cn,
  GitStatusLetter,
  type Harness,
  hueVar,
  LockIcon,
  PixelHandIcon,
  PlusIcon,
} from "@polaris/ui";

type Table = { readonly name: string; readonly rows: string; readonly changed?: boolean };

type Source = {
  readonly name: string;
  readonly where: string;
  readonly dot?: string;
  readonly tables?: readonly Table[];
  readonly locked?: boolean;
};

const SOURCES: readonly Source[] = [
  {
    name: "app",
    where: "postgres · local",
    tables: [
      { name: "customers", rows: "1,204" },
      { name: "invoices", rows: "500", changed: true },
      { name: "line_items", rows: "2,310" },
      { name: "payments", rows: "860" },
    ],
  },
  { name: "ledger", where: "mysql · remote", dot: "var(--color-git-modified)" },
  {
    name: "analytics",
    where: "mysql · remote",
    dot: "var(--color-severity-critical)",
    locked: true,
  },
];

function SourceRows({ source }: { readonly source: Source }) {
  const open = source.tables !== undefined;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <li className="flex flex-col">
      <span className="text-label flex h-7 items-center gap-2 px-1">
        <Chevron size={12} className="text-text-subtle shrink-0" />
        <span className="text-text-strong">{source.name}</span>
        {source.dot === undefined ? null : (
          <span className="size-1.5 shrink-0 rounded-full" style={{ background: source.dot }} />
        )}
        <span className="text-caption text-text-subtle min-w-0 truncate">· {source.where}</span>
        {source.locked ? (
          <LockIcon size={12} className="text-text-subtle ml-auto shrink-0" />
        ) : null}
      </span>
      {source.locked ? (
        <span className="text-caption text-text-subtle pb-1 pl-6">
          Agents can&apos;t reach it until you approve it.
        </span>
      ) : null}
      {source.tables?.map((table) => (
        <span
          key={table.name}
          className={cn(
            "text-label flex h-7 items-center gap-2 rounded-[8px] pr-1.5 pl-6",
            table.name === "invoices" ? "bg-fill-selected text-text-strong" : "text-text-default"
          )}
        >
          <span className="min-w-0 flex-1 truncate">{table.name}</span>
          {table.changed ? (
            <GitStatusLetter status="modified" />
          ) : (
            <span className="text-caption text-text-subtle tabular">{table.rows}</span>
          )}
        </span>
      ))}
    </li>
  );
}

export function SourcesTree() {
  return (
    <ul className="flex flex-col">
      {SOURCES.map((source) => (
        <SourceRows key={source.name} source={source} />
      ))}
      <li className="text-label text-text-subtle mt-1 flex h-7 items-center gap-2 px-1">
        <PlusIcon size={12} />
        Add data source
      </li>
    </ul>
  );
}

type Author =
  | {
      readonly kind: "agent";
      readonly title: string;
      readonly harness: Harness;
      readonly turn: number;
    }
  | {
      readonly kind: "outside";
      readonly title: string;
      readonly harness: Harness;
      readonly turn: number;
    }
  | { readonly kind: "user" };

type Entry = {
  readonly sql: string;
  readonly source: string;
  readonly author: Author;
  readonly age: string;
  readonly result?: string;
  readonly state?: "needs-you" | "failed";
};

const FIX = { title: "Fix overdue totals", harness: "claude" } as const;

const BACKFILL = { title: "Backfill currency", harness: "codex" } as const;

/** Newest first, with the write that waits on you leading, as the app sorts them. */
const LOG: readonly Entry[] = [
  {
    sql: "update invoices set currency = 'USD' where currency is null",
    source: "app",
    author: { kind: "agent", ...BACKFILL, turn: 5 },
    age: "now",
    state: "needs-you",
  },
  {
    sql: "select count(*) from invoices where status = 'overdue'",
    source: "ledger",
    author: { kind: "agent", ...FIX, turn: 12 },
    age: "2m",
    result: "1 row",
  },
  {
    sql: "select total from invoices",
    source: "app",
    author: { kind: "agent", ...FIX, turn: 12 },
    age: "5m",
    state: "failed",
  },
  {
    sql: "select * from invoices where currency is null",
    source: "app",
    author: { kind: "user" },
    age: "6m",
    result: "38 rows",
  },
  {
    sql: "select count(*) from invoices where currency is null",
    source: "app",
    author: { kind: "outside", ...BACKFILL, turn: 4 },
    age: "14m",
  },
];

function Marker({ entry }: { readonly entry: Entry }) {
  const { author } = entry;

  if (entry.state === "needs-you")
    return <PixelHandIcon size={10} className="text-needs-you" aria-label="Needs you" />;

  if (author.kind === "user")
    return (
      <span
        role="img"
        className="border-text-subtle size-1.5 rounded-full border"
        aria-label="You"
      />
    );

  return (
    <span
      className={cn("size-1.5 rounded-full", author.kind === "outside" && "opacity-50")}
      style={{ background: hueVar(author.harness) }}
    />
  );
}

/** "Fix overdue totals · turn 12 · app", plus "· outside Polaris" for a psql call. */
function byline({ author, source }: Entry) {
  if (author.kind === "user") return `You · ${source}`;
  const outside = author.kind === "outside" ? " · outside Polaris" : "";

  return `${author.title} · turn ${author.turn} · ${source}${outside}`;
}

function Outcome({ entry }: { readonly entry: Entry }) {
  if (entry.state === "needs-you") return <span className="text-needs-you-text">needs you</span>;

  if (entry.state === "failed") return <span className="text-failed-text">failed</span>;

  return <span className="tabular">{entry.result}</span>;
}

export function QueryLog() {
  return (
    <ul className="flex flex-col">
      {LOG.map((entry) => (
        <li key={entry.sql + entry.age} className="flex flex-col gap-0.5 px-1 py-1.5">
          <span className="flex items-start gap-2">
            <span className="flex h-5 w-2.5 shrink-0 items-center justify-center">
              <Marker entry={entry} />
            </span>
            <span
              className={cn(
                "text-code-inline min-w-0 flex-1 font-mono leading-5 [overflow-wrap:anywhere]",
                entry.author.kind === "outside" ? "text-text-subtle" : "text-text-default"
              )}
              title={entry.sql}
            >
              {entry.sql}
            </span>
            <span className="text-micro text-text-subtle tabular shrink-0 leading-5">
              {entry.age}
            </span>
          </span>
          <span className="text-caption text-text-subtle flex items-baseline gap-1.5 pl-[18px]">
            <span className="min-w-0 flex-1">{byline(entry)}</span>
            {entry.author.kind === "outside" ? null : <Outcome entry={entry} />}
          </span>
        </li>
      ))}
    </ul>
  );
}
