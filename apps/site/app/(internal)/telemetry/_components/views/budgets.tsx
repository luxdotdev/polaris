import {
  BUDGET_KEYS,
  DESKTOP_BUDGETS,
  type BudgetRow,
  type BudgetsView as BudgetsData,
  type DesktopBudget,
} from "../../_lib/views";
import { fmtInt, fmtUnit } from "../format";
import { performanceClassName } from "../labels";
import { Panel, Stat, Stats, Table, type Column } from "../ui";

const BUDGETS = BUDGET_KEYS;

const overBudget = (budget: DesktopBudget, value: number | null): boolean =>
  value !== null && value > DESKTOP_BUDGETS[budget].limit;

const budgetCell = (budget: DesktopBudget) => (row: BudgetRow) => {
  const value = row.p95[budget];
  const text = fmtUnit(value, DESKTOP_BUDGETS[budget].unit);

  return overBudget(budget, value) ? <span className="text-failed-text">{text}</span> : text;
};

const columnsFor = (
  first: string,
  label: (bucket: string) => string
): ReadonlyArray<Column<BudgetRow>> => [
  { label: first, cell: (row) => label(row.bucket) },
  { label: "Reports", numeric: true, cell: (row) => fmtInt(row.reports) },
  { label: "Hosts", numeric: true, cell: (row) => fmtInt(row.activeHosts) },
  ...BUDGETS.map((budget) => ({
    label: `${DESKTOP_BUDGETS[budget].label} p95`,
    numeric: true,
    cell: budgetCell(budget),
  })),
  {
    label: "Dropped frames / hour",
    numeric: true,
    cell: (row) => row.droppedFramesPerReport.toFixed(1),
  },
];

export function BudgetsView({ data }: { readonly data: BudgetsData }) {
  return (
    <>
      <Panel
        title="Desktop App budgets"
        caption="p95 over Client Reports against the budgets: a Workspace switch under 100 ms, frames at 120 Hz or better (8.3 ms), under 1 GB of memory."
      >
        <Stats>
          {BUDGETS.map((budget) => (
            <Stat
              key={budget}
              label={`${DESKTOP_BUDGETS[budget].label} p95`}
              value={fmtUnit(data.total.p95[budget], DESKTOP_BUDGETS[budget].unit)}
              sub={`budget ${fmtUnit(DESKTOP_BUDGETS[budget].limit, DESKTOP_BUDGETS[budget].unit)}, p50 ${fmtUnit(data.total.p50[budget], DESKTOP_BUDGETS[budget].unit)}`}
              over={overBudget(budget, data.total.p95[budget])}
            />
          ))}
          <Stat
            label="Dropped frames"
            value={data.total.droppedFramesPerReport.toFixed(1)}
            sub={`per active hour, ${fmtInt(data.total.reports)} Reports`}
          />
        </Stats>
      </Panel>
      <Panel title="By Performance Class">
        <Table
          columns={columnsFor("Performance Class", (bucket) => performanceClassName(bucket))}
          rows={data.byClass}
          rowKey={(row) => row.bucket}
        />
      </Panel>
      <Panel title="By day" caption="UTC days, newest last.">
        <Table
          columns={columnsFor("Day", (bucket) => bucket)}
          rows={data.byDay}
          rowKey={(row) => row.bucket}
        />
      </Panel>
    </>
  );
}
