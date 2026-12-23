/**
 * The unfolded Duo's second half for an agent session (Paper D6): "From turn 24 · Edited
 * serve.ts", the file's diff with its finding inline and "Ask {harness} to fix", then "Also in
 * turn 24". It follows what the first half focuses; it is never a second app.
 */
import {
  type Command,
  harnessEntry,
  type RiskFinding,
  type VerdictReason,
} from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { counted, grouped } from "../home/model/format.ts";
import { askToFixCommand, flaggedCode, verdictCommand } from "../review/actions.ts";
import { DiffList } from "../review/DiffList.tsx";
import { type DiffRow, fileLines } from "../review/diffRows.ts";
import type { FindingActions } from "../review/FindingCard.tsx";
import { diffPalette } from "../review/palette.ts";
import { SeverityGlyph, severityLabel, severityText } from "../review/severity.tsx";
import { reviewSlot } from "../review/submissions.ts";
import { useReviewSubmissions } from "../review/useSubmissions.ts";
import { shownConnection } from "../constellation/feed.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useHost, useLiveHost } from "../runtime/hosts.tsx";
import { useAfter } from "../runtime/useAfter.ts";
import { themedStyles, useTheme } from "../theme/index.ts";
import type { ThreadFocus } from "../thread/Row.tsx";
import { contextOf, type OtherFile, type TurnContext } from "./context.ts";
import { ContextGate } from "./ContextGate.tsx";
import type { ContextShownInput } from "./contextShown.ts";
import { contextRows, summaryOf, type TurnFiles } from "./contextRows.ts";
import { useSessionContext, useTurnFiles } from "./useSessionContext.ts";
import { SectionHeader } from "../typography/SectionHeader.tsx";

export interface ContextPaneProps {
  readonly hostId: string;
  readonly sessionId: string;
  readonly focus: ThreadFocus | null;
  readonly onFocus: (focus: ThreadFocus) => void;
  /** The row the second half is showing, so the first half can mark it. */
  readonly onShown: (focusKey: string) => void;
  readonly onOpenReview: (turnId: string) => void;
}

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const Header = ({
  context,
  onOpenReview,
}: {
  readonly context: TurnContext;
  readonly onOpenReview: () => void;
}) => {
  const styles = useStyles();

  return (
    <View style={styles.header}>
      <View style={styles.fromLine}>
        <View style={styles.star} />
        <Text style={styles.from}>From turn {grouped(context.turnNumber)}</Text>
        {context.working ? null : (
          <Pressable onPress={onOpenReview} accessibilityRole="link" hitSlop={8}>
            <Text style={styles.open}>Open review</Text>
          </Pressable>
        )}
      </View>
      <Text style={styles.label} numberOfLines={2} ellipsizeMode="middle">
        {context.label}
      </Text>
    </View>
  );
};

/** The "also" rows shown before the rest fold into "N more files", so the diff keeps the pane. */
const ALSO_LIMIT = 4;

