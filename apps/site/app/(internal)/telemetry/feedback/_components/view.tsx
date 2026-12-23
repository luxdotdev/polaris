/** One Feedback record for admins: what was said, from where, how triage read it, and its bundle. */
import { formatCrashSignature, type FeedbackRecord } from "@polaris/feedback";
import type { ReactNode } from "react";
import { devAdmin, SIGN_OUT_PATH } from "../../../../../lib/telemetry/adminSession";
import { fmtInt } from "../../_components/format";
import { Panel } from "../../_components/ui";
import type { BundleState } from "../_lib/record";

const STATUS: Record<FeedbackRecord["status"], string> = {
  received: "Received",
  classified: "Classified",
  filed: "Filed",
  "dropped-spam": "Dropped as spam",
  failed: "Triage failed",
};

/** UTC, since admins in different zones compare these with R2 keys and Linear. */
export const fmtUtc = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const fmtBytes = (bytes: number): string =>
  bytes < 1024 ? `${fmtInt(bytes)} B` : `${fmtInt(Math.ceil(bytes / 1024))} KB`;

function Fields({ rows }: { readonly rows: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="flex flex-col gap-1.5">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline gap-4">
          <dt className="text-caption text-text-subtle w-[120px] shrink-0">{label}</dt>
          <dd className="text-body text-text-default min-w-0 flex-1 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const Muted = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-body text-text-subtle">{children}</p>
);

/** Sender text without the controls that could reorder it to read as something else. */
const withoutBidi = (text: string): string => text.replaceAll(/\p{Bidi_Control}/gu, "").trim();

/** The login identifies the sender; the name is whatever they chose, so it never shares its row. */
function senderRows(sender: FeedbackRecord["sender"]): ReadonlyArray<readonly [string, string]> {
  if (sender.kind === "anonymous") return [["From", "Anonymous"]];

  return [
    ["From", `@${withoutBidi(sender.login)}`],
    ["Display name", withoutBidi(sender.name ?? "") || "None"],
    ["Email", withoutBidi(sender.email ?? "") || "None"],
  ];
}

function Message({ record }: { readonly record: FeedbackRecord }) {
  return (
    <Panel title="Feedback" caption={`Received ${fmtUtc(record.receivedAt)}`}>
      <p className="text-body text-text-strong break-words whitespace-pre-wrap">{record.text}</p>
      <Fields
        rows={[
          ["Status", STATUS[record.status]],
          ...senderRows(record.sender),
          [
            "Crash Signature",
            record.crashSignature === null ? "None" : formatCrashSignature(record.crashSignature),
          ],
          ["Kept until", fmtUtc(record.expiresAt)],
        ]}
      />
    </Panel>
  );
}

function Context({ context }: { readonly context: FeedbackRecord["context"] }) {
  return (
    <Panel title="Context">
      <Fields
        rows={[
          ["App version", context.appVersion],
          ["Channel", context.channel],
          ["Client", context.client],
          ["OS", `${context.os} · ${context.arch}`],
          ["Performance class", context.performanceClass],
          ["View", context.view],
        ]}
      />
    </Panel>
  );
}

function Classification({ record }: { readonly record: FeedbackRecord }) {
  const { classification, issueDraft } = record;

  if (classification === null)
    return (
      <Panel title="Classification">
        <Muted>Not classified yet.</Muted>
      </Panel>
    );

  return (
    <Panel title="Classification">
      <Fields
        rows={[
          ["Kind", classification.kind],
          ["Severity", classification.severity],
          ["Area", classification.area ?? "None"],
          ["Spam", classification.spam ? "Yes" : "No"],
          ...(classification.confidence === undefined
            ? []
            : [["Confidence", `${Math.round(classification.confidence * 100)}%`] as const]),
          ...(issueDraft === null ? [] : [["Issue title", issueDraft.title] as const]),
        ]}
      />
    </Panel>
  );
}

function Linear({ linear }: { readonly linear: FeedbackRecord["linear"] }) {
  if (linear === null)
    return (
      <Panel title="Linear">
        <Muted>No issue filed.</Muted>
      </Panel>
    );

  return (
    <Panel title="Linear">
      <Fields
        rows={[
          [
            "Issue",
            <a key="issue" className="text-text-strong underline" href={linear.issueUrl}>
              {linear.issueId}
            </a>,
          ],
          ["Duplicate of", linear.duplicateOf ?? "None"],
          ["Labels", linear.labels.length === 0 ? "None" : linear.labels.join(", ")],
          ["Filed", fmtUtc(linear.filedAt)],
        ]}
      />
    </Panel>
  );
}

function Bundle({ state, href }: { readonly state: BundleState; readonly href: string | null }) {
  if (state.kind === "none")
    return (
      <Panel title="Diagnostics bundle">
        <Muted>No diagnostics bundle was sent.</Muted>
      </Panel>
    );

  if (state.kind === "expired")
    return (
      <Panel title="Diagnostics bundle">
        <Muted>Expired {fmtUtc(state.expiredAt)}. Diagnostics bundles are kept for 30 days.</Muted>
      </Panel>
    );

  return (
    <Panel
      title="Diagnostics bundle"
      caption={`${fmtBytes(state.ref.byteLength)} · kept until ${fmtUtc(state.ref.expiresAt)}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        {href === null ? null : (
          <a
            className="rounded-control bg-primary text-label text-primary-foreground inline-flex h-8 items-center px-3"
            href={href}
            rel="noreferrer"
          >
            Download bundle
          </a>
        )}
        <span className="text-caption text-text-subtle">
          The link works for 5 minutes. Reload the page for a new one.
        </span>
      </div>
    </Panel>
  );
}

export function FeedbackView({
  record,
  bundle,
  bundleHref,
}: {
  readonly record: FeedbackRecord;
  readonly bundle: BundleState;
  readonly bundleHref: string | null;
}) {
  return (
    <div className="bg-ground text-body text-text-default min-h-screen font-sans">
      <div className="mx-auto flex max-w-[880px] flex-col gap-3 px-4 py-5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="text-title text-text-strong">Feedback</h1>
            <span className="border-hairline text-caption text-text-subtle rounded-full border px-2 py-0.5">
              Internal
            </span>
            <code className="text-caption text-text-subtle truncate">{record.id}</code>
          </div>
          {devAdmin(process.env) === null ? (
            <form action={SIGN_OUT_PATH} method="post">
              <button
                className="rounded-control text-label text-text-subtle hover:bg-fill-hover hover:text-text-default px-3 py-1.5"
                type="submit"
              >
                Sign out all sessions
              </button>
            </form>
          ) : null}
        </header>
        <main className="flex flex-col gap-2">
          <Message record={record} />
          <Linear linear={record.linear} />
          <Bundle state={bundle} href={bundleHref} />
          <div className="grid gap-2 md:grid-cols-2">
            <Context context={record.context} />
            <Classification record={record} />
          </div>
        </main>
      </div>
    </div>
  );
}
