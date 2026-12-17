import { describe, expect, test } from "bun:test";
import { DEVICE_RPCS } from "@polaris/protocol";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LanguageRequestInputs,
  LanguageSubscriptionInputs,
  RequestInputs,
  SubscriptionInputs,
} from "../../../desktop/src/shared/contract.ts";
import {
  type EntryClassification,
  REQUEST_CLASSIFICATION,
  SUBSCRIPTION_CLASSIFICATION,
} from "./classification.ts";

const methodsDoc = readFileSync(join(import.meta.dir, "../../METHODS.md"), "utf8");

const countsOf = (map: Readonly<Record<string, EntryClassification>>) => {
  const entries = Object.values(map);

  return {
    total: entries.length,
    daemonEnabled: entries.filter((e) => e.origin === "daemon-forwarded" && e.web === "forwarded")
      .length,
    daemonHidden: entries.filter((e) => e.origin === "daemon-forwarded" && e.web === "hidden")
      .length,
    mainLocal: entries.filter((e) => e.origin === "main-computed" && e.web === "browser-local")
      .length,
    mainHidden: entries.filter((e) => e.origin === "main-computed" && e.web === "hidden").length,
  };
};

describe("apps/web/METHODS.md classification", () => {
  test.each([
    ["request", REQUEST_CLASSIFICATION],
    ["subscription", SUBSCRIPTION_CLASSIFICATION],
  ] as const)("every enabled Relay %s only calls Linked Device RPCs", (_, table) => {
    const refused = Object.entries(table).filter(
      ([, entry]) =>
        entry.web === "forwarded" &&
        (!entry.rpcs?.length || entry.rpcs.some((rpc) => DEVICE_RPCS[rpc] !== "device"))
    );

    expect(refused.map(([method]) => method)).toEqual([]);
  });

  test("every RequestInputs method is classified and listed in METHODS.md with matching counts", () => {
    const methods = Object.keys(RequestInputs).sort();
    const classified = Object.keys(REQUEST_CLASSIFICATION).sort();

    expect(classified).toEqual(methods);

    const missing = methods.filter((m) => !methodsDoc.includes(`| \`${m}\` |`));

    expect(missing).toEqual([]);

    const c = countsOf(REQUEST_CLASSIFICATION);

    expect(methodsDoc).toContain(
      `| Requests (\`RequestInputs\`) | ${c.total} | ${c.daemonEnabled} | ${c.daemonHidden} | ${c.mainLocal} | ${c.mainHidden} |`
    );
  });

  test("every SubscriptionInputs kind is classified and listed in METHODS.md with matching counts", () => {
    const kinds = Object.keys(SubscriptionInputs).sort();
    const classified = Object.keys(SUBSCRIPTION_CLASSIFICATION).sort();

    expect(classified).toEqual(kinds);

    const missing = kinds.filter((k) => !methodsDoc.includes(`| \`${k}\` |`));

    expect(missing).toEqual([]);

    const c = countsOf(SUBSCRIPTION_CLASSIFICATION);

    expect(methodsDoc).toContain(
      `| Subscriptions (\`SubscriptionInputs\`) | ${c.total} | ${c.daemonEnabled} | ${c.daemonHidden} | ${c.mainLocal} | ${c.mainHidden} |`
    );
  });

  test("each METHODS.md row names its origin and Web App availability, including IPC aliases", () => {
    const origins = { "daemon-forwarded": "Daemon-forwarded", "main-computed": "Computed in main" };

    const labels = {
      forwarded: "Forwarded over Relay",
      "browser-local": "Browser-local",
      hidden: "Unsupported",
    };

    const subscriptions = methodsDoc.indexOf("## Subscriptions (");

    for (const [table, section] of [
      [REQUEST_CLASSIFICATION, methodsDoc.slice(0, subscriptions)],
      [SUBSCRIPTION_CLASSIFICATION, methodsDoc.slice(subscriptions)],
    ] as const) {
      const wrong = Object.entries(table).filter(([method, entry]) => {
        const status =
          entry.hiddenBy === undefined ? labels[entry.web] : `Hidden (\`${entry.hiddenBy}\`)`;

        return !section.includes(`| \`${method}\` | ${origins[entry.origin]} | ${status} |`);
      });

      expect(wrong.map(([method]) => method)).toEqual([]);
    }
  });

  test("revoking a Remote Agent is computed in main, through the Account", () => {
    expect(REQUEST_CLASSIFICATION["remoteAgents.revoke"]).toMatchObject({
      origin: "main-computed",
      web: "hidden",
      hiddenBy: "machines",
    });
  });

  test("managing browser access and announcements stays Desktop App only", () => {
    for (const classification of [
      REQUEST_CLASSIFICATION["webAppAccess.acknowledge"],
      REQUEST_CLASSIFICATION["webAppAccess.approveRecovery"],
      REQUEST_CLASSIFICATION["webAppAccess.disable"],
      REQUEST_CLASSIFICATION["webAppAccess.enable"],
      REQUEST_CLASSIFICATION["webAppAccess.status"],
      SUBSCRIPTION_CLASSIFICATION["webAppAccess.announcements"],
    ]) {
      expect(classification).toMatchObject({
        origin: "main-computed",
        web: "hidden",
        hiddenBy: "accounts",
      });
    }
  });

  test("optional LanguageApi methods and subscriptions are documented as hidden", () => {
    const langReqs = Object.keys(LanguageRequestInputs);
    const langSubs = Object.keys(LanguageSubscriptionInputs);

    for (const method of langReqs) expect(methodsDoc).toContain(`\`${method}\``);

    for (const kind of langSubs) expect(methodsDoc).toContain(`\`${kind}\``);

    expect(methodsDoc).toContain(
      `| Optional \`PolarisApi.languages\` requests | ${langReqs.length} | 0 | ${langReqs.length} | 0 | 0 |`
    );
    expect(methodsDoc).toContain(
      `| Optional \`PolarisApi.languages\` subscriptions | ${langSubs.length} | 0 | ${langSubs.length} | 0 | 0 |`
    );
  });
});
