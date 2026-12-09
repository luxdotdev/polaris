/**
 * Settings → Product telemetry (DESIGN.md § Product telemetry T1, on the phone): the three tier
 * switches, each Host's status with its environment override, the last report and what's never sent.
 */
import { mobileType } from "@polaris/ui/tokens";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BackBar } from "../../app/BackBar.tsx";
import { useFollowedHosts } from "../../home/feed/useFollowedHosts.ts";
import { EdgeFade, HORIZON_CLEAR, HorizonScreen } from "../../horizon";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { SectionHeader } from "../../typography/SectionHeader.tsx";
import { LastReportSheet, useLastReport } from "./LastReportSheet.tsx";
import {
  dismissed,
  hostLine,
  hostOverridden,
  NEVER_SENT,
  SETTING_UNAVAILABLE,
  sendingSummary,
  type SettingAccess,
  TELEMETRY_SUBTITLE,
  TELEMETRY_TITLE,
  TIERS,
  TIERS_FOOTER,
  withTier,
} from "./model.ts";
import {
  type HostTelemetryRow,
  type TelemetrySetting,
  useHostTelemetry,
  useTelemetrySetting,
} from "./useProductTelemetry.ts";

/** Opening this page counts as seeing the notice (ADR 0142): held Reports may go. */
const useReleaseOnOpen = ({ access, update }: TelemetrySetting) => {
  const released = useRef(false);

  useEffect(() => {
    if (released.current || access.kind !== "ready") return;
    released.current = true;

    if (access.value.noticeDismissedAt === null)
      void update((value) => dismissed(value, new Date().toISOString()));
  }, [access, update]);
};

const TierSwitches = ({ setting }: { readonly setting: TelemetrySetting }) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const { access } = setting;
  const value = access.kind === "ready" ? access.value : null;

  return (
    <View style={styles.panel}>
      <SectionHeader style={styles.panelHeader}>What's sent</SectionHeader>
      {TIERS.map(({ tier, title, caption }, index) => {
        const on = value?.[tier] ?? false;

        return (
          <View key={tier} style={[styles.switchRow, index === 0 ? null : styles.divided]}>
            <View style={styles.grow}>
              <Text style={styles.rowTitle} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
                {title}
              </Text>
              <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
                {caption}
              </Text>
            </View>
            <Switch
              value={on}
              disabled={value === null}
              onValueChange={(next) => void setting.update((v) => withTier(v, tier, next))}
              accessibilityLabel={title}
              accessibilityHint={caption}
              trackColor={{ true: colours.textDefault, false: colours.rowSelected }}
              thumbColor={on ? colours.panel : colours.textSubtle}
              ios_backgroundColor={colours.rowSelected}
            />
          </View>
        );
      })}
      <Text style={[styles.caption, styles.footer]} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {access.kind === "unavailable" ? `${SETTING_UNAVAILABLE} ${TIERS_FOOTER}` : TIERS_FOOTER}
      </Text>
    </View>
  );
};

