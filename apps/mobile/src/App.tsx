/**
 * The Mobile App's shell around the router's screens (`src/app`, ADR 0145): the Hosts (one
 * HostConnection each), push, the sheets and the Duo's arrangement, in the chosen theme.
 */
import { Schema } from "effect";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Platform, Settings, StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LaunchRoute } from "./navigation/href.ts";
import { openLaunchRoute, openRoute } from "./navigation/navigation.ts";
import { DuoShell } from "./duo/DuoShell.tsx";
import { FollowedHostsProvider } from "./home/feed/useFollowedHosts.ts";
import { SharedProvider, useShared } from "./shared/SharedProvider.tsx";
import { ComposerGallery, composerGalleryOn } from "./composer/Gallery.tsx";
import {
  ConstellationGallery,
  constellationGalleryOn,
} from "./constellation/ConstellationScreen/Gallery.tsx";
import { galleryOn, RowGallery } from "./home/ui/Gallery.tsx";
import { InboxProvider } from "./inbox/index.ts";
import { NewSessionGallery, newSessionGalleryOn } from "./newSession/Gallery.tsx";
import { LinkGallery, linkGalleryOn } from "./link/Gallery.tsx";
import { LinkScreen } from "./link/LinkScreen.tsx";
import { useLiveActivity } from "./live/useLiveActivity.ts";
import { usePush, usePushLinks } from "./push/usePush.ts";
import { GateView, stepGate, useGate } from "./relay/linkGate.ts";
import { RelayProvider, useRelay } from "./relay/RelayProvider.tsx";
import { AccountsProvider } from "./accounts/index.ts";
import { runSelfCheck } from "./runtime/selfCheck.ts";
import { AcceptDemo } from "./review/accept/index.ts";
import { ReviewGallery, reviewGalleryOn } from "./review/gallery/Gallery.tsx";
import { ReviewPreview, reviewPreviewOn } from "./review/ReviewView/dev.tsx";
import { SheetDemo } from "./sheet/index.tsx";
import { CheckAlive } from "./runtime/CheckAlive.tsx";
import { HostsProvider } from "./runtime/hosts.tsx";
import { ContextGallery, contextGalleryOn } from "./duo/ContextGallery.tsx";
import { StarChartGallery, starChartGalleryOn } from "./starChart/Gallery.tsx";
import { StatesGallery, statesGalleryOn } from "./states/index.ts";
import { ThreadGallery, threadGalleryOn } from "./thread/ThreadGallery.tsx";
import { WidgetSync } from "./widgets/WidgetSync.ts";
import { SelfTraceSync } from "./selfTraces/SelfTraceSync.ts";
import { ThemeProvider, themedStyles } from "./theme/index.ts";

