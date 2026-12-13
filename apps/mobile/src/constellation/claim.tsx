/**
 * A claim the lead handed to the user (Paper C2, B2): its question, Accept and Send back.
 * On the rail either opens a one-line reply; sending it records the verdict and tells the lead
 * (Q27).
 */
import { mobileFont, mobileType } from "@polaris/ui/tokens";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { haptics } from "../motion/index.ts";
import { InstrumentSheet } from "../sheet/index.tsx";
import { themedStyles, useTheme } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { type ClaimCheck, type ClaimDetail, claimDetail } from "./claimSheet.ts";
import type { Check, ConstellationSource, HandedClaim } from "./model.ts";
import { Kicker, SheetHead } from "./stats/parts.tsx";
import type { Unsent } from "./unsent.ts";
import type { Verdicts } from "./useVerdicts.ts";
import type { Verdict } from "./verdict.ts";
import {
  type VerdictHandlers,
  VerdictView,
  verdictHandlers,
  verdictViewOf,
} from "./verdictView.ts";

export type SendVerdict = (verdict: Verdict, reply: string) => void;

const PLACEHOLDER: Readonly<Record<Verdict, string>> = {
  accept: "Your answer for the lead",
  "send-back": "What should change?",
};

const MARK: Readonly<Record<Check["result"], string>> = { passed: "✓", failed: "✗", reported: "·" };

export const Checks = ({ head, checks }: Pick<HandedClaim, "head" | "checks">) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <View style={styles.checks}>
      <Text style={styles.sha}>{head}</Text>
      {checks.map((check) => (
        <Text
          key={check.label}
          style={[
            styles.meta,
            check.result === "passed" && { color: colours.acceptedText },
            check.result === "failed" && { color: colours.failedText },
          ]}
        >
          {MARK[check.result]} <Text style={styles.meta}>{check.label}</Text>
        </Text>
      ))}
    </View>
  );
};

const Choose = ({ onChoose }: { readonly onChoose: VerdictHandlers["choose"] }) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <View style={styles.buttons}>
      <Pressable
        accessibilityRole="button"
        style={[styles.button, styles.primary]}
        onPress={() => onChoose("accept")}
      >
        <Text style={[styles.label, { color: colours.ground }]}>Accept…</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        style={[styles.button, styles.secondary]}
        onPress={() => onChoose("send-back")}
      >
        <Text style={[styles.label, { color: colours.textDefault }]}>Send back…</Text>
      </Pressable>
    </View>
  );
};

type ReplyView = ReturnType<typeof VerdictView.Reply>;

