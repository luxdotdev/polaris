/** The quiet line over a diff for what else changed in the checkout meanwhile; it opens the list. */
import { DisclosureChevron, GitStatusLetter } from "@polaris/ui";
import type { OtherChange, OtherChanges } from "@polaris/protocol";
import { useId, useState } from "react";
import { OpenInEditorButton } from "../../editor-links/index.ts";
import { changedByText, countOf, type During, otherChangesTitle } from "../model/otherChanges.ts";

const Row = ({ change }: { readonly change: OtherChange }) => (
  <li
    className="group/other h-tree-row flex items-center gap-2 pr-1.5 pl-5"
    data-testid="other-file"
  >
    <GitStatusLetter status={change.status} className="text-[11px]" />
    <span
      className="text-code-inline text-text-default min-w-0 truncate font-mono"
      title={change.path}
    >
      {change.path}
    </span>
    <span className="flex-1" />
    <span
      className="text-caption text-text-subtle max-w-1/2 shrink-0 truncate"
      title={changedByText(change)}
    >
      {changedByText(change)}
    </span>
    {change.status === "deleted" ? null : (
      <OpenInEditorButton
        path={change.path}
        className="opacity-0 group-hover/other:opacity-100 focus-visible:opacity-100"
      />
    )}
  </li>
);

const LINE = "text-caption text-text-subtle tabular flex items-center gap-2";

export const OtherChangesLine = ({
  others,
  during,
}: {
  readonly others: OtherChanges | null;
  readonly during: During;
}) => {
  const [open, setOpen] = useState(false);
  const list = useId();

  if (others === null || countOf(others) === 0) return null;
  const title = otherChangesTitle(others, during);

  // A Teammate is told only how many: there is no list to open.
  if (others.files.length === 0)
    return (
      <p className={`${LINE} px-4 pt-3`} data-testid="other-changes">
        {title}
      </p>
    );

  return (
    <div className="shrink-0 px-4 pt-3" data-testid="other-changes">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={list}
        onClick={() => setOpen(!open)}
        className={`${LINE} hover:text-text-default cursor-default text-left`}
      >
        <DisclosureChevron open={open} size={12} />
        {title}
      </button>
      {open ? (
        <ul id={list} className="max-h-48 overflow-y-auto pt-1 select-text">
          {others.files.map((change) => (
            <Row key={change.path} change={change} />
          ))}
          {others.more === 0 ? null : (
            <li className={`${LINE} h-tree-row pl-5`}>and {others.more} more</li>
          )}
        </ul>
      ) : null}
    </div>
  );
};
