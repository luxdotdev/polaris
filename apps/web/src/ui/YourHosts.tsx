/**
 * Your hosts (Paper "Web App" W3): the Hosts bound to the Account and how each stands, shown
 * once after sign-in over the Orchestrate stage until the user goes on.
 */
import { Button } from "@polaris/ui";
import {
  attentionCardOf,
  detailText,
  type HostRow,
  HostRowStatus,
  needYouText,
  statusText,
} from "./hostRows.ts";

const Swatch = ({ colour }: { readonly colour: string | null }) => (
  <span
    aria-hidden
    className="bg-text-faint size-2.5 shrink-0 rounded-[2px]"
    style={colour === null ? undefined : { backgroundColor: colour }}
  />
);

const Status = ({ row, now }: { readonly row: HostRow; readonly now: number }) => {
  const text = statusText(row.status, now);

  if (text === null)
    return (
      <span className="border-text-subtle/30 text-caption text-text-strong rounded-control inline-flex h-6 shrink-0 items-center border px-2">
        Needs attention
      </span>
    );

  const live = HostRowStatus.$is("Connected")(row.status);

  return (
    <span className="text-caption text-text-subtle inline-flex shrink-0 items-center gap-1.5">
      <span
        aria-hidden
        className={
          live
            ? "bg-text-subtle size-1.5 rounded-full"
            : "border-text-subtle size-1.5 rounded-full border border-dotted"
        }
      />
      {text}
    </span>
  );
};

const Detail = ({ row }: { readonly row: HostRow }) => {
  const text = detailText(row);

  if (text === null) return null;

  const needYou =
    HostRowStatus.$is("Connected")(row.status) && row.counts !== null
      ? needYouText(row.counts.needYou)
      : null;

  return (
    <p className="text-caption text-text-subtle truncate">
      {text}
      {needYou === null ? null : (
        <>
          {" · "}
          <span className="text-needs-you-text">{needYou}</span>
        </>
      )}
    </p>
  );
};

const HostItem = ({ row, now }: { readonly row: HostRow; readonly now: number }) => {
  const card = attentionCardOf(row);

  const away =
    HostRowStatus.$is("Offline")(row.status) || HostRowStatus.$is("Reconnecting")(row.status);

  return (
    <li className="py-3.5" data-host={row.key}>
      <div className="flex items-center gap-3">
        <Swatch colour={row.colour} />
        <div className="min-w-0 flex-1">
          <p
            className={`text-body truncate ${away ? "text-text-subtle" : "text-text-strong"}`}
            title={row.label}
          >
            {row.label}
          </p>
          <Detail row={row} />
        </div>
        <div className="flex w-48 shrink-0 justify-start">
          <Status row={row} now={now} />
        </div>
      </div>
      {card === null ? null : (
        <div className="border-hairline bg-ground rounded-row mt-3 ml-[22px] flex items-start gap-4 border px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-body text-text-strong">{card.title}</p>
            <p className="text-caption text-text-subtle mt-1">{card.body}</p>
          </div>
          {card.reload ? (
            <Button size="sm" onClick={() => location.reload()}>
              Reload
            </Button>
          ) : null}
        </div>
      )}
    </li>
  );
};

export interface YourHostsProps {
  readonly handle: string;
  readonly server: string;
  readonly rows: ReadonlyArray<HostRow>;
  readonly now: number;
  readonly onOpen: () => void;
  readonly onSignOut: () => void;
}

export const YourHosts = ({ handle, server, rows, now, onOpen, onSignOut }: YourHostsProps) => (
  <section
    aria-labelledby="your-hosts-title"
    className="mx-auto flex w-[720px] max-w-full flex-col px-6 pt-16 pb-10"
  >
    <div className="flex items-center justify-between gap-3">
      <p className="text-micro text-text-subtle font-mono tracking-[0.06em] uppercase">
        Signed in as @{handle} · {server}
      </p>
      <Button variant="ghost" size="sm" onClick={onSignOut}>
        Sign out
      </Button>
    </div>
    <h1 id="your-hosts-title" className="text-title text-text-strong mt-2 font-medium">
      Your hosts
    </h1>
    <p className="text-body text-text-subtle mt-1.5">
      {rows.length === 0
        ? "No host is bound to your account yet."
        : "The hosts bound to your account. Their agent sessions appear as each one connects."}
    </p>
    {rows.length === 0 ? (
      <div className="border-hairline bg-surface-raised text-body text-text-default rounded-card mt-6 border px-4 py-5">
        Turn on Web App access for a host in the Desktop App: Settings › Hosts › Remote access. It
        shows here when you come back to this tab.
      </div>
    ) : (
      <ul className="border-hairline bg-surface-raised rounded-card [&>*+*]:border-hairline mt-6 border px-4 [&>*+*]:border-t">
        {rows.map((row) => (
          <HostItem key={row.key} row={row} now={now} />
        ))}
      </ul>
    )}
    <div className="mt-5 flex flex-wrap items-center gap-3">
      <Button variant="primary" className="h-[34px] rounded-full px-4" onClick={onOpen}>
        Open Orchestrate
      </Button>
      {rows.length === 0 ? null : (
        <p className="text-caption text-text-subtle">
          Missing a host? Turn on its Web App access in the Desktop App, then come back to this tab.
        </p>
      )}
    </div>
  </section>
);