const Also = ({
  context,
  files,
  onPick,
  onMore,
}: {
  readonly context: TurnContext;
  readonly files: TurnFiles;
  readonly onPick: (file: OtherFile) => void;
  readonly onMore: () => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();

  if (context.also.length === 0) return null;
  const counts = files.kind === "ready" ? files.files : [];

  return (
    <View style={styles.also}>
      <SectionHeader style={styles.alsoTitle}>Also in turn {context.turnNumber}</SectionHeader>
      {context.also.slice(0, ALSO_LIMIT).map((file) => {
        const diff = counts.find((f) => f.diff.name === file.path);

        return (
          <Pressable
            key={file.path}
            style={styles.alsoRow}
            onPress={() => onPick(file)}
            accessibilityRole="button"
          >
            <Text style={styles.alsoPath} numberOfLines={1} ellipsizeMode="middle">
              {basename(file.path)}
            </Text>
            {diff === undefined ? null : (
              <>
                <Text style={styles.added}>+{grouped(diff.added)}</Text>
                <Text style={styles.removed}>−{grouped(diff.removed)}</Text>
              </>
            )}
            {file.severity === null ? null : (
              <View style={styles.alsoSeverity}>
                <SeverityGlyph severity={file.severity} size={8} />
                <Text
                  style={[styles.alsoSeverityText, { color: severityText(colours, file.severity) }]}
                >
                  {severityLabel[file.severity]}
                </Text>
              </View>
            )}
          </Pressable>
        );
      })}
      {context.also.length > ALSO_LIMIT ? (
        <Pressable style={styles.alsoRow} onPress={onMore} accessibilityRole="link">
          <Text style={styles.alsoMore}>
            {counted(context.also.length - ALSO_LIMIT, "more file")} · Open review
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
};

const NOTHING = new Set<string>();

const noSubscribe = () => () => undefined;

/** The Host's Connection State, a brief reconnect kept quiet; null connection reads connected. */
const useShownConnection = (connection: HostConnection | null) => {
  const state = useSyncExternalStore(
    connection?.subscribe ?? noSubscribe,
    () => connection?.status().state ?? "connected"
  );

  return shownConnection(state, useAfter(state !== "connected"));
};

export const ContextPane = ({
  hostId,
  sessionId,
  focus,
  onFocus,
  onShown,
  onOpenReview,
}: ContextPaneProps) => {
  const connection = useHost(hostId);
  const data = useSessionContext(connection, sessionId);
  const connected = useShownConnection(connection);
  const turns = data.fold?.turns ?? [];
  const submissions = useReviewSubmissions(hostId, useLiveHost(connection));
  const [failure, setFailure] = useState<string | null>(null);

  const turn = useMemo(() => {
    const context0 = contextOf(turns, data.findings, focus);

    return turns.find((e) => e.turn.id === context0?.turnId)?.turn ?? null;
  }, [turns, data.findings, focus]);

  const files = useTurnFiles(data.live, data.fold?.session.cwd ?? null, data.workspacePath, turn);
  const summary = summaryOf(files);
  const findings = summary?.findings ?? data.findings;
  const context = useMemo(() => contextOf(turns, findings, focus), [turns, findings, focus]);
  const path = context?.path ?? null;
  const shownKey = context?.focusKey ?? null;

  useEffect(() => {
    if (shownKey !== null) onShown(shownKey);
  }, [shownKey, onShown]);

  const rows = useMemo(() => contextRows(files, findings, path), [files, findings, path]);

  const harness = data.fold?.session.harness ?? null;

  const { submit, state, version } = submissions;

  const actions = useMemo<FindingActions>(() => {
    const send = (slot: string, payload: string, build: (itemId: string) => Command) => {
      setFailure(null);
      void submit(slot, payload, build).then(setFailure);
    };

    return {
      harnessName: harness === null ? "the agent" : (harnessEntry(harness)?.name ?? harness),
      askToFix: (finding: RiskFinding) => {
        const lines = files.kind === "ready" ? fileLines(files.files, finding.path) : [];
        const code = flaggedCode(finding, lines);

        send(reviewSlot.fix(sessionId, finding.id), code, (commentId) =>
          askToFixCommand(sessionId, finding, code, commentId)
        );
      },
      verdict: (finding: RiskFinding, reason: VerdictReason | null) => {
        if (summary === null) return;
        send(
          reviewSlot.verdict(summary.id, finding.id),
          reason === null ? "up" : `down:${reason}`,
          (verdictId) => verdictCommand(summary.id, finding, reason, verdictId)
        );
      },
      sent: new Set(
        findings
          .filter((f) => state(reviewSlot.fix(sessionId, f.id))?.kind === "sent")
          .map((f) => f.id)
      ),
    };
    // `version` re-reads `state` as submissions move.
  }, [files, findings, harness, sessionId, state, submit, summary, version]);

  const pick = useCallback(
    (file: OtherFile) => {
      if (context === null) return;
      onFocus({
        key: `${context.turnId}:file:${file.path}`,
        turnId: context.turnId,
        kind: "step",
        label: `Edited ${basename(file.path)}`,
        paths: [file.path],
      });
    },
    [context, onFocus]
  );

  return (
    <ContextView
      folded={data.fold !== null}
      connection={connected}
      hostName={connection?.name ?? null}
      context={context}
      files={files}
      rows={rows}
      failure={failure}
      actions={actions}
      onOpenReview={onOpenReview}
      onPick={pick}
    />
  );
};

export interface ContextViewProps extends ContextShownInput {
  readonly files: TurnFiles;
  readonly rows: ReadonlyArray<DiffRow>;
  readonly failure: string | null;
  readonly actions: FindingActions;
  readonly onOpenReview: (turnId: string) => void;
  readonly onPick: (file: OtherFile) => void;
}

/** The pane as drawn from its data: the data boundary the dev gallery feeds worst cases through. */
export const ContextView = ({
  folded,
  connection,
  hostName,
  context: focused,
  ...pane
}: ContextViewProps) => (
  <ContextGate
    folded={folded}
    connection={connection}
    hostName={hostName}
    context={focused}
    pane={(context) => <Focused {...pane} context={context} />}
  />
);

const Focused = ({
  context,
  files,
  rows,
  failure,
  actions,
  onOpenReview,
  onPick,
}: Omit<ContextViewProps, keyof ContextShownInput> & { readonly context: TurnContext }) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const palette = useMemo(() => diffPalette(colours, false), [colours]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(NOTHING);

  return (
    <View style={styles.pane}>
      <Header context={context} onOpenReview={() => onOpenReview(context.turnId)} />
      {failure === null ? null : <Text style={styles.failure}>{failure}</Text>}
      <View style={styles.diff}>
        <DiffList
          rows={rows}
          palette={palette}
          expanded={context.finding === null ? opened : new Set([...opened, context.finding.id])}
          actions={actions}
          onToggleFile={() => undefined}
          onToggleFinding={(id) =>
            setOpened((o) => {
              const next = new Set(o);

              if (!next.delete(id)) next.add(id);

              return next;
            })
          }
          bottomInset={12}
        />
      </View>
      <Also
        context={context}
        files={files}
        onPick={onPick}
        onMore={() => onOpenReview(context.turnId)}
      />
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  pane: {
    flex: 1,
    backgroundColor: colours.panel,
    borderLeftWidth: 1,
    borderLeftColor: colours.hairline,
  },
  header: { gap: 2, minHeight: 56, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 6 },
  fromLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  star: { width: 3, height: 3, backgroundColor: colours.starlight, marginRight: 6 },
  from: { ...mobileType.footnote, color: colours.textSubtle, flex: 1 },
  label: { ...mobileType.footnote, fontWeight: "500", color: colours.textStrong },
  open: { ...mobileType.footnote, color: colours.textSubtle },
  diff: { flex: 1, paddingHorizontal: 12 },
  failure: { ...mobileType.footnote, color: colours.failedText, paddingHorizontal: 20 },
  also: {
    marginHorizontal: 20,
    marginBottom: 24,
    paddingTop: 12,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.well,
  },
  alsoTitle: { paddingBottom: 8 },
  alsoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: 38,
    borderTopWidth: 1,
    borderTopColor: colours.hairline,
  },
  alsoPath: { ...mobileType.command, fontSize: 13, color: colours.textDefault, flex: 1 },
  added: { ...mobileType.footnote, color: colours.diffAddedText, fontVariant: ["tabular-nums"] },
  removed: {
    ...mobileType.footnote,
    color: colours.diffRemovedText,
    fontVariant: ["tabular-nums"],
  },
  alsoMore: { ...mobileType.footnote, color: colours.textSubtle },
  alsoSeverity: { flexDirection: "row", alignItems: "center", gap: 5, minWidth: 62 },
  alsoSeverityText: { ...mobileType.footnote },
}));
