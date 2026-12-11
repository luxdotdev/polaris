/**
 * Vulnerability books in the view (ADR 0146): the picker of checkouts in the sidebar, each row's
 * checkout, and the marker on a removed Worktree's book. The marker is a hairline chip, never a colour.
 */
import { VulnerabilityBookKey, type VulnerabilityCheckout } from "@polaris/protocol";
import {
  ChevronDownIcon,
  cn,
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@polaris/ui";
import { Match } from "effect";
import { useMemo, useState } from "react";
import {
  type BookListing,
  bookName,
  type CheckoutName,
  checkoutId,
  filterPicker,
  type PickerEntry,
  pickerGroups,
  selectionLabel,
  stateWord,
  unlisted,
} from "../model/books.ts";

export const StateMarker = ({
  state,
  className,
}: {
  readonly state: string;
  readonly className?: string;
}) => (
  <span
    data-testid="checkout-state"
    title={
      state === "removed"
        ? "This worktree was removed; its vulnerabilities stay in its own book"
        : "The path now holds another worktree; this book is the earlier one"
    }
    className={cn(
      "border-hairline text-micro text-text-subtle inline-flex h-[18px] shrink-0 items-center rounded-full border px-1.5 font-medium whitespace-nowrap",
      className
    )}
  >
    {state}
  </span>
);

/** A record's checkout in its detail: "workspace directory", or the Worktree's branch and state. */
export const CheckoutLabel = ({ checkout }: { readonly checkout: CheckoutName }) => (
  <span className="flex min-w-0 shrink items-center gap-1.5" data-testid="record-checkout">
    <span className="min-w-0 truncate" title={checkout.name}>
      {checkout.name}
    </span>
    {checkout.state === null ? null : <StateMarker state={checkout.state} />}
  </span>
);

const entryName = (entry: PickerEntry) =>
  Match.value(entry).pipe(
    Match.discriminatorsExhaustive("kind")({
      all: () => "All checkouts",
      book: ({ book }) =>
        VulnerabilityBookKey.guards.Workspace(book.key) ? "Workspace directory" : bookName(book),
      loop: ({ loop }) => loop.title,
    })
  );

const entryDetail = (entry: PickerEntry) =>
  Match.value(entry).pipe(
    Match.discriminatorsExhaustive("kind")({
      all: () => null,
      book: ({ book }) => {
        const state = stateWord(book);

        return state === null ? null : <StateMarker state={state} />;
      },
      loop: ({ loop }) =>
        loop.leadDismissed > 0
          ? `round ${loop.round} · ${loop.leadDismissed} dismissed by the lead`
          : `round ${loop.round}`,
    })
  );

export const CheckoutPicker = ({
  checkout,
  listing,
  onPick,
}: {
  readonly checkout: VulnerabilityCheckout;
  readonly listing: BookListing | null;
  readonly onPick: (checkout: VulnerabilityCheckout) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const all = useMemo(() => (listing === null ? [] : pickerGroups(listing)), [listing]);
  const { groups, hidden } = useMemo(() => filterPicker(all, query), [all, query]);
  const current = checkoutId(checkout);
  const rest = listing === null ? 0 : unlisted(listing);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="checkout-picker"
          aria-label={`Checkout: ${selectionLabel(checkout, listing)}`}
          className="border-hairline hover:bg-fill-hover focus-visible:ring-starlight text-body text-text-strong h-row flex w-full cursor-default items-center gap-2 rounded-full border px-2.5 text-left outline-none focus-visible:ring-2"
        >
          <span className="min-w-0 flex-1 truncate" title={selectionLabel(checkout, listing)}>
            {selectionLabel(checkout, listing)}
          </span>
          <ChevronDownIcon size={12} className="text-text-subtle shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[340px] overflow-clip p-0">
        <Command loop shouldFilter={false} data-testid="checkout-picker-menu">
          <CommandInput
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="Filter checkouts"
            aria-label="Filter checkouts"
            className="text-body"
          />
          <CommandList className="max-h-[360px]">
            {listing === null ? (
              <p className="text-caption text-text-subtle px-3.5 py-2.5">Reading checkouts…</p>
            ) : null}
            {listing !== null && groups.length === 0 ? (
              <p
                data-testid="checkout-none"
                className="text-caption text-text-subtle px-3.5 py-2.5"
              >
                No checkout matches “{query.trim()}”
              </p>
            ) : null}
            {groups.map((group) => (
              <CommandGroup key={group.key} heading={group.heading}>
                {group.entries.map((entry) => (
                  <CommandItem
                    key={entry.id}
                    value={entry.id}
                    data-testid="checkout-option"
                    data-current={entry.id === current ? "true" : undefined}
                    detail={entryDetail(entry) ?? undefined}
                    meta={entry.open === 0 ? "none open" : `${entry.open} open`}
                    onSelect={() => {
                      setOpen(false);
                      onPick(entry.checkout);
                    }}
                  >
                    <span className="min-w-0 truncate" title={entryName(entry)}>
                      {entryName(entry)}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            {hidden === 0 ? null : (
              <p
                data-testid="checkout-hidden"
                className="text-caption text-text-subtle px-3.5 py-2.5"
              >
                {hidden} more {hidden === 1 ? "checkout matches" : "checkouts match"} · refine the
                filter to see {hidden === 1 ? "it" : "them"}
              </p>
            )}
            {rest === 0 ? null : (
              <p
                data-testid="checkout-unlisted"
                className="text-caption text-text-subtle px-3.5 py-2.5"
              >
                {rest} more {rest === 1 ? "checkout" : "checkouts"} not listed · pick All checkouts
                to see their records
              </p>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};
