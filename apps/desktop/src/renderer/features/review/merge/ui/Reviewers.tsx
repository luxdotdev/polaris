/**
 * The header's Reviewers control (DESIGN.md, Review → Reviewers): a quiet link with the
 * reviewers' initials, opening a popover to search people and teams, ask and stop asking,
 * and see who reviewed. Arrow keys move through the rows; ↵ asks or stops asking. In a
 * narrow toolbar it is an icon button, its label in the tooltip.
 */
import {
  Button,
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  UsersIcon,
} from "@polaris/ui";
import { Option } from "effect";
import { useState } from "react";
import type { PullRef } from "../../../../../shared/github.ts";
import type { ReviewersView, ReviewerView } from "../../../../../shared/githubActions.ts";
import { setPanelOpen, useOpenPanel } from "../data/panels.ts";
import {
  changeReviewer,
  dismissReviewerRefusal,
  useReviewerChange,
  useReviewerSearch,
} from "../data/reviewers.ts";
import {
  canAskAgain,
  peopleOf,
  REVIEW_STATE,
  ReviewersList,
  reviewersLabel,
  reviewersListOf,
} from "../model/reviewers.ts";
import { FIT_COLLAPSES, useToolbarCompact } from "../../ui/toolbarFit.ts";
import { Initial } from "./parts.tsx";

const FACES = 3;

const nameOf = (r: ReviewerView) => (r.kind === "team" ? `@${r.login}` : r.login);

const EMPTY = "No one else to ask";

const Candidate = ({
  reviewer,
  changing,
  onAsk,
}: {
  readonly reviewer: ReviewerView;
  readonly changing: boolean;
  readonly onAsk: () => void;
}) => (
  <CommandItem
    value={`ask:${reviewer.kind}:${reviewer.login}`}
    data-testid="reviewer-candidate"
    disabled={changing}
    leading={<Initial name={reviewer.login} size={16} />}
    detail={reviewer.name ?? undefined}
    meta="Ask"
    onSelect={onAsk}
  >
    {nameOf(reviewer)}
  </CommandItem>
);

const Note = ({ children }: { readonly children: string }) => (
  <p className="text-caption text-text-subtle px-3.5 py-3 text-center">{children}</p>
);

