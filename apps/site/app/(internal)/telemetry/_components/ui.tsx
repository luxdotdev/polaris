/**
 * The dashboards' building blocks in the app's view style (DESIGN.md tokens via @polaris/ui's
 * stylesheet): panels on a ground, link segments for filters, tables and plain bars.
 */
import type { ReactNode } from "react";

export function Panel({
  title,
  caption,
  action,
  children,
}: {
  readonly title: string;
  readonly caption?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="bg-panel shadow-panel flex min-w-0 flex-col gap-3 rounded-[18px] p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-heading-sm text-text-strong">{title}</h2>
          {caption === undefined ? null : (
            <p className="text-caption text-text-subtle">{caption}</p>
          )}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

export interface SegmentOption {
  readonly label: string;
  readonly href: string;
  readonly active: boolean;
}

/** A sunken range-style control (Settings → Usage's 7 / 30 / 90 days) whose segments are links. */
export function Segments({
  label,
  options,
}: {
  readonly label: string;
  readonly options: ReadonlyArray<SegmentOption>;
}) {
  return (
    <nav aria-label={label} className="flex items-center gap-2">
      <span className="text-caption text-text-subtle">{label}</span>
      <span className="rounded-control bg-surface-sunken flex p-0.5">
        {options.map((option) => (
          <a
            key={option.label}
            href={option.href}
            aria-current={option.active ? "true" : undefined}
            className={
              option.active
                ? "bg-raised-control text-caption text-text-strong shadow-panel rounded-[5px] px-2.5 py-[3px] font-medium"
                : "text-caption text-text-subtle hover:text-text-default rounded-[5px] px-2.5 py-[3px]"
            }
          >
            {option.label}
          </a>
        ))}
      </span>
    </nav>
  );
}

export function Stat({
  label,
  value,
  sub,
  over = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly sub?: string;
  /** Over its budget: the value takes the failed text colour (a Severity signal). */
  readonly over?: boolean;
}) {
  return (
    <div className="rounded-card bg-well flex min-w-[150px] flex-1 flex-col gap-1 px-3.5 py-3">
      <span className="text-caption text-text-subtle">{label}</span>
      <span
        className={`text-title tabular-nums ${over ? "text-failed-text" : "text-text-strong"}`}
        data-over={over ? "true" : undefined}
      >
        {value}
      </span>
      {sub === undefined ? null : <span className="text-caption text-text-subtle">{sub}</span>}
    </div>
  );
}

export function Stats({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-wrap gap-2">{children}</div>;
}

export interface Column<Row> {
  readonly label: string;
  readonly cell: (row: Row) => ReactNode;
  readonly numeric?: boolean;
}

export function Table<Row>({
  columns,
  rows,
  rowKey,
  empty = "No Reports match these filters.",
}: {
  readonly columns: ReadonlyArray<Column<Row>>;
  readonly rows: ReadonlyArray<Row>;
  readonly rowKey: (row: Row) => string;
  readonly empty?: string;
}) {
  if (rows.length === 0)
    return <p className="text-body text-text-subtle py-6 text-center">{empty}</p>;

  return (
    <div className="overflow-x-auto">
      <table className="text-body w-full border-collapse">
        <thead>
          <tr className="border-hairline border-b">
            {columns.map((column) => (
              <th
                key={column.label}
                scope="col"
                className={`text-caption text-text-subtle px-2 py-1.5 font-medium whitespace-nowrap ${column.numeric === true ? "text-right" : "text-left"}`}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-hairline border-b last:border-0">
              {columns.map((column) => (
                <td
                  key={column.label}
                  className={`px-2 py-1.5 whitespace-nowrap ${column.numeric === true ? "text-text-default text-right tabular-nums" : "text-text-strong"}`}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A horizontal bar for a share (0–1), in a series colour or the default text colour. */
export function Bar({
  share,
  color,
}: {
  readonly share: number;
  readonly color?: string | undefined;
}) {
  const width = `${Math.max(0, Math.min(1, share)) * 100}%`;

  return (
    <span className="bg-surface-sunken block h-1.5 w-full min-w-[80px] overflow-clip rounded-full">
      <span
        className="block h-full rounded-full"
        style={{ width, backgroundColor: color ?? "var(--color-text-subtle)" }}
      />
    </span>
  );
}

export function Code({ children }: { readonly children: string }) {
  return (
    <pre className="rounded-card bg-well text-caption text-text-default max-h-[320px] overflow-auto p-3 font-mono">
      {children}
    </pre>
  );
}
