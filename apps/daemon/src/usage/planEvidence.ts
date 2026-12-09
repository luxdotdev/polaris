import { newerPlan, PlanEvidence } from "@polaris/protocol";
import { Array as Arr, Schema } from "effect";
import { accountKey } from "./sources/cache.ts";
import type { UsageWriter } from "./writer.ts";

const json = Schema.fromJsonString(PlanEvidence);

const decode = Schema.decodeUnknownOption(json);

const encode = Schema.encodeSync(json);

/** A named observation outlives the source's window inventory (ADR 0130). */
export const planEvidenceIndex = () => {
  const plans = new Map<string, PlanEvidence>();

  return {
    load: (writer: UsageWriter) => {
      for (const plan of Arr.getSomes(writer.planEvidence().map((value) => decode(value))))
        plans.set(accountKey(plan), plan);
    },
    all: () => [...plans.values()],
    record: (plan: PlanEvidence, writer: UsageWriter) => {
      const key = accountKey(plan);
      const previous = plans.get(key);

      if (previous !== undefined && !newerPlan(plan, previous)) return false;
      writer.putMeta(`plan-evidence:${key}`, encode(plan));
      plans.set(key, plan);

      return true;
    },
  };
};
