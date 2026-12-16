# Feedback admission (ENG-1674, ADR 0145)

Use `/api/feedback/v1` as the base, or `/api/feedback/v1/dry-run` for development. Both require Vercel's trusted source header, `FEEDBACK_RATE_LIMIT_SECRET` and the shared, non-evicting Upstash limiter. Dry runs use a separate counter and challenge namespace; they don't access R2 or start a Workflow. Live ingest also requires `FEEDBACK_INGEST_ENABLED=1` and the private Feedback bucket.

## One send

1. GET the base, decode `decodeFeedbackChallenge(await response.json()).challenge` with `@polaris/feedback`, then send `Feedback-Challenge: <challenge>` on both POSTs. The server signs a random nonce, issue time, source and live/dry mode. The challenge expires in 15 minutes. Don't log the challenge, statements or bodies.
2. If attaching diagnostics, compute the reference from the exact compact JSON bytes (at most 2 MiB). For an Account, get a statement with `accounts.statementFor(accountId, diagnosticsStatementBinding(ref, challenge))`; otherwise use `null`. POST the bytes to `<base>/diagnostics/<bundleId>` with `Feedback-Proof: <JSON stamp>` from `solveDiagnosticsBundleProofOfWork(ref, challenge, statement)`. Include `Feedback-Statement: <JWT>` only for an Account. Attach the reference only after `204`.
3. Build the unsigned Feedback (including `submittedAt` and any attachments, excluding `sender` and `pow`). For an Account, get a **new** statement with `accounts.statementFor(accountId, feedbackStatementBinding(unsigned, challenge))`. Add `sender: { kind: "account", statement }` and send the same JWT as `Feedback-Statement`. Anonymous Feedback has `sender: { kind: "anonymous" }` and no statement header. Solve `solveFeedbackProofOfWork(payloadWithSender, challenge)` and add `pow`. POST to the base (32 KiB maximum). Success is `202 { id }`.

The Account Server signs the domain-separated SHA-256 commitment as `cnf.noiseKey`, not a relay key. Feedback requires the pinned issuer and audience, EdDSA, a lifetime of at most 15 minutes and age at most 10 minutes. No device key is requested or stored. Each verified proof spends one slot (upload or Feedback) with a 15-minute Redis `SET NX` claim on the keyed hash of its operation and challenge. Reusing a slot, even with a second nonce, returns `400 bad_proof`. On an interrupted send, obtain a fresh challenge and solve again. A new Feedback submission is not deduplicated against a previous one whose acknowledgement was lost.

## Hourly budgets

Before reading a body, checking a proof or contacting the JWKS, charge one attempt in each applicable bucket. POSTs share budgets with uploads, including invalid requests. A source is an IPv4 address or IPv6 /64; a network is an IPv4 /24 or IPv6 /48. The signed lane requires a valid statement before accepting anything. A verified Account also has 20 requests per hour across all sources. Redis failures fail closed.

| Request | Source | Network | Deployment |
| --- | ---: | ---: | ---: |
| Challenge GET | 40 | 200 | 1,000 |
| Anonymous POST | 5 | 25 | 100 |
| POST with statement | 20 | 100 | 400 |

The anonymous ceiling allows twenty sources to use a full budget each hour while bounding live spend to at most 100 Workflow starts or 200 MiB of uploads per hour, even across unrelated networks. The wider signed lane leaves room for signed-in users during anonymous bursts. Keep the Vercel Firewall on the entire prefix, including GET and dry runs.

## Retention

Apply [the lifecycle rules](../_lib/store/r2-lifecycle.json). The immutable receipt and Account deletion index expire after 180 days. A diagnostics reference carries only `bundleId`, `sha256Hex`, `byteLength`, `r2Key` and `expiresAt`; the separate bundle expires after 30 days. Workflow writes classification and the Linear link to `triage/v1/` only. The R2 reader joins those results onto existing receipts. Allow 23 hours after receipt for updates; the 179-day sidecar rule leaves an hour of margin and never extends receipt retention. For Account deletion remove the receipt, its indexed `triageKey`, diagnostics object if present, then the index entry.
