import { FeedbackId } from "@polaris/feedback";
import { Column, Hr, Img, Link, Row, Section, Text } from "react-email";
import type {
  DigestIssueRow,
  DigestQuotedItem,
  WeeklyDigestData,
} from "../app/api/feedback/digest/_lib/aggregate";
import { site } from "../components/links";
import { EmailButton, EmailShell, EmailText, EmailTitle } from "./_components";

const monoFont = 'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace';

export type FeedbackDigestEmailProps = {
  readonly digest: WeeklyDigestData;
  readonly summary: string;
};

export function feedbackDigestSubject(weekOfLabel: string): string {
  return `Polaris Feedback — Week of ${weekOfLabel}`;
}

function formatChannel(channel: "stable" | "nightly"): string {
  return channel === "nightly" ? "Nightly" : "Stable";
}

function formatReportCount(issue: DigestIssueRow): string {
  const unit = issue.reportCount === 1 ? "report" : "reports";

  return issue.filedThisWeek
    ? `${issue.reportCount} ${unit}`
    : `${issue.reportCount} ${unit} (+1 on existing)`;
}

function DigestHeader() {
  return (
    <Row>
      <Column className="w-[32px] align-middle">
        <Img
          src={`${site.origin}/email/polaris-mark.png`}
          width="24"
          height="24"
          alt="Polaris"
          className="my-0 block"
        />
      </Column>
      <Column className="align-middle">
        <Text
          className="m-0 text-[11px] leading-[16px] font-medium tracking-[0.06em] text-[#2f5fc4] uppercase"
          style={{ fontFamily: monoFont }}
        >
          POLARIS · WEEKLY FEEDBACK DIGEST
        </Text>
      </Column>
    </Row>
  );
}

function StatTile({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <Column className="w-1/4 px-[4px] align-top">
      <Section className="rounded-[8px] border border-solid border-[#ededef] bg-[#f6f7f9] px-[10px] py-[10px]">
        <Text
          className="m-0 text-[20px] leading-[24px] font-medium text-[#17181a]"
          style={{ fontFamily: monoFont, fontVariantNumeric: "tabular-nums" }}
        >
          {value}
        </Text>
        <Text className="mt-[4px] mb-0 text-[11px] leading-[15px] text-[#66686f]">{label}</Text>
      </Section>
    </Column>
  );
}

function QuotedSection({ items }: { readonly items: readonly DigestQuotedItem[] }) {
  if (items.length === 0) return null;

  return (
    <Section className="mt-[24px]">
      <Text
        className="mt-0 mb-[10px] text-[11px] leading-[16px] font-medium tracking-[0.06em] text-[#66686f] uppercase"
        style={{ fontFamily: monoFont }}
      >
        Praise and other
      </Text>
      {items.map((item) => (
        <Section
          key={item.id}
          className="mb-[10px] rounded-[8px] border border-solid border-[#ededef] bg-[#f6f7f9] px-[14px] py-[12px]"
        >
          <Text className="mt-0 mb-[8px] text-[14px] leading-[21px] text-[#333438]">
            &ldquo;{item.text}&rdquo;
          </Text>
          <Text
            className="m-0 text-[11px] leading-[16px] text-[#66686f]"
            style={{ fontFamily: monoFont }}
          >
            {`${item.kind} · ${item.version} ${formatChannel(item.channel)} · ${item.senderLabel} · `}
            <Link href={item.adminUrl} className="text-[#17181a] underline">
              record
            </Link>
          </Text>
        </Section>
      ))}
    </Section>
  );
}

function IssuesSection({ issues }: { readonly issues: readonly DigestIssueRow[] }) {
  if (issues.length === 0) return null;

  return (
    <Section className="mt-[24px]">
      <Text
        className="mt-0 mb-[10px] text-[11px] leading-[16px] font-medium tracking-[0.06em] text-[#66686f] uppercase"
        style={{ fontFamily: monoFont }}
      >
        Issues filed
      </Text>
      {issues.map((issue, index) => (
        <Section key={issue.issueId} className="m-0">
          {index > 0 ? (
            <Hr className="mx-0 my-[10px] w-full border border-solid border-[#ededef]" />
          ) : null}
          <Text className="m-0 text-[14px] leading-[20px] font-medium text-[#17181a]">
            <Link
              href={issue.issueUrl}
              className="text-[#17181a] underline"
              style={{ fontFamily: monoFont }}
            >
              {issue.issueId}
            </Link>{" "}
            {issue.title}
          </Text>
          <Text
            className="mt-[3px] mb-0 text-[11px] leading-[16px] text-[#66686f]"
            style={{ fontFamily: monoFont, fontVariantNumeric: "tabular-nums" }}
          >
            {`${issue.kind} · ${formatReportCount(issue)}`}
          </Text>
        </Section>
      ))}
    </Section>
  );
}

