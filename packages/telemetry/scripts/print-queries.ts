import { Schema } from "effect";
import { regressionApl } from "../../../apps/site/app/(internal)/telemetry/_lib/monitor.ts";
import {
  countQueries,
  gateApl,
  rangeHostsApl,
  usageApl,
} from "../../../apps/site/lib/stats/axiom-apl.ts";
import { PUBLIC_STATS } from "../../../apps/site/lib/stats/floor.ts";
import { shiftDay } from "../../../apps/site/lib/stats/records.ts";
import {
  createAxiomCrashesBy,
  createAxiomInternalQuerySource,
  createAxiomModelShareBySessionStart,
  createAxiomQuerySource,
  resolveWindow,
  type TelemetryFetcher,
} from "../src/query/index.ts";

const reports = "telemetry-reports";

const filter = { rangeDays: 30, origin: "live", endTime: new Date().toISOString() } as const;

const { startTime, endTime } = resolveWindow(filter);

const print = (label: string, apl: string, start: string, end: string): void => {
  console.log(`// ${label} [${start}, ${end})\n${apl}\n`);
};

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ apl: Schema.String, startTime: Schema.String, endTime: Schema.String })
  )
);

const capture = (label: string, dataset = reports) => {
  const fetch: TelemetryFetcher = async (_url, init) => {
    const request = decodeRequest(init.body);

    print(label, request.apl, request.startTime, request.endTime);

    return Response.json({ status: { isPartial: false }, tables: [] });
  };

  return { dataset, token: "unused", fetch };
};

async function printDashboards() {
  for (const by of ["model", "harness", "performanceClass", "channel"] as const) {
    await createAxiomInternalQuerySource(capture(`latency / ${by}`)).latencyBy(filter, by);
  }

  for (const by of ["day", "channel", "performanceClass", "appVersion"] as const) {
    await createAxiomInternalQuerySource(capture(`budgets / ${by}`)).budgetsBy(
      { ...filter, processKind: "client" },
      by
    );
    await createAxiomInternalQuerySource(capture(`hourly errors / ${by}`)).errorsBy(filter, by);
    await createAxiomInternalQuerySource(capture(`reporting hosts / ${by}`)).reportingHostsBy(
      filter,
      by
    );
  }

  await createAxiomInternalQuerySource(capture("budgets / reporting clients")).reportingHostsBy(
    { ...filter, processKind: "client" },
    "channel"
  );
  await createAxiomInternalQuerySource(capture("regressions / budgets")).budgetsBy(
    filter,
    "channel"
  );

  for (const by of ["day", "channel"] as const) {
    await createAxiomCrashesBy(capture(`crashes / ${by}`, "telemetry-crashes"))(filter, by);
  }

  await createAxiomModelShareBySessionStart(capture("tokens / all session starts"))(filter);
  await createAxiomModelShareBySessionStart(capture("tokens / filtered by session start"))({
    ...filter,
    sessionStart: "interactive",
  });

  for (const name of [
    "headline",
    "dailyModelShare",
    "reachAndPreference",
    "modelSpeed",
    "environmentMix",
    "performanceBudgets",
    "featureAdoption",
    "onboardingFunnel",
    "reliability",
  ] as const) {
    await createAxiomQuerySource(capture(`telemetry query source / ${name}`))[name](filter);
  }

  for (const scope of ["usage", "report"] as const) {
    print(`regression monitor / ${scope}`, regressionApl(reports, scope), startTime, endTime);
  }
}

function printStats() {
  const last = shiftDay(endTime.slice(0, 10), -1);
  const window = { first: shiftDay(last, -29), last };
  // Keep eligibility lookback separate from the 30-day Report window in the APL.
  const history = `${shiftDay(last, -180)}T00:00:00Z`;
  const through = `${shiftDay(last, 2)}T00:00:00Z`;

  for (const options of [PUBLIC_STATS, { ...PUBLIC_STATS, floor: 0 }]) {
    const label = options.floor === 0 ? "stats preview" : "/stats";

    print(`${label} / usage`, usageApl(reports, window, options), history, through);

    for (const { apl, name } of countQueries(reports, window, options)) {
      const suffix = options.floor === 0 ? "" : ` / ${name}`;

      print(`${label} / counts${suffix}`, apl, history, through);
    }

    print(`${label} / range hosts`, rangeHostsApl(reports, window, options), history, through);
  }

  print("/stats / gate", gateApl(reports, last, "live"), history, through);
}

await printDashboards();

printStats();
