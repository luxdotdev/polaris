/**
 * A file's diff full screen (Paper MX-Q): swipe sideways between files, step between hunks, and
 * read findings under their lines. Wider than tall (MX-R), before and after sit side by side.
 */
import type { RiskFinding } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  type LayoutChangeEvent,
  type ListRenderItem,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import type { DiffFileInput } from "../review/diffRows.ts";
import { fileSeverities, highest, listedFindings } from "../review/model.ts";
import { diffPalette } from "../review/palette.ts";
import { themedStyles, useTheme } from "../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../theme/textScale.ts";
import { scrollDiff } from "./anchor.ts";
import {
  BackButton,
  Counts,
  Dots,
  EdgeTab,
  fileOf,
  FilePager,
  FindingCount,
  HunkStepper,
  Progress,
  splitPath,
} from "./chrome.tsx";
import { FilePage, type FilePageHandle } from "./FilePage.tsx";
import { useLandscapeWhileOpen } from "./orientation.ts";
import { pageAt, pagerGeometry, reflow } from "./pager.ts";
import type { FileDiffScreenProps } from "./types.ts";

const NO_FINDINGS: ReadonlyArray<RiskFinding> = [];

/** The pill's height, its padding and the home indicator: what the list scrolls clear of. */
const PAGER_CLEARANCE = 120;

const Fade = ({ colour }: { readonly colour: string }) => (
  <Svg style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}>
    <Defs>
      <LinearGradient id="diff-pager-fade" x1="0" y1="0" x2="0" y2="1">
        <Stop offset="0" stopColor={colour} stopOpacity={0} />
        <Stop offset="0.3" stopColor={colour} stopOpacity={0.9} />
        <Stop offset="1" stopColor={colour} stopOpacity={1} />
      </LinearGradient>
    </Defs>
    <Rect width="100%" height="100%" fill="url(#diff-pager-fade)" />
  </Svg>
);

const PortraitHeader = ({
  file,
  index,
  count,
  onBack,
  onStep,
}: {
  readonly file: DiffFileInput;
  readonly index: number;
  readonly count: number;
  readonly onBack: (() => void) | undefined;
  readonly onStep: (direction: 1 | -1) => void;
}) => {
  const styles = useStyles();
  const { dir, name } = splitPath(file.diff.name);

  return (
    <View style={styles.header}>
      <BackButton onPress={onBack} size={40} />
      <View style={styles.titles}>
        <View style={styles.titleRow}>
          <Text
            style={styles.name}
            numberOfLines={1}
            ellipsizeMode="middle"
            maxFontSizeMultiplier={CHROME_TEXT_SCALE}
          >
            {name}
          </Text>
          <Counts file={file} />
        </View>
        <Text
          style={styles.subtitle}
          numberOfLines={1}
          ellipsizeMode="head"
          maxFontSizeMultiplier={CHROME_TEXT_SCALE}
        >
          {dir === "" ? fileOf(index, count) : `${dir} · ${fileOf(index, count)}`}
        </Text>
      </View>
      <HunkStepper onStep={onStep} />
    </View>
  );
};

const LandscapeHeader = ({
  file,
  index,
  count,
  findings,
  onBack,
}: {
  readonly file: DiffFileInput;
  readonly index: number;
  readonly count: number;
  readonly findings: ReadonlyArray<RiskFinding>;
  readonly onBack: (() => void) | undefined;
}) => {
  const styles = useStyles();
  const mine = listedFindings(findings).filter((f) => f.path === file.diff.name);

  return (
    <View style={styles.wideHeader}>
      <BackButton onPress={onBack} size={36} />
      <Text
        style={styles.widePath}
        numberOfLines={1}
        ellipsizeMode="head"
        maxFontSizeMultiplier={CHROME_TEXT_SCALE}
      >
        {file.diff.name}
      </Text>
      <Counts file={file} />
      <View style={styles.spacer} />
      <FindingCount count={mine.length} top={highest(fileSeverities(findings, file.diff.name))} />
      <Text style={styles.fileOf} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
        {fileOf(index, count)}
      </Text>
      <Dots index={index} count={count} />
    </View>
  );
};

/** Keeps the pager on the page shown when its pages change width, without rebuilding them. */
const useReflow = (
  pager: RefObject<FlatList<DiffFileInput> | null>,
  layout: "split" | "unified",
  pageWidth: number,
  index: number
) => {
  const was = useRef({ layout, pageWidth });

  useEffect(() => {
    const change = reflow(was.current, { layout, pageWidth }, index);

    was.current = { layout, pageWidth };

    if (change.kind === "move") scrollDiff(pager.current, index, { offset: change.offset });
  }, [pager, layout, pageWidth, index]);
};

