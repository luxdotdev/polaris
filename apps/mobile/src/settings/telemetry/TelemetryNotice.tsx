/**
 * The Product telemetry notice (DESIGN.md § Product telemetry T2): a row above the composer that
 * never blocks a Turn. Reports stay held until it is dismissed or the Settings page is opened.
 */
import { mobileType } from "@polaris/ui/tokens";
import { Pressable, Text, View } from "react-native";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import { useHostStatus } from "../../runtime/hosts.tsx";
import { themedStyles } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { dismissed, NOTICE_COPY, noticeShows, turnedOff } from "./model.ts";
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

/** The notice itself, given the setting; nothing once it is dismissed or every tier is off. */
export const TelemetryNoticeView = ({
  setting,
  onWhatsSent,
}: {
  readonly setting: TelemetrySetting;
  readonly onWhatsSent: () => void;
}) => {
  const styles = useStyles();

  if (!noticeShows(setting.access)) return null;
  const now = () => new Date().toISOString();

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
          onPress={() => void setting.update((value) => turnedOff(value, now()))}
        />
        <Button
          label={NOTICE_COPY.dismiss}
          strong
          onPress={() => void setting.update((value) => dismissed(value, now()))}
        />
      </View>
    </View>
  );
};

/** The notice for the thread's Host: it reads the setting the Host relays from the Desktop App. */
export const TelemetryNotice = ({
  connection,
  onWhatsSent,
}: {
  readonly connection: HostConnection;
  readonly onWhatsSent: () => void;
}) => {
  const status = useHostStatus(connection);
  const setting = useTelemetrySetting([{ connection, status }]);

  return <TelemetryNoticeView setting={setting} onWhatsSent={onWhatsSent} />;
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
