/** The composer's Working strip at the pane's width, for `workingStrip.fit.smoke.testing.ts`. */
import "../../../styles.css";
import { Composer } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import type { Notice } from "../model/notices.ts";
import type { TodoList } from "../model/todoList.ts";
import { runningPhrase } from "../model/running.ts";
import { RotatingVerb } from "../verbs/RotatingVerb.tsx";
import { NoticeStrip } from "./NoticeStrip.tsx";

const query = new URLSearchParams(location.search);

const root = document.documentElement;

root.dataset["theme"] = query.get("theme") ?? "dark";

root.dataset["themeDark"] = "moonlit";

root.dataset["density"] = "balanced";

root.dataset["platform"] = "darwin";

const noop = () => undefined;

/** A second notice, so the strip carries its "+1". */
const LOW: Notice = { kind: "context", share: 0.91 };

const TODO: TodoList = {
  label: "Move every caller of the old validator onto the shared one and delete it",
  count: "2 of 5",
  current: 1,
  done: 1,
  steps: [],
};

const strip = (
  verb: string,
  command: string,
  todo: TodoList | null,
  more: ReadonlyArray<Notice>
) => (
  <NoticeStrip
    harness="claude"
    notices={[{ kind: "working", todo }, ...more]}
    working={{
      elapsed: "10m 37s",
      onStop: noop,
      label: <RotatingVerb verbs={[verb]} spoken="Claude Code is working" />,
      detail: runningPhrase([{ id: "c", command }]),
    }}
    onUnqueue={noop}
    onCompact={null}
    onDismissContext={noop}
    onSwitchModel={noop}
  />
);

const LONG = "O=/tmp/build-1000/-home-dev-atlas/9c1f/tasks bun run check";

createRoot(document.getElementById("root")!).render(
  <div className="bg-surface-base p-4">
    <div
      data-testid="pane"
      className="flex flex-col gap-4"
      style={{ width: Number(query.get("width")) }}
    >
      {[
        strip("Chasing the June 30 deadline…", LONG, null, [LOW]),
        strip("Flat out…", "bun test", null, []),
        strip("Flat out…", LONG, TODO, [LOW]),
      ].map((s, i) => (
        <Composer
          key={i}
          harness="claude"
          model="Opus 5"
          working={{ elapsed: "" }}
          strip={s}
          placeholder="Steer this turn"
        />
      ))}
    </div>
  </div>
);
