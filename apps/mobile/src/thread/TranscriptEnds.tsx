/**
 * The transcript's two ends: "No turns yet", a constellation's card and the open finding at the
 * newest; the note that older Turns are on their way at the oldest.
 */
import type { RiskFinding } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { Pressable, Text } from "react-native";
import { type MobileColours, themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { Diamond, type ThreadFocus } from "./Row.tsx";

const FindingRow = ({
  finding,
  onPress,
}: {
  readonly finding: RiskFinding;
  readonly onPress?: (() => void) | undefined;
}) => {
  const styles = useStyles();

  return (
    <Pressable style={styles.finding} disabled={onPress === undefined} onPress={onPress}>
      <Diamond />
      <Text style={styles.findingTitle} numberOfLines={2}>
        {finding.title}
      </Text>
      <Text style={styles.findingWhere} numberOfLines={1}>
        {finding.path.slice(finding.path.lastIndexOf("/") + 1)}:{finding.lines.start}
      </Text>
    </Pressable>
  );
};

/** The newest end of the transcript: "No turns yet", a constellation's card, the open finding. */
export const Latest = ({
  empty,
  atLatest,
  critical,
  lastTurnId,
  onFocus,
}: {
  readonly empty: boolean;
  readonly atLatest: ReactNode;
  readonly critical: RiskFinding | null;
  readonly lastTurnId: string | null;
  readonly onFocus: ((focus: ThreadFocus) => void) | undefined;
}) => {
  const styles = useStyles();

  return (
    <>
      {empty ? (
        <Text style={styles.noTurns} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          No turns yet
        </Text>
      ) : null}
      {atLatest}
      {critical === null ? null : (
        <FindingRow
          finding={critical}
          onPress={
            onFocus === undefined || lastTurnId === null
              ? undefined
              : () =>
                  onFocus({
                    key: `finding:${critical.id}`,
                    turnId: lastTurnId,
                    kind: "finding",
                    label: critical.title,
                    paths: [critical.path],
                  })
          }
        />
      )}
    </>
  );
};

/** At the top of the thread while older Turns are on their way. */
export const OlderNote = ({ loading }: { readonly loading: boolean }) => {
  const styles = useStyles();

  return loading ? <Text style={styles.older}>Loading earlier turns…</Text> : null;
};

// The arrow defers `makeStyles`, defined just below.
const useStyles = themedStyles((colours) => makeStyles(colours));

const makeStyles = (colours: MobileColours) =>
  ({
    finding: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      minHeight: 40,
      paddingLeft: 12,
      marginHorizontal: 6,
      borderLeftWidth: 2,
      borderLeftColor: colours.severityCritical,
      marginBottom: 8,
    },
    findingTitle: {
      ...mobileType.callout,
      fontWeight: "500",
      color: colours.textStrong,
      flex: 1,
    },
    findingWhere: { ...mobileType.index, color: colours.textSubtle },
    noTurns: { ...mobileType.callout, color: colours.textSubtle, textAlign: "center", padding: 12 },
    older: { ...mobileType.footnote, color: colours.textSubtle, textAlign: "center", padding: 12 },
  }) as const;
