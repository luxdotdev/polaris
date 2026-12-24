/** The tab's header at a given panel width, its strip full at 40 Tasks or past it as a bar. */
import "../../../styles.css";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import type { Segment, StripTone } from "../model/index.ts";
import { c1Record } from "../preview/graph.ts";
import { Header } from "./header.tsx";

const query = new URLSearchParams(location.search);

document.documentElement.dataset["theme"] = query.get("theme") ?? "dark";

const TONES: ReadonlyArray<StripTone> = ["accepted", "review", "working", "waiting", "blocked"];

const segments: ReadonlyArray<Segment> = Array.from(
  { length: Number(query.get("tasks") ?? "40") },
  (_, n) => ({
    key: `T${n}`,
    title: `Task ${n}`,
    word: "done",
    tone: TONES[n % TONES.length]!,
    harness: null,
  })
);

const record = c1Record();

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <div className="bg-bg" style={{ width: Number(query.get("width") ?? "600") }}>
      <Header
        record={record}
        segments={segments}
        top={null}
        onJump={() => undefined}
        hostKey="fixture"
        statsOpen={false}
        progress
        onStatsOpen={() => undefined}
        ledBy="led by the lead of a long Constellation"
        onUnarchiveLead={null}
        picker={{
          led:
            query.get("picker") === "0"
              ? []
              : [
                  {
                    id: record.constellation.id,
                    name: record.constellation.name,
                    state: "running",
                  },
                  { id: "other", name: "Billing migration and its rollback plan", state: "paused" },
                ],
          harness: "claude-code",
          onPick: () => undefined,
        }}
      />
    </div>
  </TooltipProvider>
);
