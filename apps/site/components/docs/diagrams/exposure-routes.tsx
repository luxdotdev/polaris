"use client";

/**
 * The Exposure view's routes (apps/desktop features/exposure): grouped as the app groups them,
 * and a chosen route's In the code beside its Probe. The rows and copy follow the built view.
 */
import {
  cn,
  DisclosureChevron,
  Kicker,
  PixelServerIcon,
  type Severity,
  SeverityBadge,
} from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure } from "./instrument";

type SignIn = "required" | "public" | "unclear";

type Answer = "open" | "sign-in";

type Probe = {
  readonly status: number;
  readonly answer: Answer;
  readonly words: string;
  readonly note?: string;
};

type Route = {
  readonly method: string;
  readonly path: string;
  readonly handler: string;
  readonly signIn: SignIn;
  readonly reason: string;
  readonly probe: Probe | null;
  readonly vulnerability?: { readonly severity: Severity; readonly title: string };
};

const ORIGIN = "http://localhost:3000";

const ROUTES: readonly Route[] = [
  {
    method: "GET",
    path: "/dashboard/exports",
    handler: "apps/web/app/dashboard/exports/page.tsx:9",
    signIn: "required",
    reason: "Guarded by middleware.ts (apps/web/middleware.ts:14)",
    probe: { status: 200, answer: "open", words: "answered without signing in" },
    vulnerability: { severity: "high", title: "Exports page answers without signing in" },
  },
  {
    method: "GET",
    path: "/api/health",
    handler: "apps/web/app/api/health/route.ts:3",
    signIn: "public",
    reason: "No guard, middleware or handler check for sign-in",
    probe: { status: 200, answer: "open", words: "answered without signing in" },
  },
  {
    method: "GET",
    path: "/api/labels/[id]",
    handler: "apps/web/app/api/labels/[id]/route.ts:6",
    signIn: "unclear",
    reason: "The handler reads auth(); whether it refuses without it is for the probe to settle",
    probe: { status: 200, answer: "open", words: "answered without signing in" },
  },
  {
    method: "POST",
    path: "/api/webhooks/carrier",
    handler: "apps/web/app/api/webhooks/carrier/route.ts:11",
    signIn: "public",
    reason: "No guard, middleware or handler check for sign-in",
    probe: null,
  },
  {
    method: "GET",
    path: "/dashboard",
    handler: "apps/web/app/dashboard/page.tsx:7",
    signIn: "required",
    reason: "Guarded by middleware.ts (apps/web/middleware.ts:14)",
    probe: {
      status: 307,
      answer: "sign-in",
      words: "asked for sign-in",
      note: "Redirects to /sign-in",
    },
  },
  {
    method: "GET",
    path: "/api/account",
    handler: "apps/web/app/api/account/route.ts:5",
    signIn: "unclear",
    reason:
      "The handler reads getServerSession; whether it refuses without it is for the probe to settle",
    probe: { status: 401, answer: "sign-in", words: "asked for sign-in" },
  },
];

const IMPLIES: Readonly<Record<SignIn, string>> = {
  required: "implies signed in",
  public: "implies anyone",
  unclear: "doesn’t say",
};

const CODE_WORD: Readonly<Record<SignIn, string>> = {
  required: "signed in",
  public: "anyone",
  unclear: "unclear",
};

const key = (r: Route) => `${r.method} ${r.path}`;

const differs = (r: Route) =>
  (r.signIn === "required" && r.probe?.answer === "open") ||
  (r.signIn === "public" && r.probe?.answer === "sign-in");

const signedIn = (r: Route) =>
  r.probe === null ? r.signIn === "required" : r.probe.answer === "sign-in";

const GROUPS = {
  differs: ROUTES.filter(differs),
  open: ROUTES.filter((r) => !differs(r) && !signedIn(r)),
  signedIn: ROUTES.filter((r) => !differs(r) && signedIn(r)),
};

const SUMMARY =
  "Anyone can reach 4 of 6 routes without signing in: 3 confirmed by a probe and 1 write (never probed). 1 route behaves differently from what the code implies.";

function RouteRow({
  route,
  selected,
  onSelect,
}: {
  readonly route: Route;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          "focus-visible:ring-starlight flex w-full cursor-default flex-col gap-1 rounded-[8px] px-2.5 py-1.5 text-left outline-none focus-visible:ring-2",
          selected ? "bg-fill-selected" : "hover:bg-fill-hover"
        )}
      >
        <span className="text-code-inline flex w-full items-baseline gap-2.5 font-mono">
          <span className="text-micro text-text-subtle w-10 shrink-0">{route.method}</span>
          <span className="text-text-strong min-w-0 flex-1 break-all">{route.path}</span>
          <span className="text-caption shrink-0 font-sans">
            {route.probe === null ? (
              <span className="text-text-subtle">not probed</span>
            ) : (
              <span className="text-text-subtle tabular">
                <span className="text-text-strong font-medium">{route.probe.status}</span> · 2m
              </span>
            )}
          </span>
          {route.vulnerability ? (
            <span className="hidden shrink-0 @[30rem]:flex">
              <SeverityBadge severity={route.vulnerability.severity} />
            </span>
          ) : null}
        </span>
        {differs(route) && route.probe ? (
          <span className="text-caption text-text-default pl-[50px]">
            Code: {CODE_WORD[route.signIn]} · Probe: {route.probe.status} without signing in
          </span>
        ) : null}
      </button>
    </li>
  );
}

