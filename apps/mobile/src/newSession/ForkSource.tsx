/**
 * Under the cards with Fork a turn chosen (ENG-1668; the Desktop App's `ForkSource`): the session and
 * the Turn it forks, each opening a sheet of the ones to pick from.
 */
import { mobileType } from "@polaris/ui/tokens";
import { Match } from "effect";
import { useEffect, useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View } from "react-native";
import { age } from "../home/model/format.ts";
import { FormSheet, SheetHeader, Well } from "../sheet";
import { harnessName } from "../thread/labels.ts";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { forkSessionOf, ForkView, sessionTitle, turnLine } from "./forkSource.ts";
import type { ForkChoice } from "./useForkSource.ts";

type Picking = "session" | "turn";

/** One line of the well: what it names, what is picked, and a tap to change it. */
export const SourceRow = ({
  label,
  value,
  rule,
  onPress,
}: {
  readonly label: string;
  readonly value: string;
  readonly rule: boolean;
  /** Null while there is nothing to pick from. */
  readonly onPress: (() => void) | null;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      style={[styles.source, rule ? styles.rule : null]}
      disabled={onPress === null}
      onPress={onPress ?? undefined}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      accessibilityState={{ disabled: onPress === null }}
      testID={`fork-${label.toLowerCase()}`}
    >
      <Text style={styles.label} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {label}
      </Text>
      <Text
        style={[styles.value, onPress === null ? styles.quiet : null]}
        numberOfLines={1}
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      >
        {value}
      </Text>
    </Pressable>
  );
};

export const PickRow = ({
  title,
  caption,
  on,
  rule,
  onPress,
}: {
  readonly title: string;
  readonly caption: string;
  readonly on: boolean;
  readonly rule: boolean;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      style={[styles.row, rule ? styles.rule : null]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
    >
      <View style={styles.rowText}>
        <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {title}
        </Text>
        {caption === "" ? null : (
          <Text style={styles.caption} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
            {caption}
          </Text>
        )}
      </View>
      {on ? <Text style={styles.check}>✓</Text> : null}
    </Pressable>
  );
};

/** The sheet's rows: the workspace's sessions, or the chosen session's finished Turns. */
export const PickRows = ({
  picking,
  fork,
  onPicked,
}: {
  readonly picking: Picking;
  readonly fork: ForkChoice;
  readonly onPicked: () => void;
}) => {
  const chosen = forkSessionOf(fork.view)?.id;
  const turnId = ForkView.$is("Ready")(fork.view) ? fork.view.turn.turnId : null;

  return Match.value(picking).pipe(
    Match.when("session", () =>
      fork.sessions.map((session, i) => (
        <PickRow
          key={session.id}
          title={sessionTitle(session)}
          caption={`${harnessName(session.harness)} · ${age(Date.parse(session.updatedAt), Date.now())}`}
          on={session.id === chosen}
          rule={i > 0}
          onPress={() => {
            fork.pickSession(session);
            onPicked();
          }}
        />
      ))
    ),
    Match.when("turn", () =>
      fork.turns.map((turn, i) => (
        <PickRow
          key={turn.turnId}
          title={`Turn ${turn.number}`}
          caption={turn.prompt}
          on={turn.turnId === turnId}
          rule={i > 0}
          onPress={() => {
            fork.pickTurn(turn.turnId);
            onPicked();
          }}
        />
      ))
    ),
    Match.exhaustive
  );
};

export const ForkSource = ({ fork }: { readonly fork: ForkChoice }) => {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  // Kept while the sheet closes, so its rows don't change on the way out.
  const [picking, setPicking] = useState<Picking>("session");
  const { view } = fork;
  const session = forkSessionOf(view);

  useEffect(() => {
    if (open) Keyboard.dismiss();
  }, [open]);

  const pick = (next: Picking) => () => {
    setPicking(next);
    setOpen(true);
  };

  if (ForkView.$is("NoSessions")(view))
    return (
      <Text style={styles.none} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        No sessions here have a turn to fork
      </Text>
    );

  const ready = ForkView.$is("Ready")(view);

  return (
    <View testID="fork-source">
      <Well style={styles.well}>
        <SourceRow
          label="Session"
          value={session === null ? "Choose a session" : sessionTitle(session)}
          rule={false}
          onPress={pick("session")}
        />
        {session === null ? null : (
          <SourceRow
            label="Turn"
            value={ready ? `Turn ${view.turn.number}` : (turnLine(view) ?? "")}
            rule
            onPress={ready ? pick("turn") : null}
          />
        )}
      </Well>
      <FormSheet open={open} onClose={() => setOpen(false)} detents={["medium", "large"]}>
        <SheetHeader
          title={picking === "session" ? "Session to fork" : "Turn to fork"}
          onClose={() => setOpen(false)}
        />
        <Well style={styles.well}>
          <PickRows picking={picking} fork={fork} onPicked={() => setOpen(false)} />
        </Well>
      </FormSheet>
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  well: { paddingVertical: 0, paddingHorizontal: 0, gap: 0 },
  source: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colours.hairline },
  label: { ...mobileType.callout, color: colours.textSubtle },
  value: { ...mobileType.callout, flex: 1, textAlign: "right", color: colours.textStrong },
  quiet: { color: colours.textSubtle },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 58,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  name: { ...mobileType.heading, fontWeight: "500", color: colours.textStrong },
  caption: { ...mobileType.footnote, color: colours.textSubtle },
  check: { ...mobileType.label, color: colours.textStrong },
  none: { ...mobileType.footnote, color: colours.textDefault, marginHorizontal: 12 },
}));
