/**
 * Output's Traces tab beside Changes and Data: visible while the Turn shown has traces, labelled
 * "Traces 14 · 1 error".
 */
import type { SessionId } from "@polaris/protocol";
import { OutputTab } from "../../session/ui/SubagentOutput.tsx";
import type { TracesOutputProps } from "./TracesOutput.tsx";
import { useTurnTraces } from "./useTurnTraces.ts";

/** The Turn group Output shows: its number and its Turns. */
export interface ShownTurn {
  readonly number: number;
  readonly views: ReadonlyArray<{ readonly turn: { readonly id: string } }>;
}

export interface TracesTab {
  readonly visible: boolean;
  /** The tab's body props once the Turn has traces; null before. */
  readonly props: TracesOutputProps | null;
  readonly total: number;
  readonly errors: number;
}

export const useTracesTab = (
  hostKey: string,
  sessionId: SessionId,
  turn: ShownTurn | null
): TracesTab => {
  const traces = useTurnTraces(hostKey, sessionId, turn?.views.map((v) => v.turn.id) ?? []);
  const visible = traces !== null && traces.total > 0;

  return {
    visible,
    total: traces?.total ?? 0,
    errors: traces?.errors ?? 0,
    props:
      traces !== null && visible && turn !== null
        ? { hostKey, sessionId, traces, turnNumber: turn.number }
        : null,
  };
};

/** "Traces 14 · 1 error", the errors in `critical-text`. */
export const TracesOutputTab = ({
  tab,
  on,
  onPick,
}: {
  readonly tab: TracesTab;
  readonly on: boolean;
  readonly onPick: () => void;
}) =>
  tab.visible ? (
    <OutputTab id="traces" on={on} onClick={onPick}>
      <TabLabel tab={tab} />
    </OutputTab>
  ) : null;

const TabLabel = ({ tab }: { readonly tab: TracesTab }) => (
  <>
    Traces
    <span className="text-text-faint tabular font-mono text-[11px]">{tab.total}</span>
    {tab.errors === 0 ? null : (
      <span className="text-severity-critical-text tabular font-mono text-[11px]">
        · {tab.errors === 1 ? "1 error" : `${tab.errors} errors`}
      </span>
    )}
  </>
);
