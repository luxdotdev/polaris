import { decodeFeedbackRecord, feedbackRecordR2Key, type FeedbackRecord } from "@polaris/feedback";
import { describe, expect, test } from "bun:test";
import type { WideEvent } from "../../../../../lib/log";
import type { WeeklyDigestData } from "./aggregate";
import { createFeedbackDigestHandler } from "./handler";
import type { DigestBucket } from "./r2";

const CRON_SECRET = "cron-secret-value";

function authorizedRequest(): Request {
  return new Request("https://polaris.lux.dev/api/feedback/digest", {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

function makeRecord(overrides: {
  id: string;
  receivedAt: string;
  expiresAt?: string;
  status: FeedbackRecord["status"];
  text: string;
  classification?: FeedbackRecord["classification"];
  issueDraft?: FeedbackRecord["issueDraft"];
  linear?: FeedbackRecord["linear"];
}): FeedbackRecord {
  return decodeFeedbackRecord({
    schemaVersion: 1,
    id: overrides.id,
    receivedAt: overrides.receivedAt,
    expiresAt: overrides.expiresAt ?? "2027-06-30T14:00:00.000Z",
    status: overrides.status,
    text: overrides.text,
    sender: { kind: "anonymous" },
    context: {
      appVersion: "0.14.2",
      channel: "stable",
      client: "desktop",
      os: "darwin",
      arch: "arm64",
      performanceClass: "mid",
      view: "orchestrate",
    },
    crashSignature: null,
    diagnostics: null,
    classification: overrides.classification ?? null,
    issueDraft: overrides.issueDraft ?? null,
    linear: overrides.linear ?? null,
  });
}

function createMutableDigestStore(initial: readonly FeedbackRecord[] = []) {
  const objects = new Map<string, { text: string; etag: string }>();
  let version = 0;

  const upsertRecord = (record: FeedbackRecord) => {
    const key = feedbackRecordR2Key(record.receivedAt, record.id);

    objects.set(key, { text: JSON.stringify(record), etag: `v${++version}` });
  };

  const deleteRecord = (record: FeedbackRecord) => {
    objects.delete(feedbackRecordR2Key(record.receivedAt, record.id));
  };

  for (const record of initial) upsertRecord(record);

  const bucket: DigestBucket = {
    async list(prefix) {
      return [...objects.keys()].filter((key) => key.startsWith(prefix));
    },
    async get(key) {
      const entry = objects.get(key);

      return entry
        ? { text: entry.text, etag: entry.etag, uploadedAt: "2026-12-14T14:00:00.000Z" }
        : null;
    },
    async put(key, text, condition) {
      const existing = objects.get(key);

      if (condition === "create" ? existing !== undefined : existing?.etag !== condition.etag)
        return false;
      objects.set(key, { text, etag: `v${++version}` });

      return true;
    },
  };

  return { bucket, upsertRecord, deleteRecord };
}

function createHarness(
  bucket: DigestBucket,
  getNow: () => number,
  options: { readonly failSend?: () => boolean } = {}
) {
  const delivered: WeeklyDigestData[] = [];

  const handler = createFeedbackDigestHandler({
    cronSecret: CRON_SECRET,
    store: () => bucket,
    summarize: async (digest) => `Summary for ${digest.counts.feedback} item(s).`,
    sender: () => ({
      send: async (digest) => {
        if (options.failSend?.()) throw new Error("SES unavailable");
        delivered.push(digest);
      },
    }),
    now: getNow,
  });

  const run = async () => {
    const event: WideEvent = {};
    const response = await handler(authorizedRequest(), event);

    return { response, event };
  };

  return { delivered, run };
}

describe("digest cutoff watermark and pending carry-forward", () => {
  test("delivers feedback received just before cron and classified just after in exactly one digest", async () => {
    // Week 1 cron at 14:00Z (cutoff 13:55Z): one item inside cutoff lag, two pre-cutoff still in "received".
    const lateLagPraise = makeRecord({
      id: "2026-12-14_00000000-0000-4000-8000-000000000001",
      receivedAt: "2026-12-14T13:59:50.000Z",
      status: "received",
      text: "Just-before-cron praise that finishes classifying seconds later.",
    });

    const slowWorkflowOther = makeRecord({
      id: "2026-12-14_00000000-0000-4000-8000-000000000002",
      receivedAt: "2026-12-14T13:50:00.000Z",
      status: "received",
      text: "Slow-workflow other note that was still received when cron crossed cutoff.",
    });

    const slowWorkflowSpam = makeRecord({
      id: "2026-12-14_00000000-0000-4000-8000-000000000003",
      receivedAt: "2026-12-14T13:51:00.000Z",
      status: "received",
      text: "Buy cheap clicks",
    });

    const normalWeek1Praise = makeRecord({
      id: "2026-12-10_00000000-0000-4000-8000-000000000004",
      receivedAt: "2026-12-10T10:00:00.000Z",
      status: "classified",
      text: "Normal week 1 praise.",
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
    });

    const store = createMutableDigestStore([
      lateLagPraise,
      slowWorkflowOther,
      slowWorkflowSpam,
      normalWeek1Praise,
    ]);

    let nowMs = Date.parse("2026-12-14T14:00:00.000Z");
    const harness = createHarness(store.bucket, () => nowMs);

    // Run 1: delivers only normalWeek1Praise; carries slowWorkflow* forward; leaves lateLagPraise after watermark.
    const run1 = await harness.run();

    expect(run1.response.status).toBe(200);
    expect(harness.delivered).toHaveLength(1);
    expect(harness.delivered[0]?.praiseAndOther.map((item) => item.id)).toEqual([
      normalWeek1Praise.id,
    ]);

    // Workflows finish shortly after Run 1.
    store.upsertRecord({
      ...lateLagPraise,
      status: "classified",
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
    });
    store.upsertRecord({
      ...slowWorkflowOther,
      status: "classified",
      classification: { kind: "Other", severity: "low", spam: false, area: null },
    });
    store.upsertRecord({
      ...slowWorkflowSpam,
      status: "dropped-spam",
      classification: { kind: "Other", severity: "low", spam: true, area: null },
    });

    // Run 2 (next Monday): delivers both non-spam raced items and drops the spam item.
    nowMs = Date.parse("2026-12-21T14:00:00.000Z");
    const run2 = await harness.run();

    expect(run2.response.status).toBe(200);
    expect(harness.delivered).toHaveLength(2);
    expect(harness.delivered[1]?.praiseAndOther.map((item) => item.id)).toEqual([
      lateLagPraise.id,
      slowWorkflowOther.id,
    ]);

    // Run 3 (week after, no new feedback): neither raced item is duplicated.
    nowMs = Date.parse("2026-12-28T14:00:00.000Z");
    const run3 = await harness.run();

    expect(run3.response.status).toBe(200);
    expect(await run3.response.json()).toEqual({
      sent: false,
      reason: "empty_week",
      counts: { feedback: 0, issuesFiled: 0, duplicates: 0, praiseAndOther: 0 },
    });
    expect(harness.delivered).toHaveLength(2);
  });

  test("preserves exact once-only delivery across positive, negative, and delayed wall-clock drift", async () => {
    // Run 1 late (14:07Z -> 14:02Z), Run 2 early (13:58Z -> 13:53Z), Run 3 late (14:12Z -> 14:07Z).
    const beforeRun1 = makeRecord({
      id: "2026-12-14_00000000-0000-4000-8000-000000000011",
      receivedAt: "2026-12-14T14:01:59.000Z",
      status: "classified",
      text: "Just before run 1 watermark",
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
    });

    const onRun1 = makeRecord({
      id: "2026-12-14_00000000-0000-4000-8000-000000000012",
      receivedAt: "2026-12-14T14:02:00.000Z",
      status: "classified",
      text: "Exactly on run 1 watermark (belongs to run 2)",
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
    });

    const beforeRun2 = makeRecord({
      id: "2026-12-21_00000000-0000-4000-8000-000000000013",
      receivedAt: "2026-12-21T13:52:59.000Z",
      status: "classified",
      text: "Just before early run 2 watermark",
      classification: { kind: "Other", severity: "low", spam: false, area: null },
    });

    const onRun2 = makeRecord({
      id: "2026-12-21_00000000-0000-4000-8000-000000000014",
      receivedAt: "2026-12-21T13:53:00.000Z",
      status: "classified",
      text: "Exactly on early run 2 watermark (belongs to run 3)",
      classification: { kind: "Other", severity: "low", spam: false, area: null },
    });

    const beforeRun3 = makeRecord({
      id: "2026-12-28_00000000-0000-4000-8000-000000000015",
      receivedAt: "2026-12-28T14:06:59.000Z",
      status: "classified",
      text: "Just before late run 3 watermark",
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
    });

    const records = [beforeRun1, onRun1, beforeRun2, onRun2, beforeRun3];

    const store = createMutableDigestStore(records);
    let nowMs = Date.parse("2026-12-14T14:07:00.000Z");
    const harness = createHarness(store.bucket, () => nowMs);

    await harness.run();

    // Negative clock jump before watermark: must not regress watermark or duplicate run 1 items.
    nowMs = Date.parse("2026-12-14T14:04:00.000Z");
    const skewed = await harness.run();

    expect(await skewed.response.json()).toEqual({
      sent: false,
      reason: "empty_week",
      counts: { feedback: 0, issuesFiled: 0, duplicates: 0, praiseAndOther: 0 },
    });

    // Run 2 (early)
    nowMs = Date.parse("2026-12-21T13:58:00.000Z");
    await harness.run();

    // Run 3 (late)
    nowMs = Date.parse("2026-12-28T14:12:00.000Z");
    await harness.run();

    expect(harness.delivered).toHaveLength(3);
    expect(harness.delivered[0]?.praiseAndOther.map((item) => item.id)).toEqual([beforeRun1.id]);
    expect(harness.delivered[1]?.praiseAndOther.map((item) => item.id)).toEqual([
      onRun1.id,
      beforeRun2.id,
    ]);
    expect(harness.delivered[2]?.praiseAndOther.map((item) => item.id)).toEqual([
      beforeRun3.id,
      onRun2.id,
    ]);

    const seenAcrossAllRuns = harness.delivered.flatMap((d) =>
      d.praiseAndOther.map((item) => item.id)
    );

    expect(seenAcrossAllRuns).toHaveLength(records.length);
    expect(new Set(seenAcrossAllRuns).size).toBe(records.length);
  });

  test("does not advance watermark when delivery fails, and skips duplicate back-to-back runs after success", async () => {
    const praise = makeRecord({
      id: "2026-12-11_00000000-0000-4000-8000-000000000021",
      receivedAt: "2026-12-11T12:00:00.000Z",
      status: "classified",
      text: "Keep up the speed improvements.",
      classification: { kind: "Praise", severity: "low", spam: false, area: null },
    });

    const store = createMutableDigestStore([praise]);
    let failSend = true;
    const nowMs = Date.parse("2026-12-14T14:00:00.000Z");
    const harness = createHarness(store.bucket, () => nowMs, { failSend: () => failSend });

    const failed = await harness.run();

    expect(failed.response.status).toBe(503);
    expect(harness.delivered).toHaveLength(0);

    // Retry succeeds and persists watermark.
    failSend = false;
    const succeeded = await harness.run();

    expect(succeeded.response.status).toBe(200);
    expect(harness.delivered).toHaveLength(1);

    // Duplicate cron invocation immediately after does not re-send.
    const duplicate = await harness.run();

    expect(duplicate.response.status).toBe(200);
    expect(await duplicate.response.json()).toEqual({
      sent: false,
      reason: "empty_week",
      counts: { feedback: 0, issuesFiled: 0, duplicates: 0, praiseAndOther: 0 },
    });
    expect(harness.delivered).toHaveLength(1);
  });

  test("prunes deleted pending items and delivers carried-forward filed issues once", async () => {
    const pendingIssue = makeRecord({
      id: "2026-12-14_00000000-0000-4000-8000-000000000031",
      receivedAt: "2026-12-14T13:45:00.000Z",
      status: "received",
      text: "Editor tab flickers on resize",
    });

    const pendingDeleted = makeRecord({
      id: "2026-12-14_00000000-0000-4000-8000-000000000032",
      receivedAt: "2026-12-14T13:46:00.000Z",
      status: "received",
      text: "User later requested deletion before classification finished",
    });

    const store = createMutableDigestStore([pendingIssue, pendingDeleted]);
    let nowMs = Date.parse("2026-12-14T14:00:00.000Z");
    const harness = createHarness(store.bucket, () => nowMs);

    // Week 1: empty digest, but both pending items are saved in state.
    const run1 = await harness.run();

    expect(await run1.response.json()).toEqual({
      sent: false,
      reason: "empty_week",
      counts: { feedback: 0, issuesFiled: 0, duplicates: 0, praiseAndOther: 0 },
    });

    // One gets filed in Linear; the other is deleted on account request.
    store.upsertRecord({
      ...pendingIssue,
      status: "filed",
      classification: { kind: "Bug", severity: "medium", spam: false, area: "Editor" },
      issueDraft: {
        title: "Editor tab flickers on resize",
        summary: "Tab flickers during resize.",
      },
      linear: {
        issueId: "ENG-1801",
        issueUrl: "https://linear.app/luxdev/issue/ENG-1801",
        duplicateOf: null,
        duplicateMatch: null,
        labels: ["Feedback", "Editor"],
        filedAt: "2026-12-14T14:02:00.000Z",
      },
    });
    store.deleteRecord(pendingDeleted);

    // Week 2: delivers ENG-1801 once and clears both entries from pending.
    nowMs = Date.parse("2026-12-21T14:00:00.000Z");
    const run2 = await harness.run();

    expect(run2.response.status).toBe(200);
    expect(harness.delivered).toHaveLength(1);
    expect(harness.delivered[0]?.issues.map((issue) => issue.issueId)).toEqual(["ENG-1801"]);

    // Week 3: ENG-1801 is not re-sent.
    nowMs = Date.parse("2026-12-28T14:00:00.000Z");
    const run3 = await harness.run();

    expect(await run3.response.json()).toEqual({
      sent: false,
      reason: "empty_week",
      counts: { feedback: 0, issuesFiled: 0, duplicates: 0, praiseAndOther: 0 },
    });
    expect(harness.delivered).toHaveLength(1);
  });
});
