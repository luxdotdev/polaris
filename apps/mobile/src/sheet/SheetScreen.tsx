/**
 * The `sheet/[id]` route's screen: one open `FormSheet`'s content inside the native form sheet,
 * its header and footer pinned, its body scrolling, clear of the cutouts at either side.
 */
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { leaveScreen } from "../navigation/moves.ts";
import { useTheme } from "../theme/index.ts";
import { sheetBottomPadding } from "./keyboard.ts";
import { sections } from "./layout.tsx";
import { formSheetOptions } from "./options.ts";
import { type SheetPresentation, sheets } from "./registry.ts";
import { useKeyboardOverlap } from "./useKeyboardOverlap.ts";
import { useRevealFocused } from "./useRevealFocused.ts";

/** Room above the content for the system grabber: its 5pt bar sits 5pt below the sheet's top. */
export const SHEET_TOP = 27;

/** iOS 26 draws a sheet in Liquid Glass when its content leaves the background clear. */
const GLASS = Platform.OS === "ios" && Number.parseInt(String(Platform.Version), 10) >= 26;

/** Expo Router's `formSheet` options for a sheet's presentation, on `panel` before Liquid Glass. */
export const sheetOptions = (presentation: SheetPresentation | undefined, panel: string) =>
  formSheetOptions(presentation, GLASS ? "transparent" : panel);

const param = (value: string | string[] | undefined): string =>
  (Array.isArray(value) ? value[0] : value) ?? "";

export const SheetScreen = () => {
  const params = useLocalSearchParams<{ id: string; generation: string }>();
  const id = param(params.id);
  const generation = Number(param(params.generation));
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { colours } = useTheme();
  const entry = useSyncExternalStore(sheets.subscribe, () => sheets.get(id));
  const current = entry !== undefined && entry.open && entry.generation === generation;
  const left = useRef(false);
  const { probeRef, onLayout: onProbeLayout, overlap } = useKeyboardOverlap();

  const {
    scrollRef,
    onLayout: onBodyLayout,
    onScroll,
    onTouchEnd,
    onContentSizeChange,
  } = useRevealFocused(overlap);

  // The owner closed it, or opened it again under a newer screen: this one goes.
  useEffect(() => {
    if (current || left.current) return;
    left.current = true;
    leaveScreen(navigation);
  }, [current, navigation]);

  const options = current ? sheetOptions(entry.presentation, colours.panel) : null;
  const optionsKey = JSON.stringify(options);
  const latest = useRef(options);

  useLayoutEffect(() => {
    latest.current = options;
  });

  // A sheet that measures its content after it opens moves to its new detents.
  useEffect(() => {
    if (latest.current !== null) navigation.setOptions(latest.current);
  }, [optionsKey, navigation]);

  useEffect(() => {
    sheets.shown(id, generation);

    return () => sheets.dismissed(id, generation);
  }, [id, generation]);

  if (entry === undefined || entry.generation !== generation) return null;

  const { header, body, footer } = sections(entry.children);

  return (
    // One unflattened root: RNScreens resizes a ScrollView it finds among a sheet's top views.
    <GestureHandlerRootView
      collapsable={false}
      style={[
        styles.sheet,
        // The sheet spans the window: its sides clear a cutout as the screen's do (MR-2c).
        // The keyboard lifts the whole layout, so the pinned footer and its field stay above it.
        {
          paddingLeft: 10 + insets.left,
          paddingRight: 10 + insets.right,
          paddingBottom: sheetBottomPadding(overlap, insets.bottom),
        },
      ]}
    >
      {/* Spans the sheet, so it reads the sheet's bottom edge in the window. */}
      <View
        ref={probeRef}
        onLayout={onProbeLayout}
        pointerEvents="none"
        style={StyleSheet.absoluteFill}
      />
      {header}
      <ScrollView
        ref={scrollRef}
        onLayout={onBodyLayout}
        onScroll={onScroll}
        onTouchEnd={onTouchEnd}
        onContentSizeChange={onContentSizeChange}
        scrollEventThrottle={16}
        // The padding above already shrinks the body: no keyboard inset on top of it.
        automaticallyAdjustKeyboardInsets={false}
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        {body}
      </ScrollView>
      {footer.length === 0 ? null : <View>{footer}</View>}
    </GestureHandlerRootView>
  );
};

const styles = StyleSheet.create({
  sheet: { flex: 1, paddingTop: SHEET_TOP, gap: 10 },
  body: { flex: 1, marginHorizontal: -10 },
  bodyContent: { gap: 10, paddingHorizontal: 10 },
});