const Reply = ({ view, on }: { readonly view: ReplyView; readonly on: VerdictHandlers }) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const send = () => on.send(view.verdict, view.text);

  return (
    <View style={styles.reply}>
      <View style={styles.field}>
        <TextInput
          style={styles.input}
          value={view.text}
          onChangeText={on.draft}
          placeholder={PLACEHOLDER[view.verdict]}
          placeholderTextColor={colours.textFaint}
          autoFocus={view.fresh}
          editable={view.editable}
          returnKeyType="send"
          submitBehavior="blurAndSubmit"
          onSubmitEditing={() => view.ready && send()}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={view.label}
          disabled={!view.ready}
          style={[styles.send, view.ready ? styles.primary : styles.sendOff]}
          onPress={send}
        >
          {view.sending ? (
            <ActivityIndicator size="small" color={colours.ground} />
          ) : (
            <Text
              style={[styles.label, { color: view.ready ? colours.ground : colours.textFaint }]}
            >
              {view.label}
            </Text>
          )}
        </Pressable>
      </View>
      <View style={styles.replyFoot}>
        <Text style={[styles.caption, view.failed && { color: colours.failedText }]}>
          {view.line}
        </Text>
        {view.cancellable ? (
          <Pressable accessibilityRole="button" onPress={on.cancel} hitSlop={8}>
            <Text style={styles.caption}>Cancel</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
};

/**
 * The claim's verdict on the rail and the Duo pane: choose, answer, then its delivery, from the
 * one `verdictViewOf`. Reviewing shows nothing here; each surface says it its own way.
 */
export const HandedClaimActions = ({
  claim,
  view,
  on,
  bare = false,
}: {
  readonly claim: HandedClaim | null;
  readonly view: VerdictView;
  readonly on: VerdictHandlers;
  /** Only the verdict: the caller shows the claim's checks and question itself. */
  readonly bare?: boolean;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <View style={styles.claim}>
      {claim === null || bare ? null : <Checks head={claim.head} checks={claim.checks} />}
      {claim?.question == null || bare ? null : (
        <Text style={styles.question}>
          <Text style={{ color: colours.needsYouText }}>Asks · </Text>
          {claim.question}
        </Text>
      )}
      {VerdictView.$match(view, {
        Reviewing: () => null,
        Choose: () => <Choose onChoose={on.choose} />,
        Reply: (reply) => <Reply view={reply} on={on} />,
        Delivered: ({ line }) => (
          <Text style={[styles.caption, { color: colours.acceptedText }]}>{line}</Text>
        ),
      })}
    </View>
  );
};

const CheckGlyph = ({ result }: { readonly result: Check["result"] }) => {
  const { colours } = useTheme();

  if (result === "reported")
    return <Text style={{ color: colours.textSubtle, width: 12 }}>{MARK.reported}</Text>;

  return (
    <Svg width={12} height={12} viewBox="0 0 12 12">
      <Path
        d={result === "passed" ? "M2 6.5l2.5 2.5L10 3" : "M3 3l6 6M9 3l-6 6"}
        fill="none"
        stroke={result === "passed" ? colours.diffAddedText : colours.failedText}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
};

const CheckWell = ({ checks }: { readonly checks: ReadonlyArray<ClaimCheck> }) => {
  const styles = useSheetStyles();

  if (checks.length === 0) return null;

  return (
    <View style={styles.checks}>
      {checks.map((check, i) => (
        <View key={check.label} style={[styles.check, i > 0 && styles.ruled]}>
          <CheckGlyph result={check.result} />
          <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.checkLabel}>
            {check.label}
          </Text>
          {check.detail === null ? null : <Text style={styles.detail}>{check.detail}</Text>}
        </View>
      ))}
    </View>
  );
};

const HeadLine = ({
  detail,
  onOpenDiff,
}: {
  readonly detail: ClaimDetail;
  readonly onOpenDiff: (() => void) | undefined;
}) => {
  const styles = useSheetStyles();

  return (
    <View style={styles.headLine}>
      <View style={styles.headText}>
        <Text style={styles.sha}>head {detail.head}</Text>
        <Text numberOfLines={1} ellipsizeMode="middle" style={styles.branch}>
          {detail.branch}
        </Text>
      </View>
      {onOpenDiff === undefined ? null : (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onOpenDiff}>
          <Text style={styles.link}>Open diff ›</Text>
        </Pressable>
      )}
    </View>
  );
};

const VerdictButtons = ({
  acceptSends,
  onSendBack,
  onAccept,
}: {
  readonly acceptSends: boolean;
  readonly onSendBack: () => void;
  readonly onAccept: () => void;
}) => {
  const styles = useSheetStyles();

  return (
    <View style={styles.verdicts}>
      <Pressable
        accessibilityRole="button"
        onPress={onSendBack}
        style={({ pressed }) => [styles.big, styles.bigSecondary, pressed && styles.pressed]}
      >
        <Text style={[styles.bigLabel, styles.bigSecondaryLabel]}>Send back…</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={onAccept}
        style={({ pressed }) => [styles.big, styles.bigPrimary, pressed && styles.pressed]}
      >
        <Text style={[styles.bigLabel, styles.bigPrimaryLabel]}>
          {acceptSends ? "Accept" : "Accept…"}
        </Text>
      </Pressable>
    </View>
  );
};

const Foot = ({
  detail,
  verdicts,
  unsent,
  onUnsent,
}: {
  readonly detail: ClaimDetail;
  readonly verdicts: Verdicts;
  readonly unsent: Unsent | null;
  readonly onUnsent: (next: Unsent) => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  // The attempt the sheet shows: its verdict stays here after the claim leaves the user.
  const delivery = verdicts.find(detail.row, detail.attemptId);
  const send = verdicts.send(detail.row);
  const view = verdictViewOf({ claim: detail.row.handed, delivery, unsent, acceptSends: true });

  const on = verdictHandlers({
    view,
    unsent,
    onUnsent,
    onVerdict: (verdict, reply) => {
      if (verdict === "accept") haptics.approve();
      else haptics.send();
      send(verdict, reply);
    },
    onCancel: () => verdicts.cancel(detail.row),
  });

  return VerdictView.$match(view, {
    Reviewing: () => <Text style={styles.caption}>The lead is reviewing this claim.</Text>,
    Delivered: ({ line }) => (
      <Text style={[styles.caption, { color: colours.acceptedText }]}>{line}</Text>
    ),
    Choose: ({ acceptSends }) => (
      <VerdictButtons
        acceptSends={acceptSends}
        onSendBack={() => on.choose("send-back")}
        onAccept={() => on.choose("accept")}
      />
    ),
    Reply: (reply) => <Reply view={reply} on={on} />,
  });
};

export interface ClaimSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly taskId: string | null;
  readonly source: ConstellationSource;
  /** The screen's `useVerdicts`, so the sheet and the rail share one outbox. */
  readonly verdicts: Verdicts;
  readonly now: number;
  /** Opens the claim's diff; the link shows only when given. */
  readonly onOpenDiff?: () => void;
  /** The task as the star chart labels it ("B3"); its plan id otherwise. */
  readonly label?: string | undefined;
  /** The claim's kept choice and answer, shared with the All tasks rail and the Duo pane. */
  readonly unsent: Unsent | null;
  readonly onUnsent: (next: Unsent) => void;
}

/** The grabber row, the frame's top padding and the gap above the body (as MX-T's sheet). */
const SHEET_CHROME = 8 + 9 + 10;

/** A first guess at the claim's height, before it has laid out. */
const FIT_ESTIMATE = 420;

/**
 * The claim sheet (Paper MX-AA): the claim, its checks and head. Accept fires the success haptic
 * and tells the lead at once; Send back asks for the reason first.
 */
export const ClaimSheet = ({
  open,
  onClose,
  taskId,
  source,
  verdicts,
  now,
  onOpenDiff,
  label,
  unsent,
  onUnsent,
}: ClaimSheetProps) => {
  const styles = useSheetStyles();
  const { colours } = useTheme();
  const insets = useSafeAreaInsets();
  const [height, setHeight] = useState(FIT_ESTIMATE);

  const detail = useMemo(
    () => (taskId === null ? null : claimDetail(source, taskId, now)),
    [source, taskId, now]
  );

  // Sized to the claim as MX-AA draws it; a long one, or the reason field, can still go large.
  const fit = height + SHEET_CHROME + Math.max(insets.bottom, 16);

  return (
    <InstrumentSheet open={open && detail !== null} onClose={onClose} detents={[fit, "large"]}>
      {detail === null ? null : (
        <View
          style={styles.body}
          onLayout={({ nativeEvent }) => setHeight(Math.ceil(nativeEvent.layout.height))}
        >
          <SheetHead onClose={onClose}>
            <Kicker
              text={`Claim · ${label ?? detail.taskId} · attempt ${detail.attempt}`}
              dot={detail.row.handed === null ? colours.textFaint : colours.needsYou}
            />
            <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.title}>
              {detail.title}
            </Text>
          </SheetHead>
          {detail.summary === "" ? null : (
            <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.summary}>
              {detail.summary}
            </Text>
          )}
          <CheckWell checks={detail.checks} />
          <HeadLine detail={detail} onOpenDiff={onOpenDiff} />
          <Foot
            key={detail.row.handed?.attemptId ?? detail.taskId}
            detail={detail}
            verdicts={verdicts}
            unsent={unsent}
            onUnsent={onUnsent}
          />
        </View>
      )}
    </InstrumentSheet>
  );
};