const HostRow = ({
  row,
  first,
  onOpen,
}: {
  readonly row: HostTelemetryRow;
  readonly first: boolean;
  readonly onOpen: () => void;
}) => {
  const styles = useStyles();
  const line = hostLine(row.telemetry);
  const overridden = hostOverridden(row.telemetry);
  const quiet = row.telemetry.kind !== "status" || row.telemetry.status.state !== "sending";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.name}, ${line}`}
      accessibilityHint="Shows its last report"
      onPress={onOpen}
      style={[styles.hostRow, first ? styles.firstHost : null]}
    >
      <View style={[styles.hostTile, overridden ? styles.dashed : styles.solid]}>
        <Text
          style={[styles.hostName, quiet ? styles.subtle : null]}
          numberOfLines={1}
          ellipsizeMode="middle"
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {row.name}
        </Text>
        <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {line}
        </Text>
      </View>
    </Pressable>
  );
};

const HostsPanel = ({
  rows,
  onOpen,
}: {
  readonly rows: ReadonlyArray<HostTelemetryRow>;
  readonly onOpen: (hostId: string) => void;
}) => {
  const styles = useStyles();
  const summary = sendingSummary(rows.map((row) => row.telemetry));
  const first = rows.find((row) => row.telemetry.kind === "status") ?? rows[0];

  return (
    <View style={styles.panel}>
      <View style={styles.panelHead}>
        <SectionHeader>Your hosts</SectionHeader>
        {summary === null ? null : (
          <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
            {summary}
          </Text>
        )}
      </View>
      {rows.length === 0 ? (
        <Text style={[styles.caption, styles.footer]}>No hosts yet</Text>
      ) : (
        rows.map((row, index) => (
          <HostRow
            key={row.hostId}
            row={row}
            first={index === 0}
            onOpen={() => onOpen(row.hostId)}
          />
        ))
      )}
      {first === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpen(first.hostId)}
          style={styles.button}
        >
          <Text style={styles.buttonText} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
            View last report
          </Text>
        </Pressable>
      )}
    </View>
  );
};

const NeverSent = () => {
  const styles = useStyles();

  return (
    <View style={styles.panel}>
      <SectionHeader style={styles.panelHeader}>Never sent</SectionHeader>
      {NEVER_SENT.map((item) => (
        <Text key={item} style={styles.neverItem} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {item}
        </Text>
      ))}
      <Text style={[styles.caption, styles.footer]} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        The schema has no field for any of these
      </Text>
    </View>
  );
};

/** What the page reads: the setting and each Host, from the followed Hosts. */
export const useProductTelemetryPage = () => {
  const followed = useFollowedHosts();
  const setting = useTelemetrySetting(followed);
  const rows = useHostTelemetry(followed);

  return { followed, setting, rows };
};

export const ProductTelemetryScreen = ({ onBack }: { readonly onBack: () => void }) => {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { followed, setting, rows } = useProductTelemetryPage();
  const [openId, setOpenId] = useState<string | null>(null);
  const report = useLastReport(followed, openId);
  useReleaseOnOpen(setting);

  return (
    <HorizonScreen>
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <BackBar label="Settings" onBack={onBack} />
        <View style={styles.list}>
          <ScrollView contentContainerStyle={styles.content}>
            <Header access={setting.access} />
            <View style={styles.panels}>
              <TierSwitches setting={setting} />
              <HostsPanel rows={rows} onOpen={setOpenId} />
              <NeverSent />
            </View>
          </ScrollView>
          <EdgeFade />
        </View>
      </View>
      <LastReportSheet
        name={rows.find((row) => row.hostId === openId)?.name ?? null}
        report={report}
        onClose={() => setOpenId(null)}
      />
    </HorizonScreen>
  );
};

const Header = ({ access }: { readonly access: SettingAccess }) => {
  const styles = useStyles();

  return (
    <View style={styles.head}>
      <Text
        style={styles.title}
        accessibilityRole="header"
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      >
        {TELEMETRY_TITLE}
      </Text>
      <Text style={styles.subtitle} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {TELEMETRY_SUBTITLE}
      </Text>
      {access.kind === "loading" ? null : (
        <Text style={styles.scope} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          All your hosts
        </Text>
      )}
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  screen: { flex: 1 },
  list: { flex: 1, marginBottom: HORIZON_CLEAR },
  content: { paddingTop: 4, paddingBottom: 48 },
  head: { paddingHorizontal: 16, paddingBottom: 12, gap: 6 },
  title: { ...mobileType.largeTitle, fontWeight: "600", lineHeight: 41, color: colours.textStrong },
  subtitle: { ...mobileType.footnote, color: colours.textSubtle },
  scope: {
    ...mobileType.footnote,
    alignSelf: "flex-start",
    color: colours.textDefault,
    borderColor: colours.hairline,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
    overflow: "hidden",
  },
  panels: { paddingHorizontal: 10, gap: 10 },
  panel: {
    backgroundColor: colours.panel,
    borderColor: colours.hairline,
    borderWidth: 1,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  panelHeader: { paddingBottom: 6 },
  panelHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: 8,
    paddingBottom: 6,
  },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11 },
  divided: { borderTopColor: colours.hairline, borderTopWidth: 1 },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { ...mobileType.callout, color: colours.textStrong },
  caption: { ...mobileType.footnote, color: colours.textSubtle },
  footer: { paddingTop: 8 },
  hostRow: { paddingTop: 8 },
  firstHost: { paddingTop: 2 },
  hostTile: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 9, gap: 1 },
  solid: { borderColor: colours.hairline, borderStyle: "solid" },
  dashed: { borderColor: colours.textFaint, borderStyle: "dashed" },
  hostName: { ...mobileType.callout, color: colours.textStrong },
  subtle: { color: colours.textSubtle },
  button: {
    alignSelf: "flex-end",
    marginTop: 8,
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    justifyContent: "center",
    backgroundColor: colours.raised,
  },
  buttonText: { ...mobileType.label, color: colours.textStrong },
  neverItem: { ...mobileType.callout, color: colours.textDefault, paddingVertical: 4 },
}));
