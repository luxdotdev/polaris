/**
 * The sources pill (DESIGN.md, Sources pill; Paper "Sources chip"): the first sites' favicons and
 * "3 sources". It opens an instrument card listing those pages, each under the call that found it
 * first; links open in the browser. The number and the rows come from one `sourceList`.
 */
import {
  cn,
  GlobeIcon,
  InstrumentPopoverContent,
  Popover,
  PopoverTrigger,
  SearchIcon,
} from "@polaris/ui";
import { polaris } from "../../bridge.ts";
import {
  type Source,
  type SourceGroup,
  type SourceList,
  sourceList,
  type SourcePage,
  sourcesLabel,
} from "../model/sources/index.ts";
import { SiteIcon } from "./favicon.tsx";

const SITES = 3;

/** The stand-in dots step down in weight, as in the mockup. */
const DOT_TONES = ["bg-text-subtle", "bg-text-faint", "bg-text-faint/50"];

const openUrl = (url: string) => void polaris().request("shell.openExternal", { url });

const PageRow = ({ page, marked }: { readonly page: SourcePage; readonly marked: boolean }) => (
  <li>
    <button
      type="button"
      data-testid="source-page"
      onClick={() => openUrl(page.url)}
      title={page.url}
      className="hover:bg-fill-hover flex w-full min-w-0 cursor-default items-start gap-2.5 rounded-[8px] px-2 py-1.5 text-left"
    >
      <SiteIcon
        host={page.iconHost}
        className="mt-0.5"
        fallback={<GlobeIcon size={14} className="text-text-faint" />}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-body text-text-default truncate">{page.title}</span>
        {page.detail === "" ? null : (
          <span className="text-caption text-text-subtle truncate">{page.detail}</span>
        )}
      </span>
      {marked ? (
        <span className="text-caption text-text-subtle mt-0.5 shrink-0">Fetched</span>
      ) : null}
    </button>
  </li>
);

const Heading = ({ group }: { readonly group: SourceGroup }) =>
  group.kind === "fetched" ? (
    "Fetched"
  ) : (
    <>
      Searched <span className="text-text-default">{group.query}</span>
      {group.repeats ? " · all listed above" : null}
    </>
  );

/** `headed` is false for a list of nothing but fetches, which needs no words to tell them apart. */
const Group = ({ group, headed }: { readonly group: SourceGroup; readonly headed: boolean }) => (
  <div className="flex flex-col" data-testid={`source-${group.kind}`}>
    {headed ? (
      <p className="text-caption text-text-subtle px-2 pt-1.5 pb-0.5 wrap-anywhere">
        <Heading group={group} />
      </p>
    ) : null}
    {group.pages.length === 0 ? null : (
      <ul className="flex flex-col">
        {group.pages.map((page) => (
          <PageRow key={page.key} page={page} marked={group.kind === "search" && page.fetched} />
        ))}
      </ul>
    )}
  </div>
);

const Sites = ({ sites }: Pick<SourceList, "sites">) => (
  <span className="flex" aria-hidden="true">
    {sites.slice(0, SITES).map((page, n) => (
      <SiteIcon
        key={page.key}
        host={page.iconHost}
        className={cn(
          "bg-well ring-well rounded-[5px] ring-[1.5px] data-[loaded=false]:rounded-full",
          n > 0 && "-ml-0.5"
        )}
        fallback={<span className={cn("size-3 rounded-full", DOT_TONES[n])} />}
      />
    ))}
  </span>
);

export const SourcesPill = ({
  sources,
  align = "start",
}: {
  readonly sources: ReadonlyArray<Source>;
  /** Which edge of the pill the card lines up with: "end" where the pill sits at the right. */
  readonly align?: "start" | "end";
}) => {
  const list = sourceList(sources);
  const searches = list.noun === "search";

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="sources-pill"
          className="bg-well hover:bg-fill-hover flex h-[26px] cursor-default items-center gap-2 self-start rounded-full pr-[11px] pl-2"
        >
          {searches ? (
            <SearchIcon size={14} className="text-text-subtle" />
          ) : (
            <Sites sites={list.sites} />
          )}
          <span className="text-caption text-text-subtle tabular">{sourcesLabel(list)}</span>
        </button>
      </PopoverTrigger>
      <InstrumentPopoverContent
        align={align}
        data-testid="sources-popover"
        header={{ title: searches ? "Searches" : "Sources", state: list.count }}
        wells={[
          <div key="sources" className="flex flex-col gap-1 p-1">
            {list.groups.map((group) => (
              <Group
                key={group.id}
                group={group}
                headed={list.groups.some(({ kind }) => kind === "search")}
              />
            ))}
          </div>,
        ]}
      />
    </Popover>
  );
};
