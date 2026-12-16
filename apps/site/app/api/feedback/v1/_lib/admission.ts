import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR,
  FEEDBACK_ANONYMOUS_RATE_LIMIT_PER_HOUR,
  FEEDBACK_ANONYMOUS_TOTAL_PER_HOUR,
  FEEDBACK_CHALLENGE_LIFETIME_MS,
  type StoredFeedbackSender,
} from "@polaris/feedback";
import { sourceIdentity, type LimitStore } from "../../../email/_lib/limiter";
import { badProof, failure, unavailable } from "./http";

export interface Admission {
  limits: LimitStore;
  secret: string;
  dry?: boolean;
}

const hour = 3600_000;

const budgets = {
  challenge: { host: 40, network: 200, total: 1000 },
  signed: { host: FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR, network: 100, total: 400 },
  anonymous: {
    host: FEEDBACK_ANONYMOUS_RATE_LIMIT_PER_HOUR,
    network: 25,
    total: FEEDBACK_ANONYMOUS_TOTAL_PER_HOUR,
  },
};

const limited = () =>
  failure(429, {
    code: "rate_limited",
    error: "Too many Feedback requests.",
    fix: "Try again in an hour.",
    retryAfterSeconds: 3600,
  });

const mac = (env: Admission, value: string) =>
  createHmac("sha256", env.secret).update(value).digest("hex");

const prefix = (env: Admission) => `polaris:feedback:v1:${env.dry ? "dry" : "live"}`;

async function within(env: Admission, key: string, budget: number) {
  return (await env.limits.increment(`${prefix(env)}:${key}`, hour)).count <= budget;
}

async function admit(env: Admission, request: Request, lane: keyof typeof budgets) {
  const source = sourceIdentity(request.headers, true);

  if (!source) return unavailable();
  const scope = mac(env, `source:${source.host}`);
  const network = mac(env, `network:${source.network}`);
  const budget = budgets[lane];

  if (
    !(await within(env, `${lane}:host:${scope}`, budget.host)) ||
    !(await within(env, `${lane}:network:${network}`, budget.network)) ||
    !(await within(env, `${lane}:total`, budget.total))
  )
    return limited();

  return scope;
}

function challengeMac(env: Admission, scope: string, value: string) {
  return mac(env, `${prefix(env)}:challenge:${scope}:${value}`);
}

export async function issueChallenge(env: Admission, request: Request, now: () => number) {
  const scope = await admit(env, request, "challenge");

  if (scope instanceof Response) return scope;
  const value = `${now()}.${randomBytes(16).toString("hex")}`;
  const challenge = `${value}.${challengeMac(env, scope, value)}`;

  return Response.json({ challenge }, { headers: { "cache-control": "no-store" } });
}

export async function begin(env: Admission, request: Request, now: () => number) {
  const statement = request.headers.get("feedback-statement");
  const scope = await admit(env, request, statement === null ? "anonymous" : "signed");

  if (scope instanceof Response) return scope;
  const challenge = request.headers.get("feedback-challenge") ?? "";
  const match = /^(\d{13}\.[0-9a-f]{32})\.([0-9a-f]{64})$/.exec(challenge);

  if (!match?.[1] || !match[2]) return badProof();
  const expected = challengeMac(env, scope, match[1]);

  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(match[2]))) return badProof();
  const issued = Number(challenge.slice(0, 13));
  const expires = issued + FEEDBACK_CHALLENGE_LIFETIME_MS;
  const time = now();

  if (time < issued || time >= expires) return badProof();

  async function consume(kind: "feedback" | "diagnostics", sender: StoredFeedbackSender) {
    // Spend the stamp's entire challenge slot, even if another valid nonce exists for this input.
    const key = `${prefix(env)}:spent:${mac(env, `${kind}:${challenge}`)}`;

    if (now() >= expires || !(await env.limits.claim(key, FEEDBACK_CHALLENGE_LIFETIME_MS)))
      return badProof();

    if (sender.kind === "anonymous") return scope;
    const account = mac(env, `account:${sender.personId}`);

    if (!(await within(env, `account:${account}`, FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR)))
      return limited();

    return account;
  }

  return { statement, challenge, time, consume };
}
