/** What a review Task's paired Sweeps agree on, as its Lead reads it in status. */
import {
  type AgreementEntry,
  type Constellation,
  rankVulnerabilities,
  type SweepAgreement,
  sweepAgreements,
  type Task,
} from "@polaris/protocol";
import { listed, type VulnerabilityBooks } from "../../store/vulnerabilities.ts";
import { frameInline } from "../delivery/framing.ts";
import { pairedOf } from "./declare.ts";

/** The agreements of this Constellation's review Tasks, ranked as the Vulnerabilities view does. */
export const constellationAgreements = (
  books: VulnerabilityBooks | undefined,
  graph: Pick<Constellation, "id" | "workspaceId">
): ReadonlyArray<SweepAgreement> => {
  const book = books?.get(graph.workspaceId);

  if (book === undefined) return [];

  const sweeps = [...book.sweeps.values()].filter(
    (sweep) => sweep.pairing?.constellationId === graph.id
  );

  return sweeps.length === 0 ? [] : sweepAgreements(rankVulnerabilities(listed(book)), sweeps);
};

const LISTED = 12;

const ids = (entries: ReadonlyArray<AgreementEntry>) =>
  `${entries
    .slice(0, LISTED)
    .map((entry) => entry.vulnerabilityId)
    .join(", ")}${entries.length > LISTED ? ", …" : ""}`;

const disagreement = (agreement: SweepAgreement, entry: AgreementEntry) =>
  `${entry.vulnerabilityId} (${entry.foundBy
    .map((find) => {
      const side = agreement.sides.find((s) => s.worker === find.worker);

      return `${side === undefined ? find.worker : `${side.harness} ${frameInline(side.model)}${side.daybreak ? " · Daybreak" : ""}`}: ${find.severity}`;
    })
    .join(", ")})`;

const everyPair = (agreement: SweepAgreement) => (agreement.pairs === 2 ? "both" : "every pair");

const count = (found: ReadonlyArray<AgreementEntry>, by: string) =>
  found.length === 0 ? [] : [`    Found by ${by} (${found.length}): ${ids(found)}`];

/** The lines under a paired Sweeps review Task; none for any other Task. */
export const agreementLines = (
  task: Task,
  agreements: ReadonlyArray<SweepAgreement> | undefined
): ReadonlyArray<string> => {
  if (pairedOf(task) === null) return [];

  const agreement = agreements?.find((a) => a.taskId === task.id);

  if (agreement === undefined) return ["  Agreement: no pair has started a Sweep yet."];

  const of = (found: AgreementEntry["found"]) => agreement.entries.filter((e) => e.found === found);
  const disagreed = agreement.entries.filter((entry) => entry.severityDisagreement);
  const swept = agreement.sides.filter((side) => side.finished).length;

  return [
    `  Agreement · ${swept} of ${agreement.pairs} pairs finished${agreement.settled ? "" : " · not final"}${agreement.partitioned ? " · the pairs swept different parts, so a flaw only one found is expected" : ""}`,
    ...count(of("all"), everyPair(agreement)),
    ...count(of("some"), agreement.pairs === 2 ? "one" : "some"),
    ...count(of("pending"), "fewer so far, a pair still sweeping"),
    ...(disagreed.length === 0
      ? []
      : [
          `    Severity disagreements (${disagreed.length}): ${disagreed
            .slice(0, LISTED)
            .map((entry) => disagreement(agreement, entry))
            .join("; ")}`,
        ]),
    ...(agreement.entries.length === 0 ? ["    No pair has recorded a Vulnerability."] : []),
  ];
};
