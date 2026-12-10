/** A Host's last report in a sheet: what it sent or has queued, or where to see it instead. */
import { mobileType } from "@polaris/ui/tokens";
import { useEffect, useState } from "react";
import { ScrollView, Text } from "react-native";
import type { FollowedHostState } from "../../home/feed/useFollowedHosts.ts";
import { InstrumentSheet, SheetHeader, Well } from "../../sheet/index.tsx";
import { themedStyles } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { devLastReport, useDevTelemetry } from "./dev.ts";
import { LAST_REPORT_ELSEWHERE, reportHour, reportNote, reportText } from "./model.ts";
import { type LastReportResult, readLastReport } from "./source.ts";

export type Loaded = LastReportResult | { readonly kind: "loading" };

/** Reads `hostId`'s last report each time it is opened; null while closed. */
export const useLastReport = (
  hosts: ReadonlyArray<FollowedHostState>,
  hostId: string | null
): Loaded | null => {
  const dev = useDevTelemetry();

  const [loaded, setLoaded] = useState<{
    readonly hostId: string;
    readonly result: Loaded;
  } | null>(null);

  const connection = hosts.find((h) => h.connection.hostId === hostId)?.connection ?? null;

  useEffect(() => {
    if (hostId === null || dev !== null || connection === null) return;
    let current = true;
    void connection
      .run((client) => readLastReport(client))
      .catch((): LastReportResult => ({ kind: "failed" }))
      .then((result) => {
        if (current) setLoaded({ hostId, result });
      });

    return () => {
      current = false;
    };
  }, [hostId, dev, connection]);

  if (hostId === null) return null;

  if (dev !== null) return devLastReport();

  if (connection === null) return { kind: "failed" };

  return loaded?.hostId === hostId ? loaded.result : { kind: "loading" };
};

const bodyOf = (report: Loaded): string => {
  if (report.kind === "report") return reportText(report.report);

  if (report.kind === "none") return "No report yet.";

  if (report.kind === "elsewhere") return LAST_REPORT_ELSEWHERE;

  return report.kind === "loading" ? "Loading…" : "Couldn't read the last report.";
};

export const LastReportSheet = ({
  name,
  report,
  onClose,
}: {
  readonly name: string | null;
  readonly report: Loaded | null;
  readonly onClose: () => void;
}) => {
  const styles = useStyles();
  const open = report !== null && name !== null;

  return (
    <InstrumentSheet open={open} onClose={onClose}>
      {open ? (
        <>
          <SheetHeader
            title="Last report"
            subtitle={
              report.kind === "report" ? `${name} · ${reportHour(report.hour)}` : (name ?? "")
            }
            onClose={onClose}
          />
          <Well style={styles.well}>
            <ScrollView>
              <Text
                selectable
                style={report.kind === "report" ? styles.json : styles.note}
                maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
              >
                {bodyOf(report)}
              </Text>
            </ScrollView>
          </Well>
          {report.kind === "report" ? (
            <Text style={styles.foot} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
              {reportNote(report.sentAt)}
            </Text>
          ) : null}
        </>
      ) : null}
    </InstrumentSheet>
  );
};

const useStyles = themedStyles((colours) => ({
  well: { marginHorizontal: 16, maxHeight: 360 },
  json: { ...mobileType.index, color: colours.textDefault },
  note: { ...mobileType.callout, color: colours.textDefault },
  foot: { ...mobileType.footnote, color: colours.textSubtle, paddingHorizontal: 20, paddingTop: 8 },
}));
