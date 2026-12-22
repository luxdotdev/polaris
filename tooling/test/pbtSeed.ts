/**
 * Test preload: Tear property tests draw a random seed unless `PBT_SEED` is set, so set a fixed one.
 * `POLARIS_PBT_SEED` overrides it, as for fast-check (`apps/daemon/src/verification/pbt.ts`).
 */
const given = process.env.POLARIS_PBT_SEED?.trim();

process.env.PBT_SEED ??= given && /^\d+$/.test(given) ? given : "1740";
