"use client";

import { cn, GlobeIcon, KICKER, LockIcon, SegmentedControl, ServerIcon } from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";

type HostChoice = "devbox" | "mac";

type Address = {
  readonly url: string;
  /** A Host address (`isHostAddress` in the protocol): loads from the Host's loopback. */
  readonly host: boolean;
  readonly why: string;
  readonly note?: string;
};

const ADDRESSES: readonly Address[] = [
  { url: "localhost:3000", host: true, why: "localhost" },
  { url: "app.localhost:5173", host: true, why: "a *.localhost name" },
  { url: "127.0.0.1:8080", host: true, why: "a loopback IP address" },
  { url: "github.com/acme/web", host: false, why: "a public address" },
  {
    url: "localtest.me:3000",
    host: false,
    why: "a name that only resolves to a loopback address",
    note: " On your Mac it reaches the Mac's own loopback, not the host's.",
  },
];

/** The URL bar's lead, as the Browser draws it: the Host address badge, a padlock, or a globe. */
function Origin({ address }: { readonly address: Address }) {
  if (address.host)
    return (
      <span className="bg-fill-selected text-caption text-text-default flex h-5 shrink-0 items-center gap-1.5 rounded px-1.5">
        <ServerIcon size={12} className="text-starlight" />
        Host address
      </span>
    );

  if (address.url.startsWith("github"))
    return <LockIcon size={12} className="text-text-subtle mx-1 shrink-0" aria-label="Secure" />;

  return <GlobeIcon size={12} className="text-text-faint mx-1 shrink-0" />;
}

function UrlBar({ address }: { readonly address: Address }) {
  return (
    <div className="border-hairline bg-surface-sunken rounded-control flex h-7 min-w-0 items-center gap-1.5 border pr-2 pl-1">
      <Origin address={address} />
      <span className="text-code-inline text-text-default min-w-0 truncate font-mono">
        {address.url}
      </span>
    </div>
  );
}

/** One machine's cell; Starlight marks the one that answers. */
function Machine({
  name,
  part,
  on,
}: {
  readonly name: string;
  readonly part: string;
  readonly on: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-1 rounded-[9px] px-3 py-2.5",
        on ? "bg-fill-selected" : "border-hairline border border-dashed"
      )}
    >
      <span className={cn(KICKER, "flex items-center gap-1.5")}>
        <span className={cn("size-1.5 rounded-full", on ? "bg-starlight" : "bg-text-faint")} />
        {on ? "loads from" : "not used"}
      </span>
      <span className={cn("text-body", on ? "text-text-strong" : "text-text-subtle")}>{name}</span>
      <span className="text-caption text-text-subtle">{part}</span>
    </div>
  );
}

const explain = (address: Address, choice: HostChoice) => {
  if (!address.host)
    return `${address.url} is ${address.why}, not a host address, so it loads from the network of this Mac.${address.note ?? ""}`;

  return choice === "devbox"
    ? `${address.url} is ${address.why}, so it means the host: the page comes from the dev server on devbox, even though the browser is on your Mac.`
    : `${address.url} is ${address.why}, so it means the host. The host is this Mac, so the page comes from this Mac.`;
};

/** Which machine answers an address in the Browser: the agent session's host, or this Mac. */
export function HostAddresses() {
  const [choice, setChoice] = useState<HostChoice>("devbox");
  const [index, setIndex] = useState(0);
  const address = ADDRESSES[index] ?? ADDRESSES[0];

  if (address === undefined) return null;
  const fromHost = address.host && choice === "devbox";

  return (
    <InstrumentFigure
      label="Which addresses in the browser load from the host, and which from your Mac"
      header={{
        mark: <GlobeIcon size={14} className="text-text-subtle" />,
        title: "Browser",
        control: (
          <SegmentedControl
            aria-label="Host of the agent session"
            variant="well"
            value={choice}
            onValueChange={setChoice}
            options={[
              { value: "devbox", label: "On devbox" },
              { value: "mac", label: "On this Mac" },
            ]}
          />
        ),
      }}
      wells={[
        <WellBody key="bar" className="gap-3">
          <UrlBar address={address} />
          <div role="radiogroup" aria-label="Address" className="flex flex-wrap gap-1.5">
            {ADDRESSES.map((a, i) => (
              <button
                key={a.url}
                type="button"
                role="radio"
                aria-checked={i === index}
                onClick={() => setIndex(i)}
                className={cn(
                  "border-hairline rounded-control h-6 cursor-default border px-2 font-mono text-[11px]",
                  "focus-visible:outline-starlight focus-visible:outline-2 focus-visible:outline-offset-1",
                  i === index
                    ? "bg-fill-selected text-text-strong"
                    : "text-text-subtle hover:text-text-default"
                )}
              >
                {a.url}
              </button>
            ))}
          </div>
        </WellBody>,
        <WellBody key="where" className="gap-3">
          <div className="flex gap-1">
            <Machine
              name={choice === "devbox" ? "This Mac" : "This Mac, the host"}
              part={fromHost ? "Your network" : "Your network and its loopback"}
              on={!fromHost}
            />
            {choice === "devbox" ? (
              <Machine name="devbox" part="The host's loopback" on={fromHost} />
            ) : null}
          </div>
          <p aria-live="polite" className="text-body text-text-default">
            {explain(address, choice)}
          </p>
        </WellBody>,
      ]}
      footer={{
        status: `${address.host ? "host address" : "other address"} · from ${fromHost ? "devbox" : "this Mac"}`,
      }}
    />
  );
}