const Body = ({
  pull,
  view,
  viewer,
}: {
  readonly pull: PullRef;
  readonly view: ReviewersView;
  readonly viewer: string | null;
}) => {
  const [query, setQuery] = useState("");
  const search = useReviewerSearch(pull, view.canRequest ? query : "");
  const list = reviewersListOf(view, query, search);
  const change = useReviewerChange(pull);
  const changing = change.value === "pending";
  const refusal = change.value === "failed" ? Option.getOrNull(change.context.error) : null;

  const ask = (reviewer: ReviewerView, add: boolean) => {
    if (view.canRequest) void changeReviewer(pull, reviewer, add);
  };

  const typed = (next: string) => {
    dismissReviewerRefusal(pull);
    setQuery(next);
  };

  const people = (
    <>
      {view.requested.length > 0 && (
        <CommandGroup heading="Asked">
          {view.requested.map((r) => (
            <CommandItem
              key={`asked:${r.kind}:${r.login}`}
              value={`asked:${r.kind}:${r.login}`}
              data-testid="reviewer-asked"
              disabled={changing}
              leading={<Initial name={r.login} size={16} />}
              detail={r.name ?? undefined}
              meta={view.canRequest ? "Stop asking" : "waiting"}
              onSelect={() => ask(r, false)}
            >
              {nameOf(r)}
            </CommandItem>
          ))}
        </CommandGroup>
      )}
      {view.reviewed.length > 0 && (
        <CommandGroup heading="Reviewed">
          {view.reviewed.map((r) => (
            <CommandItem
              key={`reviewed:${r.login}`}
              value={`reviewed:${r.login}`}
              data-testid="reviewer-reviewed"
              data-review={r.state}
              disabled={changing}
              leading={<Initial name={r.login} size={16} />}
              meta={
                view.canRequest && canAskAgain(view, r.login, viewer)
                  ? `${REVIEW_STATE[r.state]} · Ask again`
                  : REVIEW_STATE[r.state]
              }
              onSelect={() => {
                if (canAskAgain(view, r.login, viewer))
                  ask({ kind: "user", login: r.login, name: null }, true);
              }}
            >
              {r.login}
            </CommandItem>
          ))}
        </CommandGroup>
      )}
    </>
  );

  const candidates = (heading: string, rows: ReadonlyArray<ReviewerView>) => (
    <CommandGroup heading={heading}>
      {rows.map((r) => (
        <Candidate
          key={`ask:${r.kind}:${r.login}`}
          reviewer={r}
          changing={changing}
          onAsk={() => ask(r, true)}
        />
      ))}
    </CommandGroup>
  );

  const nobody = view.requested.length === 0 && view.reviewed.length === 0;

  const rows = ReviewersList.$match(list, {
    ReadOnly: () => (nobody ? <Note>No one is asked yet</Note> : people),
    People: ({ suggested }) =>
      nobody && suggested.length === 0 ? (
        <Note>{EMPTY}</Note>
      ) : (
        <>
          {people}
          {suggested.length > 0 && candidates("Suggested", suggested)}
        </>
      ),
    Searching: () => <Note>Searching…</Note>,
    Matches: ({ matches }) => candidates("Matches", matches),
    NoMatch: () => <Note>{EMPTY}</Note>,
    SearchFailed: ({ message }) => <Note>{message}</Note>,
  });

  return (
    <Command shouldFilter={false} loop data-testid="reviewers-panel">
      {view.canRequest && (
        <CommandInput
          autoFocus
          value={query}
          onValueChange={typed}
          placeholder="Search people and teams"
          className="text-body"
        />
      )}
      <CommandList className="max-h-[320px]">{rows}</CommandList>
      {changing && <p className="text-caption text-text-subtle px-3.5 pb-2.5">Asking GitHub…</p>}
      {refusal !== null && (
        <p role="alert" className="text-caption text-failed-text px-3.5 pb-2.5">
          {refusal}
        </p>
      )}
      {!view.canRequest && (
        <p className="text-caption text-text-subtle border-hairline border-t px-3.5 py-2.5">
          You can see who's asked, but asking needs triage access to the repository.
        </p>
      )}
    </Command>
  );
};

export interface ReviewersProps {
  readonly pull: PullRef;
  readonly view: ReviewersView | null;
  /** The account that asks, which can't ask itself. */
  readonly viewer: string | null;
}

export const Reviewers = ({ pull, view, viewer }: ReviewersProps) => {
  const open = useOpenPanel() === "reviewers";
  // A narrow toolbar shows the icon alone, its words in the tooltip and accessible name.
  const compact = useToolbarCompact();

  if (view === null) return null;
  const people = peopleOf(view);
  const label = reviewersLabel(view);

  return (
    <Popover open={open} onOpenChange={(next) => setPanelOpen("reviewers", next)}>
      <PopoverTrigger asChild>
        {compact ? (
          <IconButton
            size="sm"
            label={label}
            icon={<UsersIcon />}
            data-testid="reviewers-open"
            data-fit={FIT_COLLAPSES}
            data-compact="true"
          />
        ) : (
          <Button
            variant="ghost"
            size="sm"
            data-testid="reviewers-open"
            data-fit={FIT_COLLAPSES}
            className="font-normal"
          >
            {people.length > 0 && (
              <span className="flex -space-x-1">
                {people.slice(0, FACES).map((login) => (
                  <Initial key={login} name={login} size={18} />
                ))}
              </span>
            )}
            {label}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[340px] overflow-clip p-0">
        <Body pull={pull} view={view} viewer={viewer} />
      </PopoverContent>
    </Popover>
  );
};
