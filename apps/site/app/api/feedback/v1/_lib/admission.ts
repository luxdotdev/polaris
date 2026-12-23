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

const attempts = {
  challenge: { host: 40, network: 200 },
  signed: { host: FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR, network: 100 },
  anonymous: { host: FEEDBACK_ANONYMOUS_RATE_LIMIT_PER_HOUR, network: 25 },
};

/** The deployment ceilings refill this often, so reaching one never closes Feedback for an hour. */
const ceilingWindow = hour / 5;

/** Requests with a verified proof admitted per `ceilingWindow`, across all sources (V-461). */
const ceilings = { account: 80, anonymous: FEEDBACK_ANONYMOUS_TOTAL_PER_HOUR / 5 };

const limited = (window = hour) =>
  failure(429, {
    code: "rate_limited",
    error: "Too many Feedback requests.",
    fix: window === hour ? "Try again in an hour." : "Try again in a few minutes.",
    retryAfterSeconds: window / 1000,
  });

const mac = (env: Admission, value: string) =>
  createHmac("sha256", env.secret).update(value).digest("hex");

const prefix = (env: Admission) => `polaris:feedback:v1:${env.dry ? "dry" : "live"}`;

const counter = (env: Admission, key: string) => `${prefix(env)}:${key}`;

async function within(env: Admission, key: string, budget: number, window = hour) {
  return (await env.limits.increment(counter(env, key), window)).count <= budget;
}

/** Charges the source, then its network once `valid` holds for the source's scope. */
async function admit(
  env: Admission,
  request: Request,
  lane: keyof typeof attempts,
  valid: (scope: string) => boolean = () => true
) {
  const source = sourceIdentity(request.headers, true);

  if (!source) return unavailable();
  const scope = mac(env, `source:${source.host}`);
  const network = mac(env, `network:${source.network}`);
  const budget = attempts[lane];

  if (!(await within(env, `${lane}:host:${scope}`, budget.host))) return limited();

  if (!valid(scope)) return badProof();

  if (!(await within(env, `${lane}:network:${network}`, budget.network))) return limited();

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

/** The expiry of a challenge this deployment signed for `scope`, or null when it isn't valid now. */
function challengeExpiry(env: Admission, scope: string, challenge: string, time: number) {
  const match = /^(\d{13}\.[0-9a-f]{32})\.([0-9a-f]{64})$/.exec(challenge);

  if (!match?.[1] || !match[2]) return null;
  const expected = challengeMac(env, scope, match[1]);

  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(match[2]))) return null;
  const issued = Number(challenge.slice(0, 13));
  const expires = issued + FEEDBACK_CHALLENGE_LIFETIME_MS;

  return time < issued || time >= expires ? null : expires;
}

export async function begin(env: Admission, request: Request, now: () => number) {
  const statement = request.headers.get("feedback-statement");
  const challenge = request.headers.get("feedback-challenge") ?? "";
  const time = now();
  let expires = 0;

  const scope = await admit(env, request, statement === null ? "anonymous" : "signed", (source) => {
    expires = challengeExpiry(env, source, challenge, time) ?? 0;

    return expires > 0;
  });

  if (scope instanceof Response) return scope;

  /** Call only after the proof and any statement verify: this is what spends a deployment ceiling. */
  async function consume(kind: "feedback" | "diagnostics", sender: StoredFeedbackSender) {
    // Spend the stamp's entire challenge slot, even if another valid nonce exists for this input.
    const key = `${prefix(env)}:spent:${mac(env, `${kind}:${challenge}`)}`;

    if (now() >= expires || !(await env.limits.claim(key, FEEDBACK_CHALLENGE_LIFETIME_MS)))
      return badProof();

    const account = sender.kind === "account" ? mac(env, `account:${sender.personId}`) : null;

    if (
      account !== null &&
      !(await within(env, `account:${account}`, FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR))
    )
      return limited();

    if (!(await within(env, `ceiling:${sender.kind}`, ceilings[sender.kind], ceilingWindow))) {
      // Others filled the ceiling, so this sender keeps their send. The slot is freed last: until
      // then a retry of the same proof can't be charged beside this one.
      if (account !== null) await env.limits.refund(counter(env, `account:${account}`), hour);
      await env.limits.release(key);

      return limited(ceilingWindow);
    }

    return account ?? scope;
  }

  return { statement, challenge, time, consume };
}
