/**
 * Upserts the regression monitors in Axiom by name:
 * `AXIOM_ADMIN_TOKEN=… TELEMETRY_AXIOM_DATASET=… AXIOM_NOTIFIER_IDS=a,b bun apps/site/scripts/telemetry-monitors.ts [--dry-run]`.
 */
import { Option, Schema } from "effect";
import { regressionMonitors, type AxiomMonitor } from "../app/(internal)/telemetry/_lib/monitor";

const API = "https://api.axiom.co/v2/monitors";

const Listed = Schema.Struct({ id: Schema.String, name: Schema.String });

const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([Schema.Array(Listed), Schema.Struct({ monitors: Schema.Array(Listed) })])
  )
);

const listed = (body: string): ReadonlyArray<typeof Listed.Type> =>
  Option.match(decodeList(body), {
    onNone: () => [],
    onSome: (list) => ("monitors" in list ? list.monitors : list),
  });

async function upsert(token: string, monitor: AxiomMonitor, existingId: string | undefined) {
  const response = await fetch(existingId === undefined ? API : `${API}/${existingId}`, {
    method: existingId === undefined ? "POST" : "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(monitor),
  });

  if (!response.ok) throw new Error(`${monitor.name}: Axiom answered ${response.status}`);
  console.log(`${existingId === undefined ? "created" : "updated"} ${monitor.name}`);
}

async function main() {
  const dataset = process.env.TELEMETRY_AXIOM_DATASET ?? "telemetry-reports";
  const notifiers = (process.env.AXIOM_NOTIFIER_IDS ?? "").split(",").filter((id) => id !== "");
  const monitors = regressionMonitors(dataset, notifiers);

  if (process.argv.includes("--dry-run")) {
    console.log(JSON.stringify(monitors, null, 2));

    return;
  }

  const token = process.env.AXIOM_ADMIN_TOKEN;

  if (token === undefined || token === "") throw new Error("AXIOM_ADMIN_TOKEN is not set");

  const list = await fetch(API, { headers: { Authorization: `Bearer ${token}` } });
  const byName = new Map(listed(await list.text()).map((m) => [m.name, m.id]));

  for (const monitor of monitors) await upsert(token, monitor, byName.get(monitor.name));
}

if (import.meta.main) await main();
