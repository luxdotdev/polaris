/**
 * What Review holds, as places (ADR 0141): every pull request in its list, and the open Review's
 * files and Risk Findings. Read from Review's own stores, so listing them asks no Host or GitHub.
 */
import type { Severity } from "@polaris/protocol";
import type { OpenPull } from "../../../../shared/api.ts";
import { type PullListView, type PullRowView, repoOfRow } from "../../../../shared/github.ts";
import type { ReviewSubject } from "../../../routes/review.ts";
import { type FindingInfo, isShown } from "../../review/model/findings.ts";
import { SEVERITY_ORDER } from "../../review/model/marks.ts";
import { subjectKey } from "../../review/surface.ts";
import type { Place, PlaceContext } from "./index.ts";

/** Where a Review place goes: a pull request, or a file or finding of the open Review. */
export type ReviewTarget =
  | { readonly kind: "pull"; readonly pull: OpenPull; readonly author: string }
  | { readonly kind: "file"; readonly subject: ReviewSubject; readonly path: string }
  | {
      readonly kind: "finding";
      readonly subject: ReviewSubject;
      readonly findingId: string;
      readonly path: string;
      readonly line: number;
      /** Its last line: the diff scrolls there, where its reason shows. */
      readonly end: number;
      readonly side: "new" | "old";
      readonly severity: Severity;
      readonly reason: string;
    };

export interface ReviewPlace extends Place {
  readonly kind: "review";
  readonly target: ReviewTarget;
}

/** What Review holds now: its pull request list, and the open Review's files and findings. */
export interface HeldReview {
  readonly pulls: PullListView | null;
  readonly subject: ReviewSubject | null;
  readonly paths: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<FindingInfo>;
}

const base = {
  kind: "review",
  visible: (context: PlaceContext) => context.visibleViews.includes("review"),
  group: null,
} as const;

const pullPlace = (row: PullRowView): ReviewPlace => {
  const repo = repoOfRow(row);
  const author = row.author?.login ?? "";

  return {
    ...base,
    id: `review:pull:${row.id}`,
    name: row.title,
    aliases: [
      `#${row.number}`,
      `${repo.owner}/${repo.name}`,
      author,
      row.headRefName,
      "pull request",
    ].filter((a) => a !== ""),
    target: { kind: "pull", pull: { repo, number: row.number, pullId: row.id }, author },
  };
};

/** Every list's pull requests, each once: one can be both requested and reviewed. */
const pullPlaces = (list: PullListView | null): ReadonlyArray<ReviewPlace> => {
  if (list === null) return [];
  const rows = [...list.requested, ...list.mine, ...list.other, ...(list.reviewed ?? [])];

  return [...new Map(rows.map((row) => [row.id, row])).values()].map(pullPlace);
};

const filePlace = (subject: ReviewSubject, path: string): ReviewPlace => ({
  ...base,
  id: `review:file:${subjectKey(subject)}:${path}`,
  name: path.slice(path.lastIndexOf("/") + 1),
  aliases: [path],
  target: { kind: "file", subject, path },
});

const findingPlace = (subject: ReviewSubject, finding: FindingInfo): ReviewPlace => ({
  ...base,
  id: `review:finding:${subjectKey(subject)}:${finding.id}`,
  name: finding.title,
  aliases: [finding.path, finding.severity, "finding"],
  target: {
    kind: "finding",
    subject,
    findingId: finding.id,
    path: finding.path,
    line: finding.lines.start,
    end: finding.lines.end,
    side: finding.lines.side,
    severity: finding.severity,
    reason: finding.reason,
  },
});

/** Pull requests, then the open Review's findings (most severe first) and its files, each once. */
export const reviewPlaces = (held: HeldReview): ReadonlyArray<ReviewPlace> => {
  const { subject } = held;
  const pulls = pullPlaces(held.pulls);

  if (subject === null) return pulls;

  const findings = held.findings
    .filter(isShown)
    .toSorted((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  return [
    ...pulls,
    ...findings.map((finding) => findingPlace(subject, finding)),
    // A session's Turns can touch a file twice.
    ...[...new Set(held.paths)].map((path) => filePlace(subject, path)),
  ];
};