function DigestFooter() {
  return (
    <>
      <Text className="m-0 text-[12px] leading-[18px] text-[#66686f]">
        The summary above is written by Muse Ember 1.1 from the week&apos;s Feedback text over
        zero-data-retention routing with no training. Feedback records are kept for 180 days; opt-in
        diagnostics bundles are kept for 30 days.
      </Text>
      <Text className="mt-[8px] mb-0 text-[12px] leading-[18px] text-[#66686f]">
        Polaris by lux.dev · Sent from noreply@lux.dev
      </Text>
    </>
  );
}

/** Weekly Feedback digest email (DESIGN.md F5, ADR 0150); always light theme. */
export function FeedbackDigestEmail({ digest, summary }: FeedbackDigestEmailProps) {
  const { counts } = digest;

  return (
    <EmailShell
      preview={`Week of ${digest.weekOfLabel}: ${counts.feedback} Feedback, ${counts.issuesFiled} issues filed.`}
      header={<DigestHeader />}
      footer={<DigestFooter />}
    >
      <EmailTitle>Week of {digest.weekOfLabel}</EmailTitle>
      <EmailText>{summary}</EmailText>

      <Section className="mt-[20px] mb-[4px]">
        <Row className="-mx-[4px]">
          <StatTile label="Feedback" value={counts.feedback} />
          <StatTile label="Issues filed" value={counts.issuesFiled} />
          <StatTile label="Duplicates" value={counts.duplicates} />
          <StatTile label="Praise & other" value={counts.praiseAndOther} />
        </Row>
      </Section>

      <QuotedSection items={digest.praiseAndOther} />
      <IssuesSection issues={digest.issues} />

      <Section className="mt-[24px] mb-0">
        <EmailButton href={digest.adminUrl}>Open the feedback admin</EmailButton>
      </Section>
    </EmailShell>
  );
}

// Synthetic sample data for `bun run --cwd apps/site email:dev` preview.
const previewDigest: WeeklyDigestData = {
  weekStartIso: "2026-12-07T14:00:00.000Z",
  weekEndIso: "2026-12-14T14:00:00.000Z",
  weekOfLabel: "Dec 7, 2026",
  counts: { feedback: 7, issuesFiled: 3, duplicates: 2, praiseAndOther: 2 },
  praiseAndOther: [
    {
      id: FeedbackId.make("2026-12-11_00000000-0000-4000-8000-000000000001"),
      kind: "Praise",
      text: "Switching workspaces feels instant now, even with six sessions streaming at once.",
      version: "0.14.2",
      channel: "stable",
      senderLabel: "@alex-preview",
      receivedAt: "2026-12-11T16:12:00.000Z",
      adminUrl: `${site.origin}/telemetry/feedback/2026-12-11_00000000-0000-4000-8000-000000000001`,
    },
    {
      id: FeedbackId.make("2026-12-10_00000000-0000-4000-8000-000000000002"),
      kind: "Other",
      text: "Would love a short guide on connecting a Linux host over Tailscale.",
      version: "0.15.0-nightly.20261210",
      channel: "nightly",
      senderLabel: "anonymous",
      receivedAt: "2026-12-10T09:40:00.000Z",
      adminUrl: `${site.origin}/telemetry/feedback/2026-12-10_00000000-0000-4000-8000-000000000002`,
    },
  ],
  issues: [
    {
      issueId: "ENG-1042",
      issueUrl: "https://linear.app/luxdev/issue/ENG-1042",
      title: "Review diff loses scroll position after switching hosts",
      kind: "Bug",
      reportCount: 3,
      duplicateCount: 2,
      filedThisWeek: true,
    },
    {
      issueId: "ENG-1045",
      issueUrl: "https://linear.app/luxdev/issue/ENG-1045",
      title: "Daemon reconnect loops after waking from sleep on Linux",
      kind: "Crash",
      reportCount: 1,
      duplicateCount: 0,
      filedThisWeek: true,
    },
    {
      issueId: "ENG-1048",
      issueUrl: "https://linear.app/luxdev/issue/ENG-1048",
      title: "Show branch ahead/behind count in the workspace header",
      kind: "Request",
      reportCount: 1,
      duplicateCount: 0,
      filedThisWeek: true,
    },
  ],
  adminUrl: `${site.origin}/telemetry/feedback`,
};

export default function FeedbackDigestEmailPreview() {
  return (
    <FeedbackDigestEmail
      digest={previewDigest}
      summary="Seven Feedback notes arrived this week. Three reports pointed to Review diff scroll position resetting on host switch (ENG-1042), alongside a Linux sleep-wake crash and a workspace branch indicator request. Praise highlighted faster workspace switching under concurrent sessions."
    />
  );
}
