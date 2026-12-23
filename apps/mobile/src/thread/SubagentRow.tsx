/**
 * A Subagent under the Turn that started it (ADR 0143): its moon in its own Harness's hue, name and
 * job, model and Harness, state, Open on a Polaris Subagent's own thread, Stop while it works, and
 * its report, a few lines until its own button opens it, so links in the report stay links.
 */
import type { HarnessKind } from "@polaris/protocol";
import { useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { Celestial, subagentMoon } from "../celestial";
import { currentModel, modelLabel } from "../composer/modelSheet.ts";
import { modelsFor, stopsSubagentsFor, subscribeStopsSubagents } from "../composer/modelNames.ts";
import { harnessName } from "../home/model/format.ts";
import { Markdown, MarkdownLine } from "../markdown/index.ts";
import type { MenuAction } from "../menus/model.ts";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import {
  isStopping,
  type StopTarget,
  StopView,
  stopViewOf,
  subscribeStops,
} from "./subagentStop.ts";
import { subagentRowStyles } from "./subagentRowStyles.ts";
import type { SubagentLine } from "./subagents.ts";

const useStyles = themedStyles(subagentRowStyles);

/** Why Stop waits after a reconnect, as the Desktop App says it. */
const CATCHING_UP = "Catching up on its transcript…";

/** Lines of the report shown before it is opened. */
const REPORT_LINES = 3;

/** "Opus 5.5 · Claude Code": its model as the Host last named it, then its Harness. */
const placeOf = (line: SubagentLine, hostId: string, harness: HarnessKind | null) => {
  const model =
    line.model === null || harness === null
      ? line.model
      : modelLabel(currentModel(modelsFor(hostId, harness, []), line.model), line.model);

  return [model, harness === null ? null : harnessName(harness)]
    .filter((part) => part !== null)
    .join(" · ");
};

/** The parent as the row's actions need it. */
interface Parent {
  readonly sessionId: string;
  readonly harness: HarnessKind;
  readonly stopsSubagents: boolean;
  /** Its feed has caught up on the live connection: the row is current. */
  readonly caughtUp: boolean;
}

interface ActionsProps {
  readonly line: SubagentLine;
  readonly hostId: string;
  readonly parent: Parent;
  readonly teammate: boolean;
  readonly away: boolean;
  readonly onAction: (action: MenuAction) => void;
}

const Action = ({
  label,
  spoken,
  disabled,
  onPress,
}: {
  readonly label: string;
  readonly spoken: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      style={styles.toggle}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ disabled }}
    >
      <Text
        style={[styles.toggleText, disabled ? null : styles.live]}
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      >
        {label}
      </Text>
    </Pressable>
  );
};

/** Open its own thread, where the composer messages it, and Stop while it works. */
export const SubagentActions = ({
  line,
  hostId,
  parent,
  teammate,
  away,
  onAction,
}: ActionsProps) => {
  const styles = useStyles();
  const { session, name } = line;

  const target: StopTarget = {
    hostId,
    sessionId: parent.sessionId,
    subagentId: line.id,
    child: session,
  };

  const stopping = useSyncExternalStore(subscribeStops, () => isStopping(target));

  const listed = useSyncExternalStore(subscribeStopsSubagents, () =>
    stopsSubagentsFor(hostId, parent.harness)
  );

  const stop = stopViewOf({
    status: line.status,
    polaris: session !== null,
    harnessStops: parent.stopsSubagents && listed,
    teammate,
    away,
    caughtUp: parent.caughtUp,
    stopping,
  });

  const opens = session !== null && !teammate;

  if (!opens && StopView.$is("None")(stop)) return null;

  return (
    <View style={styles.actions}>
      {opens ? (
        <Action
          label="Open"
          spoken={`Open ${name}`}
          disabled={false}
          onPress={() => onAction({ kind: "open-session", hostId, sessionId: session })}
        />
      ) : null}
      {StopView.$is("None")(stop) ? null : (
        <Action
          label={StopView.$is("Stopping")(stop) ? "Stopping…" : "Stop"}
          spoken={
            StopView.$is("CatchingUp")(stop) ? `Stop ${name}: ${CATCHING_UP}` : `Stop ${name}`
          }
          disabled={!StopView.$is("Ready")(stop)}
          onPress={() => onAction({ kind: "stop-subagent", ...target })}
        />
      )}
    </View>
  );
};

export const SubagentRow = ({
  line,
  hostId,
  parentHarness,
  away = false,
  parent,
  teammate = false,
  onAction,
}: {
  readonly line: SubagentLine;
  readonly hostId: string;
  /** The parent's Harness: a Harness's own Subagent runs on it and draws its moon in its hue. */
  readonly parentHarness: HarnessKind | undefined;
  /** The Host is away: its last known Working is stale, so the moon holds still. */
  readonly away?: boolean;
  /** With `onAction`, the row offers Open and Stop; without, it only shows. */
  readonly parent?: Parent | undefined;
  /** A Teammate watches: the Host takes neither from a Share. */
  readonly teammate?: boolean;
  readonly onAction?: ((action: MenuAction) => void) | undefined;
}) => {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const harness = line.harness ?? parentHarness ?? null;
  const place = placeOf(line, hostId, harness);
  const failed = line.status === "failed";

  return (
    <View style={styles.well} accessibilityLabel={`Subagent ${line.name}, ${line.state}`}>
      <View style={styles.head}>
        <View style={styles.moon}>
          {harness === null ? null : (
            <Celestial
              body={subagentMoon(line.moon)}
              harness={harness}
              size={16}
              working={!away && line.status === "working"}
            />
          )}
        </View>
        <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {line.name}
        </Text>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {line.title}
        </Text>
        <Text
          style={[styles.state, failed ? styles.failed : null]}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {line.state}
        </Text>
      </View>
      {place === "" ? null : (
        <Text style={styles.place} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {place}
        </Text>
      )}
      {parent === undefined || onAction === undefined ? null : (
        <SubagentActions
          line={line}
          hostId={hostId}
          parent={parent}
          teammate={teammate}
          away={away}
          onAction={onAction}
        />
      )}
      {line.report === null ? null : (
        <View style={styles.report}>
          {open ? (
            <Markdown text={line.report} />
          ) : (
            <MarkdownLine text={line.report} style={styles.preview} numberOfLines={REPORT_LINES} />
          )}
          <Pressable
            style={styles.toggle}
            onPress={() => setOpen((was) => !was)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
          >
            <Text style={styles.toggleText} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
              {open ? "Show less" : "Show full report"}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
};