const useSheetStyles = themedStyles((colours) => ({
  body: { gap: 14, paddingHorizontal: 6, paddingBottom: 8 },
  title: {
    fontFamily: mobileType.title.fontFamily,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "600",
    color: colours.textStrong,
  },
  summary: { ...mobileType.callout, lineHeight: 22, color: colours.textDefault },
  checks: {
    borderRadius: 16,
    borderWidth: 1,
    backgroundColor: colours.well,
    borderColor: colours.hairline,
  },
  check: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  ruled: { borderTopWidth: 1, borderTopColor: colours.hairline },
  checkLabel: {
    flex: 1,
    fontFamily: mobileFont.mono,
    fontSize: 12,
    lineHeight: 17,
    color: colours.textDefault,
  },
  detail: { fontFamily: mobileFont.mono, fontSize: 11, lineHeight: 16, color: colours.textFaint },
  headLine: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 2 },
  headText: { flex: 1, minWidth: 0 },
  sha: { fontFamily: mobileFont.mono, fontSize: 12, lineHeight: 17, color: colours.textDefault },
  branch: { fontFamily: mobileFont.mono, fontSize: 11, lineHeight: 16, color: colours.textFaint },
  link: { ...mobileType.subhead, fontWeight: "500", color: colours.textDefault },
  verdicts: { flexDirection: "row", gap: 10 },
  big: { flex: 1, height: 50, borderRadius: 25, alignItems: "center", justifyContent: "center" },
  bigSecondary: { backgroundColor: colours.raised, borderWidth: 1, borderColor: colours.hairline },
  bigPrimary: { backgroundColor: colours.textStrong },
  bigLabel: {
    fontFamily: mobileType.label.fontFamily,
    fontSize: 16,
    lineHeight: 21,
    fontWeight: "600",
  },
  bigSecondaryLabel: { color: colours.textDefault },
  bigPrimaryLabel: { color: colours.ground },
  pressed: { transform: [{ scale: 0.97 }] },
}));

const useStyles = themedStyles((colours) => ({
  claim: { gap: 6 },
  checks: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  sha: { ...mobileType.index, color: colours.textSubtle },
  meta: { ...mobileType.footnote, color: colours.textSubtle },
  question: { ...mobileType.callout, color: colours.textDefault },
  buttons: { flexDirection: "row", gap: 8, paddingTop: 4 },
  button: { height: 36, borderRadius: 999, justifyContent: "center", paddingHorizontal: 18 },
  primary: { backgroundColor: colours.textStrong },
  secondary: { borderWidth: 1, borderColor: colours.hairline },
  label: { ...mobileType.label },
  caption: {
    fontFamily: mobileType.footnote.fontFamily,
    fontSize: 12,
    lineHeight: 16,
    color: colours.textSubtle,
  },
  reply: { gap: 6, paddingTop: 4 },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colours.well,
    borderColor: colours.hairline,
    borderWidth: 1,
    borderRadius: 18,
    paddingLeft: 14,
    paddingRight: 4,
    height: 44,
  },
  input: { ...mobileType.callout, flex: 1, color: colours.textStrong },
  send: {
    height: 34,
    borderRadius: 999,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 14,
    minWidth: 72,
  },
  sendOff: { backgroundColor: colours.raised },
  replyFoot: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
}));