function Group({
  title,
  routes,
  selected,
  onSelect,
}: {
  readonly title: string;
  readonly routes: readonly Route[];
  readonly selected: string;
  readonly onSelect: (key: string) => void;
}) {
  return (
    <section aria-label={title} className="flex flex-col">
      <Kicker parts={[title, routes.length]} className="px-2.5 pt-2.5 pb-1" />
      <ul className="flex flex-col">
        {routes.map((r) => (
          <RouteRow
            key={key(r)}
            route={r}
            selected={key(r) === selected}
            onSelect={() => onSelect(key(r))}
          />
        ))}
      </ul>
    </section>
  );
}

function Routes({
  selected,
  onSelect,
}: {
  readonly selected: string;
  readonly onSelect: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rest = GROUPS.signedIn;

  return (
    <div className="@container flex flex-col gap-1 p-2">
      <p className="text-body text-text-default px-2.5 pt-1.5 pb-1">{SUMMARY}</p>
      <Group
        title="Differs from the code"
        routes={GROUPS.differs}
        selected={selected}
        onSelect={onSelect}
      />
      <Group
        title="Without signing in"
        routes={GROUPS.open}
        selected={selected}
        onSelect={onSelect}
      />
      <section aria-label="Signed in" className="border-hairline mt-1 border-t pt-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="hover:bg-fill-hover focus-visible:ring-starlight flex min-h-8 w-full cursor-default flex-wrap items-center gap-x-2 rounded-[8px] px-2.5 py-1 text-left outline-none focus-visible:ring-2"
        >
          <DisclosureChevron open={open} className="text-text-subtle" />
          <Kicker parts={["Signed in", rest.length]} className="flex-1" />
          <span className="text-caption text-text-subtle">{rest.length} refused a probe</span>
        </button>
        {open ? (
          <ul className="flex flex-col">
            {rest.map((r) => (
              <RouteRow
                key={key(r)}
                route={r}
                selected={key(r) === selected}
                onSelect={() => onSelect(key(r))}
              />
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

function Field({ label, children }: { readonly label: string; readonly children: string }) {
  return (
    <div className="flex gap-3">
      <span className="text-micro text-text-subtle w-10 shrink-0 font-mono uppercase">{label}</span>
      <span className="text-code-inline text-text-default min-w-0 flex-1 font-mono break-all">
        {children}
      </span>
    </div>
  );
}

const sample = (path: string) => path.replace(/\[[^\]]+\]/g, "1");

function ProbeSection({ route }: { readonly route: Route }) {
  const probe = route.probe;

  if (probe === null)
    return (
      <section className="flex flex-col gap-1.5">
        <Kicker>Probe</Kicker>
        <p className="text-caption text-text-subtle">
          Writes are never probed: a probe only reads.
        </p>
      </section>
    );

  return (
    <section className="flex flex-col gap-1.5">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3">
        <Kicker>Probe</Kicker>
        <span className="text-caption text-text-subtle">2m ago · from Mac Studio</span>
      </span>
      <p className="text-body text-text-strong">
        <span className="font-mono font-medium">{probe.status}</span>{" "}
        <span className="text-text-default">{probe.words}</span>
      </p>
      <div className="bg-raised border-hairline flex flex-col gap-1.5 rounded-[8px] border px-3 py-2.5">
        <Field label="Sent">{`GET ${ORIGIN}${sample(route.path)}`}</Field>
        <Field label="As">no cookie, no Authorization</Field>
        {probe.note === undefined ? null : <Field label="Got">{probe.note}</Field>}
      </div>
    </section>
  );
}

function Detail({ route }: { readonly route: Route }) {
  return (
    <div aria-live="polite" className="flex flex-col gap-4 px-4 py-3.5">
      <header className="flex flex-col gap-0.5">
        <p className="text-code-inline font-mono break-all">
          <span className="text-text-subtle mr-2">{route.method}</span>
          <span className="text-text-strong font-medium">{route.path}</span>
        </p>
        <span className="text-micro text-text-subtle font-mono break-all">{route.handler}</span>
      </header>
      <section className="flex flex-col gap-1.5">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3">
          <Kicker>In the code</Kicker>
          <span className="text-caption text-text-subtle">{IMPLIES[route.signIn]}</span>
        </span>
        <p className="text-caption text-text-default break-words">{route.reason}</p>
      </section>
      <ProbeSection route={route} />
      <section className="flex flex-col gap-1.5">
        <Kicker>Vulnerability</Kicker>
        {route.vulnerability ? (
          <span className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={route.vulnerability.severity} />
            <span className="text-body text-text-strong">{route.vulnerability.title}</span>
          </span>
        ) : (
          <p className="text-caption text-text-subtle">None linked.</p>
        )}
      </section>
    </div>
  );
}

/** One Service's routes in their groups; choose a route to see In the code beside Probe. */
export function ExposureRoutes() {
  const [selected, setSelected] = useState("GET /dashboard/exports");
  // SAFETY: selected is always the key of one of ROUTES; rows set it from their own route.
  const route = ROUTES.find((r) => key(r) === selected) as Route;

  return (
    <InstrumentFigure
      label="The routes of one service, grouped by what a probe found, with one route's code and probe side by side"
      header={{
        mark: <PixelServerIcon size={14} className="text-text-subtle" />,
        title: "parcelbox-web",
        state: "Next.js",
      }}
      columns
      wells={[
        <Routes key="routes" selected={selected} onSelect={setSelected} />,
        <Detail key="detail" route={route} />,
      ]}
      footer={{
        status: "localhost:3000 · probes never sign in",
      }}
    />
  );
}
