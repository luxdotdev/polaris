/**
 * The Product telemetry notice (DESIGN.md § Product telemetry T2): a row above the composer that
 * never blocks a Turn. Reports stay held until it is dismissed or the Settings page is opened.
 */
import { Timestamp } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { Pressable, Text, View } from "react-native";
import { useFollowedHosts } from "../../home/feed/useFollowedHosts.ts";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import { themedStyles } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { NOTICE_COPY, noticeShows } from "./model.ts";
import { type TelemetrySetting, useTelemetrySetting } from "./useProductTelemetry.ts";

const Button = ({
  label,
  strong = false,
  onPress,
}: {
  readonly label: string;
  readonly strong?: boolean;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.button, strong ? styles.strong : styles.outline]}
    >
      <Text style={styles.buttonText} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {label}
      </Text>
    </Pressable>
  );
};

const now = () => Timestamp.make(new Date().toISOString());

/** The notice for `hostId`; its choices go to every one of the owner's connected Hosts. */
export const TelemetryNoticeView = ({
  setting,
  hostId,
  onWhatsSent,
}: {
  readonly setting: TelemetrySetting;
  readonly hostId: string;
  readonly onWhatsSent: () => void;
}) => {
  const styles = useStyles();

  if (!noticeShows(setting.access, hostId)) return null;

  return (
    <View style={styles.row} accessibilityRole="summary">
      <Text style={styles.title} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {NOTICE_COPY.title}
      </Text>
      <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {NOTICE_COPY.caption}
      </Text>
      <View style={styles.buttons}>
        <Button label={NOTICE_COPY.whatsSent} onPress={onWhatsSent} />
        <Button
          label={NOTICE_COPY.turnOff}
          onPress={() => void setting.act({ kind: "turnOff", at: now() })}
        />
        <Button
          label={NOTICE_COPY.dismiss}
          strong
          onPress={() => void setting.act({ kind: "dismiss", at: now() })}
        />
      </View>
    </View>
  );
};

/** The notice in the thread's Host's transcript; eligibility is that Host's, the write is everyone's. */
export const TelemetryNotice = ({
  connection,
  onWhatsSent,
}: {
  readonly connection: HostConnection;
  readonly onWhatsSent: () => void;
}) => {
  const setting = useTelemetrySetting(useFollowedHosts());

  return (
    <TelemetryNoticeView setting={setting} hostId={connection.hostId} onWhatsSent={onWhatsSent} />
  );
};

const useStyles = themedStyles((colours) => ({
  row: {
    marginHorizontal: 12,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 3,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.well,
  },
  title: { ...mobileType.subhead, fontWeight: "500", color: colours.textStrong },
  caption: { ...mobileType.footnote, color: colours.textSubtle },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 8 },
  button: {
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: 999,
    justifyContent: "center",
    borderWidth: 1,
  },
  outline: { borderColor: colours.hairline },
  strong: { borderColor: colours.raised, backgroundColor: colours.raised },
  buttonText: { ...mobileType.subhead, color: colours.textStrong },
}));
