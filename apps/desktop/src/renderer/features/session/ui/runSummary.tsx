// Portions adapted from primer/octicons@3373ca66d742139a82ba6cac8e25bde287b79c15 (MIT): the GitHub mark.
/**
 * A tool run's summary (`model/gitClauses.ts`): its words, and the PR a `gh pr create` opened as
 * the one link. The row's toggle sits under the text; the link sits above it, so a click on the
 * link opens the PR in the browser and leaves the run as it was.
 */
import { cn } from "@polaris/ui";
import type { MouseEvent, ReactNode } from "react";
import { polaris } from "../../bridge.ts";
import { prLabel, type RunSummary, type SummaryPart } from "../model/gitClauses.ts";

const LINK =
  "text-text-strong decoration-text-faint hover:decoration-text-subtle focus-visible:outline-starlight pointer-events-auto relative z-10 inline-flex items-center gap-1 rounded-[2px] underline underline-offset-2 focus-visible:outline-2";

/** GitHub's mark (Octicons `mark-github`), in the text's colour. */
export const GitHubMark = ({ size = 12 }: { readonly size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
    <path
      fill="currentColor"
      d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"
    />
  </svg>
);

const PrLink = ({ pr }: { readonly pr: Extract<SummaryPart, { kind: "pr" }> }) => {
  const open = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void polaris().request("shell.openExternal", { url: pr.url });
  };

  return (
    <a href={pr.url} title={pr.url} onClick={open} className={LINK} data-testid="pr-link">
      <GitHubMark />
      {prLabel(pr)}
    </a>
  );
};

/** The summary's parts in one truncating line; only a PR link takes the pointer. */
export const SummaryLine = ({
  summary,
  className,
}: {
  readonly summary: RunSummary;
  readonly className?: string;
}) => (
  <span className={cn("pointer-events-none min-w-0 truncate", className)}>
    {summary.map((part, i): ReactNode =>
      part.kind === "text" ? part.text : <PrLink key={`${part.url}:${i}`} pr={part} />
    )}
  </span>
);
