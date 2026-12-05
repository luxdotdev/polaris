"use client";

/**
 * Code says vs probe says, one case at a time: what the code implies, what a probe got, and the
 * group the route lands in (apps/desktop features/exposure/model/routes.ts, groupOf).
 */
import { Kicker, PixelServerIcon } from "@polaris/ui";
import { InstrumentFigure, StepButtons, TickMeter, useStepper, WellBody } from "./instrument";

type Group = "Differs from the code" | "Without signing in" | "Signed in";

type Case = {
  readonly name: string;
  readonly route: string;
  readonly code: string;
  readonly codeWhy: string;
  readonly probe: string;
  readonly probeWhy: string;
  readonly group: Group;
  readonly title: string;
  readonly text: string;
};

const CASES: readonly Case[] = [
  {
    name: "Both say signed in",
    route: "GET /dashboard",
    code: "signed in",
    codeWhy: "Guarded by middleware.ts",
    probe: "307",
    probeWhy: "Redirects to /sign-in",
    group: "Signed in",
    title: "Code and probe agree",
    text: "The middleware guards the route, and the running service sends an anonymous request to its sign-in page. A redirect to a sign-in page counts as asking for sign-in, like a 401 or a 403.",
  },
  {
    name: "Both say anyone",
    route: "GET /api/health",
    code: "anyone",
    codeWhy: "No guard, middleware or handler check",
    probe: "200",
    probeWhy: "Answered without signing in",
    group: "Without signing in",
    title: "Open, and meant to be",
    text: "Nothing in the code asks for sign-in, and the service answers anyone. For a health check that is correct. The group lists what anyone can reach; it does not say that each route is a flaw.",
  },
  {
    name: "Code says signed in, probe got in",
    route: "GET /dashboard/exports",
    code: "signed in",
    codeWhy: "Guarded by middleware.ts",
    probe: "200",
    probeWhy: "Answered without signing in",
    group: "Differs from the code",
    title: "The case to look at first",
    text: "The code implies that the route needs sign-in, but the running service answered a request with no cookie and no Authorization header. Open the handler and the send, and find out which is wrong: the code you read, or the service that runs.",
  },
  {
    name: "Code says anyone, probe was refused",
    route: "GET /api/status",
    code: "anyone",
    codeWhy: "No guard, middleware or handler check",
    probe: "401",
    probeWhy: "Asked for sign-in",
    group: "Differs from the code",
    title: "Something the code doesn't show",
    text: "Nothing in the code asks for sign-in, but the service refused the probe. Something that Polaris can't read from the code answers first. Less urgent, but the code no longer tells the whole story.",
  },
  {
    name: "Code doesn't say, probe settles it",
    route: "GET /api/account",
    code: "doesn’t say",
    codeWhy: "The handler reads getServerSession",
    probe: "401",
    probeWhy: "Asked for sign-in",
    group: "Signed in",
    title: "The probe settles it",
    text: "A guard name or a session read is a hint, not proof, so the code doesn't decide. The probe's answer does: a 2xx puts the route under Without signing in, and a sign-in answer under Signed in.",
  },
  {
    name: "No clear answer",
    route: "GET /api/labels/[id]",
    code: "doesn’t say",
    codeWhy: "The handler reads auth()",
    probe: "404",
    probeWhy: "Not found at /api/labels/1",
    group: "Without signing in",
    title: "The code decides again",
    text: "A 404, an error or no answer settles nothing, so the route groups by the code. A route the code doesn't decide on counts as reachable until a probe says otherwise. Path parameters are filled with 1, so a 404 here can mean only that label 1 doesn't exist.",
  },
  {
    name: "A write",
    route: "POST /api/webhooks/carrier",
    code: "anyone",
    codeWhy: "No guard, middleware or handler check",
    probe: "not sent",
    probeWhy: "Writes are never probed",
    group: "Without signing in",
    title: "Only the code speaks",
    text: "A probe only reads, so a POST, PUT, PATCH or DELETE route is never sent. It groups by the code, and the summary counts it as a write that was never probed.",
  },
];

function Side({
  label,
  value,
  why,
}: {
  readonly label: string;
  readonly value: string;
  readonly why: string;
}) {
  return (
    <div className="bg-raised border-hairline flex min-w-0 flex-1 basis-40 flex-col gap-1 rounded-[9px] border px-3 py-2.5">
      <Kicker>{label}</Kicker>
      <span className="text-body text-text-strong font-mono font-medium">{value}</span>
      <span className="text-caption text-text-subtle break-words">{why}</span>
    </div>
  );
}

/** One route at a time: the code's claim, the probe's answer, and where the view puts it. */
export function ExposureCases() {
  const { index, last, go, onKeyDown } = useStepper(CASES.length);
  // SAFETY: useStepper clamps index to the cases' range.
  const c = CASES[index] as Case;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="Code says vs probe says. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="Code says vs probe says, one case at a time"
        header={{
          mark: <PixelServerIcon size={14} className="text-text-subtle" />,
          title: "Code says vs probe says",
          state: `case ${index + 1} of ${CASES.length}`,
        }}
        wells={[
          <WellBody key="case">
            <span className="text-code-inline text-text-strong font-mono break-all">{c.route}</span>
            <div className="flex flex-wrap gap-2">
              <Side label="In the code" value={c.code} why={c.codeWhy} />
              <Side label="Probe" value={c.probe} why={c.probeWhy} />
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <Kicker>Lands in</Kicker>
              <span className="text-body text-text-strong">{c.group}</span>
            </div>
          </WellBody>,
          <WellBody key="text">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <Kicker parts={[`case ${index + 1}`, c.name]} />
              <span className="text-caption text-text-subtle hidden md:inline">← → to step</span>
            </div>
            <TickMeter
              count={CASES.length}
              filled={index + 1}
              label="Cases"
              names={CASES.map((x) => x.name)}
              onPick={go}
            />
            <div aria-live="polite" className="flex flex-col gap-1 pt-1">
              <p className="text-label text-text-strong">{c.title}</p>
              <p className="text-body text-text-default">{c.text}</p>
            </div>
          </WellBody>,
        ]}
        footer={{
          status: "GET only",
          action: <StepButtons index={index} last={last} go={go} />,
        }}
      />
    </section>
  );
}
