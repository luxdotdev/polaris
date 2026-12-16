/**
 * The Lead's Tasks sheet (Paper MR-2b, MR-2c; ENG-1660), from the thread's subtitle: it opens at
 * medium on the name, the summary, the star chart (compacted so the first Task row shows) and the
 * first Tasks, and drags to large for the full list grouped as the rail groups it, under a pinned
 * Needs you group (Q36, `sheetRows.ts`). A handed-up claim keeps its Accept and Send back;
 * tapping a Task opens its Task sheet; a star opens the same.
 */
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { claimChoices, taskKey, useKept } from "../../duo/kept.ts";
import { detentHeights } from "../../sheet/detents.ts";
import { FormSheet, SheetHeader } from "../../sheet/index.tsx";
import { StarChart, StarLegend } from "../../starChart/index.ts";
import { themedStyles } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import type { ConstellationView } from "../model.ts";
import { GroupHeader, NeedsYouHeader, TaskRowView } from "../rows.tsx";
import type { Verdicts } from "../useVerdicts.ts";
import { mediumChartBudget, sheetChart } from "./fit.ts";
import { sheetRows } from "./sheetRows.ts";
import { TASKS_SHEET_DETENTS } from "./subtitle.ts";
import type { StarChartData } from "./stars.ts";

export interface TasksSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly view: ConstellationView;
  readonly chart: StarChartData;
  /** "5 of 12 accepted · 2 working · $4.82 · 1h 12m" (`subtitle.ts`). */
  readonly summary: string;
  readonly stale: string | null;
  readonly selectedTaskId: string | null;
  readonly verdicts: Verdicts;
  readonly hostId: string;
  readonly constellationId: string;
  readonly onToggleGroup: (group: string, open: boolean) => void;
  readonly onPressTask: (taskId: string) => void;
  readonly onOpenStats: () => void;
}

const Rail = ({
  view,
  verdicts,
  keyOf,
  onToggleGroup,
  onPressTask,
  onFirstTask,
}: Pick<TasksSheetProps, "view" | "verdicts" | "onToggleGroup" | "onPressTask"> & {
  readonly keyOf: (taskId: string) => string;
  /** The first Task row's bottom in the sheet's body, for the chart to leave room for it. */
  readonly onFirstTask: (bottom: number) => void;
}) => {
  const [choices, setChoice] = useKept(claimChoices);
  const rows = sheetRows(view, (row) => verdicts.find(row)?.state === "failed");
  const first = rows.findIndex((row) => row.kind === "task");

  return rows.map((row, i) => {
    if (row.kind === "needs-you") return <NeedsYouHeader key="needs-you" count={row.count} />;

    if (row.kind === "group")
      return (
        <GroupHeader
          key={`group:${row.name}`}
          group={row}
          onToggle={() => onToggleGroup(row.name, !row.open)}
        />
      );

    const previous = rows[i - 1];

    const task = (
      <TaskRowView
        key={row.id}
        row={row}
        first={previous === undefined || previous.kind !== "task"}
        last={i === rows.length - 1}
        delivery={verdicts.find(row)}
        onVerdict={verdicts.send(row)}
        onCancel={() => verdicts.cancel(row)}
        unsent={choices.get(keyOf(row.id)) ?? null}
        onUnsent={(next) => setChoice(keyOf(row.id), next)}
        onPress={() => onPressTask(row.id)}
      />
    );

    return i !== first ? (
      task
    ) : (
      <View
        key={row.id}
        onLayout={({ nativeEvent }) =>
          onFirstTask(nativeEvent.layout.y + nativeEvent.layout.height)
        }
      >
        {task}
      </View>
    );
  });
};

/** The chart's room at medium: measured down to the first Task row, so that row shows (MR-2b). */
const useMediumBudget = () => {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [chartHeight, setChartHeight] = useState<number | null>(null);
  const [firstTaskBottom, setFirstTaskBottom] = useState<number | null>(null);
  const room = { height: window.height, topInset: insets.top };
  const medium = detentHeights(TASKS_SHEET_DETENTS, room)[0] ?? window.height;

  const budget = mediumChartBudget(
    window.height,
    chartHeight === null || firstTaskBottom === null
      ? null
      : { medium, bottomPad: Math.max(insets.bottom, 16), chartHeight, firstTaskBottom }
  );

  return { budget, onChart: setChartHeight, onFirstTask: setFirstTaskBottom };
};

/** The star chart in its well, with its legend; whole bands only, the list has the rest. */
const ChartWell = ({
  chart,
  selectedTaskId,
  onPressTask,
  budget,
  onHeight,
}: Pick<TasksSheetProps, "chart" | "selectedTaskId" | "onPressTask"> & {
  readonly budget: number;
  readonly onHeight: (height: number) => void;
}) => {
  const styles = useStyles();
  const [width, setWidth] = useState<number | null>(null);
  const { stars, legend } = sheetChart(chart, width, budget);

  return (
    <View style={styles.well}>
      <View
        onLayout={(event) => {
          setWidth(event.nativeEvent.layout.width);
          onHeight(event.nativeEvent.layout.height);
        }}
      >
        {stars === null ? null : (
          <StarChart {...stars} selectedTaskId={selectedTaskId} onPressTask={onPressTask} />
        )}
      </View>
      {legend === null ? null : <StarLegend {...legend} />}
    </View>
  );
};

export const TasksSheet = ({
  open,
  onClose,
  view,
  chart,
  summary,
  stale,
  selectedTaskId,
  verdicts,
  hostId,
  constellationId,
  onToggleGroup,
  onPressTask,
  onOpenStats,
}: TasksSheetProps) => {
  const styles = useStyles();
  const medium = useMediumBudget();

  return (
    <FormSheet open={open} onClose={onClose} detents={TASKS_SHEET_DETENTS}>
      <SheetHeader title={view.name} onClose={onClose} />
      <Pressable
        onPress={onOpenStats}
        accessibilityRole="button"
        accessibilityLabel={`${stale === null ? "" : `${stale}. `}${summary}. Stats`}
        style={({ pressed }) => [styles.summaryRow, pressed ? styles.pressed : null]}
      >
        {stale === null ? null : <Text style={styles.summary}>{stale}</Text>}
        <Text style={styles.summary} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {summary}
        </Text>
      </Pressable>
      <ChartWell
        chart={chart}
        selectedTaskId={selectedTaskId}
        onPressTask={onPressTask}
        budget={medium.budget}
        onHeight={medium.onChart}
      />
      <Rail
        view={view}
        verdicts={verdicts}
        keyOf={(taskId) => taskKey(hostId, constellationId, taskId)}
        onToggleGroup={onToggleGroup}
        onPressTask={onPressTask}
        onFirstTask={medium.onFirstTask}
      />
    </FormSheet>
  );
};

const useStyles = themedStyles((colours) => ({
  summaryRow: { paddingHorizontal: 20, paddingTop: 2, marginBottom: 12 },
  summary: { ...mobileType.index, color: colours.textSubtle },
  well: {
    marginHorizontal: 12,
    marginBottom: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 10,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
  },
  pressed: { transform: [{ scale: 0.97 }] },
}));
