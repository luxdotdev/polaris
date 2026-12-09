/** A preview page with no stats source: production without the Axiom stats query token. */
export function NoSource() {
  return (
    <p className="text-site-muted py-12 text-[15px] leading-6">
      No stats source is configured. Set <code>POLARIS_STATS_AXIOM_TOKEN</code> and{" "}
      <code>POLARIS_STATS_AXIOM_DATASET</code>.
    </p>
  );
}
