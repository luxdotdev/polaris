import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { pullList, pullRow } from "../../../test/github.testing.ts";
import type { FindingInfo } from "../../review/model/findings.ts";
import { type HeldReview, reviewPlaces } from "./review.ts";

const finding = (
  id: string,
  severity: FindingInfo["severity"],
  status: FindingInfo["status"] = "open"
): FindingInfo => ({
  id,
  path: "api/eligibility.ts",
  lines: { start: 41, end: 44, side: "new" },
  severity,
  confidence: 1,
  title: `Finding ${id}`,
  reason: "",
  status,
});

const held = (patch: Partial<HeldReview>): HeldReview => ({
  pulls: null,
  subject: { kind: "session", hostKey: "local", sessionId: SessionId.make("s1") },
  paths: [],
  findings: [],
  ...patch,
});

const names = (patch: Partial<HeldReview>) => reviewPlaces(held(patch)).map((p) => p.name);

describe("what Review holds, as places (ENG-1365)", () => {
  test("pull requests from every list, each once", () => {
    const retry = pullRow({ id: "PR_42", title: "Retry webhook deliveries" });
    const docs = pullRow({ id: "PR_43", title: "Document the widget lifecycle" });

    const pulls = {
      ...pullList([retry]),
      mine: [docs],
      other: [retry],
      reviewed: [pullRow({ id: "PR_44", title: "Rename the queue" }), docs],
    };

    expect(names({ pulls })).toEqual([
      "Retry webhook deliveries",
      "Document the widget lifecycle",
      "Rename the queue",
    ]);
  });

  test("findings most severe first; resolved ones never, dismissed ones only when Critical", () => {
    const findings = [
      finding("m", "medium"),
      finding("c", "critical", "dismissed"),
      finding("h", "high", "dismissed"),
      finding("x", "low", "resolved"),
    ];

    expect(names({ findings })).toEqual(["Finding c", "Finding m"]);
  });

  test("a file two Turns touched is one place", () => {
    expect(names({ paths: ["src/a.ts", "README.md", "src/a.ts"] })).toEqual(["a.ts", "README.md"]);
  });

  test("with no Review open, only the pull requests are places", () => {
    const patch = { pulls: pullList([pullRow()]), paths: ["src/a.ts"], subject: null };

    expect(names(patch)).toEqual(["Serve on one port"]);
  });

  test("they show only while the Review view does", () => {
    const [place] = reviewPlaces(held({ paths: ["src/a.ts"] }));

    expect(place?.visible({ visibleViews: ["orchestrate"], hostKey: null })).toBe(false);
    expect(place?.visible({ visibleViews: ["review"], hostKey: null })).toBe(true);
  });
});
