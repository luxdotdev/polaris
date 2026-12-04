import { expect, test } from "bun:test";
import { VulnerabilityFeedItem, VulnerabilityId, VulnerabilityList } from "@polaris/protocol";
import { fixtureSweeps, fixtureVulnerabilities, patchVulnerability } from "../preview/records.ts";
import { EMPTY_BOOK, foldFeed } from "./feed.ts";

const NOW = Date.now();

test("a record merged into another leaves the list; a changed one replaces its old self", () => {
  const records = fixtureVulnerabilities(NOW);

  const book = foldFeed(
    EMPTY_BOOK,
    VulnerabilityFeedItem.cases.Snapshot.make({
      list: new VulnerabilityList({ vulnerabilities: records, sweeps: fixtureSweeps(NOW) }),
    })
  );

  const [first, second] = records;

  if (first === undefined || second === undefined) throw new Error("fixtures are missing");

  const next = foldFeed(
    book,
    VulnerabilityFeedItem.cases.Changed.make({
      vulnerabilities: [
        patchVulnerability(second, { mergedInto: first.id }),
        patchVulnerability(first, { title: "Share ids are guessable" }),
      ],
      sweeps: [],
    })
  );

  expect(next.vulnerabilities.map((v) => v.id)).not.toContain(second.id);
  expect(next.vulnerabilities.find((v) => v.id === VulnerabilityId.make("V-1"))?.title).toBe(
    "Share ids are guessable"
  );
  expect(next.vulnerabilities).toHaveLength(records.length - 1);
});
