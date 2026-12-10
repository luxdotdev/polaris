/** Preview fallback when the stats source is missing or cannot answer. */
export function NoSource() {
  return (
    <p className="text-site-muted py-12 text-[15px] leading-6">
      No stats figures are available. Check <code>TELEMETRY_AXIOM_QUERY_TOKEN</code> and{" "}
      <code>TELEMETRY_AXIOM_DATASET</code>, or try again later.
    </p>
  );
}
