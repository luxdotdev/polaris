import { test } from "bun:test";
import { Predicate } from "effect";
import type { LanguageContextIdentity } from "@polaris/protocol";
import { fixture } from "./fixtures.testing.ts";

type Fixture = Awaited<ReturnType<typeof fixture>>;

export function runtimeTest(name: string, run: () => Promise<void>) {
  test(name, run, { timeout: 30_000 });
}

export function settlementFixture(
  ...[mode, graceMs, observeLifecycle, discoveryGate, wrapProcess, treeEdits, options]: Parameters<
    typeof fixture
  >
) {
  return fixture(mode, graceMs, observeLifecycle, discoveryGate, wrapProcess, treeEdits, {
    closeDeadlineMs: 10_000,
    ...options,
  });
}

export async function providerReady(
  f: Fixture,
  clientId: string,
  context: LanguageContextIdentity
) {
  for await (const event of f.broker.watch(clientId, context, AbortSignal.timeout(10_000))) {
    if (Predicate.isTagged(event, "Replaced")) break;

    if ("runtime" in event && Predicate.isTagged(event.runtime, "Ready")) return;
  }

  throw new Error(`Provider did not become Ready for ${clientId}/${context.contextId}`);
}
