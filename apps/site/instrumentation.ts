/** Runs once per server start: says why the telemetry dashboards are off, never failing the site. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { gateStartupWarning } = await import("./lib/telemetry/adminSession");
  const warning = gateStartupWarning(process.env);

  if (warning !== null) console.warn(warning);
}