/** A release build has no other route to a Host, so a fresh phone links before anything else. */
const LinkFirst = ({ children }: { readonly children: ReactNode }) => {
  const styles = useStyles();
  const relay = useRelay();
  const shared = useShared();
  const gate = useGate();
  const loaded = relay.loaded && shared.loaded;
  const sharing = shared.accounts.length > 0 || shared.accepted.length > 0;
  // A refused Keychain delete brings the last Host back, so the gate waits for it (V-347).
  const unlinked = relay.hosts.length === 0 && !relay.forgetting;
  const mustLink = !__DEV__ && unlinked && !sharing;

  useEffect(() => {
    if (stepGate({ type: "stores", loaded, mustLink })) openRoute({ screen: "tabs" });
  }, [loaded, mustLink]);

  // The router stays mounted to present the link screen's sheet, even over the Duo monitor.
  const gated = !GateView.$is("App")(gate);

  return (
    <View style={styles.fill}>
      <View
        style={styles.fill}
        pointerEvents={gated ? "none" : "auto"}
        importantForAccessibility={gated ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={gated}
      >
        {children}
      </View>
      {GateView.$match(gate, {
        Loading: () => <View style={[StyleSheet.absoluteFill, styles.fill]} />,
        Link: ({ cancellable }) => (
          <View style={[StyleSheet.absoluteFill, styles.fill]}>
            <LinkScreen
              onLinked={() => stepGate({ type: "linked" })}
              onCancel={cancellable ? () => stepGate({ type: "cancel" }) : undefined}
            />
          </View>
        ),
        App: () => null,
      })}
    </View>
  );
};

/** Registers for push and the Live Activity with each linked Host, and answers from both. */
const Push = () => {
  const relay = useRelay();
  usePush(relay.keys?.identity ?? null, relay.hosts, relay.loaded);
  useLiveActivity(relay.keys?.identity ?? null, relay.hosts, relay.loaded);

  return null;
};

/** A development build's `-polarisDevRoute`: where it opens, for screenshots. */
const useLaunchRoute = () => {
  useEffect(() => {
    if (!__DEV__ || Platform.OS !== "ios") return;
    const route: unknown = Settings.get("polarisDevRoute");

    if (!Schema.is(LaunchRoute)(route)) return;

    openLaunchRoute(route);
  }, []);
};

/** A screenshot gallery whose sheets present: they need the router's stack, kept out of sight. */
const galleryOf = (): ReactNode => {
  if (threadGalleryOn()) return <ThreadGallery />;

  if (constellationGalleryOn()) return <ConstellationGallery />;

  if (reviewGalleryOn()) return <ReviewGallery />;

  if (reviewPreviewOn()) return <ReviewPreview />;

  if (newSessionGalleryOn()) return <NewSessionGallery />;

  if (linkGalleryOn()) return <LinkGallery />;

  if (statesGalleryOn()) return <StatesGallery />;

  if (composerGalleryOn()) return <ComposerGallery />;

  return null;
};

/** The gallery over the router's stack, which stays mounted so a sheet can be presented over it. */
const OverStack = ({
  stack,
  children,
}: {
  readonly stack: ReactNode;
  readonly children: ReactNode;
}) => {
  const styles = useStyles();

  return (
    <View style={styles.fill}>
      <View
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        {stack}
      </View>
      <View style={[StyleSheet.absoluteFill, styles.fill]}>{children}</View>
    </View>
  );
};

const Shell = ({ children }: { readonly children: ReactNode }) => {
  const styles = useStyles();

  usePushLinks(openRoute);
  useLaunchRoute();

  if (galleryOn()) return <RowGallery />;

  if (starChartGalleryOn()) return <StarChartGallery />;

  if (contextGalleryOn()) return <ContextGallery />;

  const gallery = galleryOf();

  if (gallery !== null)
    return (
      <InboxProvider>
        <OverStack stack={children}>{gallery}</OverStack>
      </InboxProvider>
    );

  return (
    <InboxProvider>
      <View style={styles.fill}>
        <LinkFirst>
          <DuoShell>{children}</DuoShell>
        </LinkFirst>
        {__DEV__ ? <SheetDemo /> : null}
        {__DEV__ ? <AcceptDemo /> : null}
      </View>
    </InboxProvider>
  );
};

/** Everything around the router's screens; `children` is the root layout's stack. */
export const App = ({ children }: { readonly children: ReactNode }) => {
  useEffect(() => {
    if (!__DEV__) return;
    void runSelfCheck().then((results) => {
      const failed = results.filter((result) => !result.ok);

      console.log(
        failed.length === 0
          ? `Runtime check: ${results.length} of ${results.length} pass on this engine`
          : `Runtime check failed: ${failed.map((result) => `${result.name} (${result.detail})`).join(", ")}`
      );
    });
  }, []);

  return (
    <ThemeProvider>
      <GestureHandlerRootView style={rootStyles.root}>
        <SafeAreaProvider>
          {/* "auto" follows the app's appearance, which ThemeProvider sets when a theme is held. */}
          <StatusBar style="auto" />
          <HostsProvider>
            <RelayProvider>
              <AccountsProvider>
                <SharedProvider>
                  <FollowedHostsProvider>
                    <WidgetSync />
                    <SelfTraceSync />
                    <CheckAlive />
                    <Push />
                    <Shell>{children}</Shell>
                  </FollowedHostsProvider>
                </SharedProvider>
              </AccountsProvider>
            </RelayProvider>
          </HostsProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </ThemeProvider>
  );
};

const useStyles = themedStyles((colours) => ({
  fill: { flex: 1, backgroundColor: colours.ground },
}));

const rootStyles = StyleSheet.create({ root: { flex: 1 } });
