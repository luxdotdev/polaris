/** The tab's header under the window's title and top bars, its Stats popover open (ENG-507). */
import "../../../styles.css";
import { TaskId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import type { PolarisApi } from "../../../../shared/api.ts";
import { asPlain } from "../../../store/plain.ts";
import { standInBridge } from "../../bridge.ts";
import { c1Record } from "../preview/graph.ts";
import { statsFixture } from "../preview/stats.ts";
import { Header } from "./header.tsx";

const query = new URLSearchParams(location.search);

const theme = query.get("theme") ?? "dark";

const tasks = query.get("tasks");

/** Replaces the costliest Tasks' ids, first to last by cost ("FILTER,EDITUI"). */
const ids = query.get("ids")?.split(",") ?? [];

const fixture = statsFixture(37, tasks === null ? undefined : Number(tasks));

const byCost = fixture.usage.perTask.toSorted(
  (a, b) => (b.usage.estimates[0]?.estimatedUsd ?? 0) - (a.usage.estimates[0]?.estimatedUsd ?? 0)
);

const renamed = new Map(ids.map((id, i): [string, string] => [byCost[i]?.taskId ?? id, id]));

const idOf = (id: string) => TaskId.make(renamed.get(id) ?? id);

const stats = {
  ...fixture,
  usage: {
    ...fixture.usage,
    perTask: fixture.usage.perTask.map((t) => ({ ...t, taskId: idOf(t.taskId) })),
  },
};

document.documentElement.dataset["theme"] = theme;

standInBridge({
  request: (method) =>
    // SAFETY: only constellation.stats is answered, with its own output type.
    Promise.resolve(
      (method === "constellation.stats"
        ? { ok: true, value: stats }
        : { ok: false, error: { code: "Unsupported", message: "fixture" } }) as never
    ),
  subscribe: () => () => undefined,
  onAppEvent: () => () => undefined,
} satisfies PolarisApi);

const c1 = c1Record();

const record = {
  ...c1,
  constellation: {
    ...asPlain(c1.constellation),
    tasks: c1.constellation.tasks.map((t) => ({ ...asPlain(t), id: idOf(t.id) })),
  },
};

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <div className="bg-bg h-screen pt-[92px]">
      <Header
        record={record}
        segments={[]}
        top={null}
        onJump={() => undefined}
        hostKey="fixture"
        statsOpen
        progress
        onStatsOpen={() => undefined}
        ledBy="led by this session"
        onUnarchiveLead={null}
        picker={{ led: [], harness: null, onPick: () => undefined }}
      />
    </div>
  </TooltipProvider>
);