export const FileDiffScreen = ({
  files,
  index,
  onIndexChange,
  findings = NO_FINDINGS,
  colourblind = false,
  onBack,
  actions,
}: FileDiffScreenProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const insets = useSafeAreaInsets();
  // The pane this screen fills, which on an unfolded Duo is one half of the window.
  const [pane, setPane] = useState({ width: 0, height: 0 });
  const { layout, viewport, pageWidth } = pagerGeometry(pane, insets);
  const palette = useMemo(() => diffPalette(colours, colourblind), [colours, colourblind]);
  const pager = useRef<FlatList<DiffFileInput>>(null);
  const current = useRef<FilePageHandle>(null);
  const shown = useRef(index);
  const file = files[index];

  useLandscapeWhileOpen();
  useReflow(pager, layout, pageWidth, index);

  // A page change from outside (the pill, the edge tab, the caller) scrolls the pager to it.
  useEffect(() => {
    if (shown.current === index || files[index] === undefined) return;
    shown.current = index;
    scrollDiff(pager.current, index, { animated: true });
  }, [index, files]);

  const go = useCallback(
    (to: number) => {
      if (files[to] !== undefined) onIndexChange(to);
    },
    [files, onIndexChange]
  );

  const settle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const page = pageAt(event.nativeEvent.contentOffset.x, pageWidth, files.length);

    shown.current = page;

    if (page !== index) onIndexChange(page);
  };

  const bottomInset =
    layout === "split" ? viewport.bottom + 12 : Math.max(PAGER_CLEARANCE, viewport.bottom + 72);

  const render = useCallback<ListRenderItem<DiffFileInput>>(
    ({ item, index: at }) => (
      <FilePage
        ref={at === index ? current : undefined}
        file={item}
        findings={findings}
        palette={palette}
        layout={layout}
        width={pageWidth}
        bottomInset={bottomInset}
        actions={actions}
      />
    ),
    [index, findings, palette, layout, pageWidth, bottomInset, actions]
  );

  const measure = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;

    setPane((was) => (was.width === width && was.height === height ? was : { width, height }));
  };

  if (file === undefined || pane.width === 0)
    return <View style={styles.screen} onLayout={measure} />;

  return (
    // The ground is full bleed; the content, its absolute controls included, keeps clear of the
    // safe area on the top and both sides.
    <View onLayout={measure} style={styles.screen}>
      <View
        style={[
          styles.content,
          { marginTop: viewport.top, marginLeft: viewport.left, marginRight: viewport.right },
        ]}
      >
        {layout === "split" ? (
          <LandscapeHeader
            file={file}
            index={index}
            count={files.length}
            findings={findings}
            onBack={onBack}
          />
        ) : (
          <>
            <PortraitHeader
              file={file}
              index={index}
              count={files.length}
              onBack={onBack}
              onStep={(direction) => current.current?.step(direction)}
            />
            <Progress files={files} index={index} />
          </>
        )}
        <FlatList
          // A new layout rebuilds the pages; a new width only moves the pager (useReflow).
          key={layout}
          ref={pager}
          data={files}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          keyExtractor={(f) => f.diff.name}
          renderItem={render}
          extraData={render}
          initialScrollIndex={index}
          getItemLayout={(_, at) => ({ length: pageWidth, offset: pageWidth * at, index: at })}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={1}
          onMomentumScrollEnd={settle}
        />
        {layout === "unified" && files[index + 1] !== undefined ? (
          <EdgeTab onPress={() => go(index + 1)} />
        ) : null}
        {layout === "unified" ? (
          <View style={[styles.foot, { paddingBottom: Math.max(viewport.bottom, 12) }]}>
            <Fade colour={colours.ground} />
            <FilePager files={files} index={index} onGo={go} />
          </View>
        ) : null}
      </View>
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  screen: { flex: 1, backgroundColor: colours.ground },
  content: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 4,
    paddingBottom: 10,
    paddingHorizontal: 16,
  },
  titles: { flex: 1, minWidth: 0, gap: 1 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: {
    ...mobileType.index,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "500",
    color: colours.textStrong,
    flexShrink: 1,
  },
  subtitle: { ...mobileType.index, color: colours.textSubtle },
  wideHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 14,
    paddingBottom: 10,
  },
  widePath: {
    ...mobileType.index,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "500",
    color: colours.textStrong,
    flexShrink: 1,
  },
  spacer: { flex: 1 },
  fileOf: { ...mobileType.index, color: colours.textSubtle, textTransform: "uppercase" },
  foot: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: 28,
    paddingHorizontal: 12,
  },
}));
