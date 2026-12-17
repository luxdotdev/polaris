import { mobileType } from "@polaris/ui/tokens";
import { createLatest, feedEnd, feedStart, feedValue, ResourceView } from "@polaris/view-state";
import { Effect } from "effect";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { awayLabel } from "../home/model/away.ts";
import { EdgeFade, HORIZON_CLEAR, HorizonScreen } from "../horizon";
import { BackBar } from "../navigation/BackBar.tsx";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useHosts, useHostStatus } from "../runtime/hosts.tsx";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import {
  type DeviceFeed,
  type DeviceRow,
  deviceHosts,
  devicesViewOf,
  isBrowser,
  linkedRows,
} from "./model.ts";
import { browserUnlinks, unlinkBrowser, unlinkKey } from "./unlink.ts";

const Browser = ({
  host,
  name,
  device,
}: {
  readonly host: HostConnection;
  readonly name: string;
  readonly device: DeviceRow;
}) => {
  const styles = useStyles();
  const key = unlinkKey(host.hostId, device.id);
  const state = useSyncExternalStore(browserUnlinks.subscribe, () => browserUnlinks.get(key).value);

  const confirm = () =>
    Alert.alert(
      `Unlink ${device.name} from ${name}?`,
      `This browser loses access to ${name} now. Other hosts stay linked. To keep it from signing in again, revoke it in Account Settings.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Unlink",
          style: "destructive",
          onPress: () => {
            // The action store shows the failure beside this browser.
            void unlinkBrowser(host, device.id).catch(() => undefined);
          },
        },
      ]
    );

  const pending = state === "pending";

  return (
    <View style={styles.row}>
      <View style={styles.detail}>
        <Text style={styles.label} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {device.name}
        </Text>
        <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          Web App · Signed in {new Date(device.createdAt).toLocaleString()}
        </Text>
        {state === "failed" ? (
          <Text
            accessibilityRole="alert"
            style={styles.danger}
            maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
          >
            Couldn't confirm it was unlinked. Try again.
          </Text>
        ) : null}
      </View>
      {state === "done" ? (
        <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          Unlinked
        </Text>
      ) : (
        <Pressable
          style={styles.button}
          accessibilityRole="button"
          accessibilityLabel={`Unlink ${device.name} from ${name}`}
          disabled={pending}
          accessibilityState={{ disabled: pending, busy: pending }}
          onPress={confirm}
        >
          <Text style={styles.danger} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
            {pending ? "Unlinking…" : "Unlink"}
          </Text>
        </Pressable>
      )}
    </View>
  );
};

const HostDevices = ({
  host,
  refresh,
}: {
  readonly host: HostConnection;
  readonly refresh: number;
}) => {
  const styles = useStyles();
  const { state, epoch, host: info } = useHostStatus(host);
  const name = info?.hostname ?? host.name;
  const [latest] = useState(() => createLatest<string>());
  const [retry, setRetry] = useState(0);
  const read = useMemo(() => ({ host, epoch, retry, refresh }), [host, epoch, retry, refresh]);
  const [result, setResult] = useState<{ readonly read: typeof read; readonly feed: DeviceFeed }>();
  const feed: DeviceFeed = result?.read === read ? result.feed : feedStart();

  useEffect(() => {
    if (state !== "connected") return;
    const ticket = latest.begin(host.hostId);

    const accept = (feed: DeviceFeed) => {
      if (latest.isCurrent(ticket)) setResult({ read, feed });
    };

    void host
      .run((client) => client["devices.list"]().pipe(Effect.timeout("10 seconds")))
      .then(
        (devices) => {
          accept(feedValue(feedStart(), linkedRows(devices)));
        },
        () => {
          accept(feedEnd(feedStart(), "Couldn't load devices."));
        }
      );

    return () => latest.cancel(host.hostId);
  }, [host, state, latest, read]);

  const note = (text: string | null) => (
    <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
      {text}
    </Text>
  );

  return (
    <View style={styles.panel}>
      <Text
        accessibilityRole="header"
        style={styles.host}
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      >
        {name}
      </Text>
      {ResourceView.$match(devicesViewOf(feed, state), {
        Loading: () => note("Loading devices…"),
        Empty: () => note("No linked devices"),
        Failed: ({ error }) => (
          <View>
            {note(error)}
            <Pressable
              accessibilityRole="button"
              style={styles.button}
              onPress={() => setRetry((n) => n + 1)}
            >
              <Text style={styles.label} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
                Try again
              </Text>
            </Pressable>
          </View>
        ),
        Away: ({ connection }) => note(awayLabel(connection, name)),
        Ready: ({ value }) =>
          value.map((device) =>
            isBrowser(device) ? (
              <Browser key={device.id} device={device} host={host} name={name} />
            ) : (
              <View key={device.id} style={styles.row}>
                <View style={styles.detail}>
                  <Text style={styles.label} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
                    {device.name}
                  </Text>
                  {note("Linked device")}
                </View>
              </View>
            )
          ),
      })}
    </View>
  );
};

export const DevicesScreen = ({
  first,
  onBack,
}: {
  readonly first: string | undefined;
  readonly onBack: () => void;
}) => {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const hosts = deviceHosts(useHosts(), first);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setRefresh((n) => n + 1);
    });

    return () => {
      subscription.remove();
      browserUnlinks.forgetSettled();
    };
  }, []);

  return (
    <HorizonScreen>
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <BackBar label="Settings" onBack={onBack} />
        <View style={styles.list}>
          <ScrollView contentContainerStyle={styles.content}>
            <Text
              accessibilityRole="header"
              style={styles.title}
              maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
            >
              Devices
            </Text>
            {hosts.length === 0 ? (
              <Text style={styles.caption} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
                Link this iPhone to a host to see its devices.
              </Text>
            ) : null}
            {hosts.map((host) => (
              <HostDevices key={host.hostId} host={host} refresh={refresh} />
            ))}
          </ScrollView>
          <EdgeFade />
        </View>
      </View>
    </HorizonScreen>
  );
};

const useStyles = themedStyles((colours) => ({
  screen: { flex: 1 },
  list: { flex: 1, marginBottom: HORIZON_CLEAR },
  content: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 48, gap: 12 },
  title: { ...mobileType.largeTitle, fontWeight: "600", color: colours.textStrong },
  panel: {
    borderRadius: 22,
    backgroundColor: colours.panel,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
  },
  host: { ...mobileType.callout, fontWeight: "600", color: colours.textStrong },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colours.hairline,
  },
  detail: { flexGrow: 1, flexBasis: 148, gap: 3 },
  label: { ...mobileType.callout, color: colours.textStrong },
  caption: { ...mobileType.footnote, color: colours.textSubtle },
  button: {
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: "center",
    borderRadius: 22,
    backgroundColor: colours.raised,
    alignSelf: "center",
  },
  danger: { ...mobileType.label, color: colours.failedText },
}));
