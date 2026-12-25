# ENG-1821: opening the Mobile App

The baseline comes first, then [the same after the changes](#after).

`bun apps/mobile/scripts/goLive/main.ts --json …`, what it measures and how: [packages/bench/README.md](../../README.md#opening-the-mobile-app). The raw samples are in `before.json`.

Mac Studio (Mac14,13, Apple M2 Max), Bun 1.4.4, 2026-12-25, 4.6 of 12 cores busy with other work before the run. The product code is `966bdf709`'s: `ddc3f5caf`, the commit measured, adds only the benchmark. 3 Workspaces and 24 idle Agent Sessions per Host, 10 samples a row, so p95 is the slowest.

| Scenario | Hosts | RTT | connected p50 | p95 | Snapshot p50 | p95 | labels shown |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Cold start, keys loaded | 1 | +0 ms | 14 ms | 28 ms | 18 ms | 34 ms | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 1 | +0 ms | 0.0 ms | 0.2 ms | 3.6 ms | 5.6 ms | none |
| Resume, healthy socket, away 5 min | 1 | +0 ms | 4.2 ms | 12 ms | 7.4 ms | 16 ms | Reconnecting 5/10 |
| Resume, silently dead socket, away 30 s | 1 | +0 ms | 8261 ms | 8264 ms | 8265 ms | 8267 ms | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 1 | +0 ms | 3261 ms | 3263 ms | 3264 ms | 3266 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 1 | +0 ms | 499 ms | 583 ms | 502 ms | 586 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 1 | +0 ms | 498 ms | 585 ms | 502 ms | 589 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 1 | +0 ms | 600.0 s | 600.0 s | 600.0 s | 600.0 s | Reconnecting 10/10, Offline 10/10 |
| Cold start, keys loaded | 4 | +0 ms | 15 ms | 19 ms | 21 ms | 25 ms | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 4 | +0 ms | 0.4 ms | 0.8 ms | 6.9 ms | 9.8 ms | none |
| Resume, healthy socket, away 5 min | 4 | +0 ms | 15 ms | 20 ms | 21 ms | 28 ms | Reconnecting 10/10 |
| Resume, silently dead socket, away 30 s | 4 | +0 ms | 8270 ms | 8274 ms | 8275 ms | 8281 ms | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 4 | +0 ms | 3268 ms | 3272 ms | 3273 ms | 3278 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 4 | +0 ms | 550 ms | 618 ms | 552 ms | 623 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 4 | +0 ms | 550 ms | 618 ms | 553 ms | 622 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 4 | +0 ms | 600.0 s | 600.0 s | 600.0 s | 600.0 s | Reconnecting 10/10, Offline 10/10 |
| Cold start, keys loaded | 1 | +60 ms | 372 ms | 389 ms | 437 ms | 479 ms | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 1 | +60 ms | 0.0 ms | 0.2 ms | 64 ms | 67 ms | none |
| Resume, healthy socket, away 5 min | 1 | +60 ms | 134 ms | 143 ms | 198 ms | 211 ms | Reconnecting 10/10 |
| Resume, silently dead socket, away 30 s | 1 | +60 ms | 8385 ms | 8401 ms | 8452 ms | 8477 ms | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 1 | +60 ms | 3385 ms | 3405 ms | 3451 ms | 3478 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 1 | +60 ms | 627 ms | 718 ms | 693 ms | 790 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 1 | +60 ms | 623 ms | 709 ms | 686 ms | 773 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 1 | +60 ms | 600.1 s | 600.1 s | 600.2 s | 600.2 s | Reconnecting 10/10, Offline 10/10 |
| Cold start, keys loaded | 4 | +60 ms | 379 ms | 420 ms | 449 ms | 496 ms | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 4 | +60 ms | 0.7 ms | 1.5 ms | 72 ms | 84 ms | none |
| Resume, healthy socket, away 5 min | 4 | +60 ms | 144 ms | 160 ms | 212 ms | 237 ms | Reconnecting 10/10 |
| Resume, silently dead socket, away 30 s | 4 | +60 ms | 8398 ms | 8412 ms | 8466 ms | 8480 ms | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 4 | +60 ms | 3394 ms | 3405 ms | 3461 ms | 3472 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 4 | +60 ms | 676 ms | 748 ms | 742 ms | 816 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 4 | +60 ms | 674 ms | 748 ms | 738 ms | 818 ms | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 4 | +60 ms | 600.2 s | 600.2 s | 600.2 s | 600.3 s | Reconnecting 10/10, Offline 10/10 |

## The cold connect by stage

One Host, medians. The round trips are how much of the added 60 ms each stage took.

| Cold connect stage | +0 ms | +60 ms | round trips |
| --- | --- | --- | --- |
| start to dial | 0.1 ms | 0.1 ms | -0.0 |
| dial (TCP, TLS, upgrade, challenge) | 2.1 ms | 181 ms | 3.0 |
| auth to ready (Ed25519 proof) | 0.9 ms | 61 ms | 1.0 |
| presence | 0.1 ms | 0.1 ms | -0.0 |
| Noise init (X25519, ML-KEM keygen) | 1.0 ms | 0.9 ms | -0.0 |
| Noise init to reply (Host encapsulates) | 3.1 ms | 63 ms | 1.0 |
| Noise finish (ML-KEM decapsulate) | 2.5 ms | 2.3 ms | -0.0 |
| hello | 2.6 ms | 63 ms | 1.0 |
| Snapshot | 5.2 ms | 65 ms | 1.0 |

A cold connect is seven round trips from the dial to the Snapshot; two of the dial's three stand for TCP and TLS 1.3, which the benchmark adds as delay. Everything else is about 18 ms of CPU and local work on this Mac, the phone's share of the Noise handshake about 3.5 ms of it. Hermes interprets: ML-KEM alone took 6.3 ms for keygen and 8.8 ms for decapsulation on the Hermes VM on this Mac (a one-off run, median of 25), against about 1.3 ms on Bun (ADR 0127). No phone was measured.

## What the numbers say

- **A silently dead socket costs 5 s and then 3 s** (`ALIVE_TIMEOUT_MS`, `PROBE_TIMEOUT_MS`) before the redial, after a short time away.
- **After more than 45 s away it costs only the 3 s**, because the RPC client's ping loop drops the connection as it wakes ("the Daemon stopped answering"), before `checkAlive`'s pong is due.
- **The same ping loop drops a healthy connection** after more than 45 s away. `lastPinged` is the last ping sent, answered or not, so on waking an answered ping counts as unanswered (`packages/client/src/rpc.ts`). The user sees Reconnecting for a link that works.
- **Attempts that were failing cost half a second** after 30 s or 5 min: the attempt in flight passed its deadline while asleep, fails on waking, and a backoff follows.
- **After 20 min that same failure means Offline for 10 min**, in every sample, with the network back the whole time.
- **Four Hosts cost about what one does**: they share the relay socket and connect side by side.

# After

The same command at `f1b3093cf`, 2026-12-25, 1.8 of 12 cores busy before the run; raw samples in `after.json`. Each cell is the median / the slowest of 10 samples.

| Scenario | Hosts | RTT | connected before | connected after | Snapshot before | Snapshot after | labels before | labels after |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cold start, keys loaded | 1 | +0 ms | 14 ms / 28 ms | 8.3 ms / 9.0 ms | 18 ms / 34 ms | 12 ms / 12 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 1 | +0 ms | 0.0 ms / 0.2 ms | 0.0 ms / 0.6 ms | 3.6 ms / 5.6 ms | 18 ms / 25 ms | none | none |
| Resume, healthy socket, away 5 min | 1 | +0 ms | 4.2 ms / 12 ms | 0.0 ms / 0.5 ms | 7.4 ms / 16 ms | 14 ms / 26 ms | Reconnecting 5/10 | none |
| Resume, silently dead socket, away 30 s | 1 | +0 ms | 8261 ms / 8264 ms | 272 ms / 293 ms | 8265 ms / 8267 ms | 277 ms / 299 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 1 | +0 ms | 3261 ms / 3263 ms | 270 ms / 292 ms | 3264 ms / 3266 ms | 276 ms / 297 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 1 | +0 ms | 499 ms / 583 ms | 14 ms / 23 ms | 502 ms / 586 ms | 18 ms / 31 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 1 | +0 ms | 498 ms / 585 ms | 15 ms / 19 ms | 502 ms / 589 ms | 19 ms / 24 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 1 | +0 ms | 600.0 s / 600.0 s | 13 ms / 40 ms | 600.0 s / 600.0 s | 18 ms / 45 ms | Reconnecting 10/10, Offline 10/10 | Reconnecting 10/10 |
| Cold start, keys loaded | 4 | +0 ms | 15 ms / 19 ms | 18 ms / 26 ms | 21 ms / 25 ms | 26 ms / 40 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 4 | +0 ms | 0.4 ms / 0.8 ms | 1.4 ms / 3.6 ms | 6.9 ms / 9.8 ms | 20 ms / 33 ms | none | none |
| Resume, healthy socket, away 5 min | 4 | +0 ms | 15 ms / 20 ms | 0.7 ms / 4.9 ms | 21 ms / 28 ms | 11 ms / 38 ms | Reconnecting 10/10 | none |
| Resume, silently dead socket, away 30 s | 4 | +0 ms | 8270 ms / 8274 ms | 275 ms / 289 ms | 8275 ms / 8281 ms | 282 ms / 300 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 4 | +0 ms | 3268 ms / 3272 ms | 274 ms / 290 ms | 3273 ms / 3278 ms | 281 ms / 295 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 4 | +0 ms | 550 ms / 618 ms | 29 ms / 41 ms | 552 ms / 623 ms | 35 ms / 45 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 4 | +0 ms | 550 ms / 618 ms | 20 ms / 32 ms | 553 ms / 622 ms | 26 ms / 38 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 4 | +0 ms | 600.0 s / 600.0 s | 29 ms / 47 ms | 600.0 s / 600.0 s | 35 ms / 52 ms | Reconnecting 10/10, Offline 10/10 | Reconnecting 10/10 |
| Cold start, keys loaded | 1 | +60 ms | 372 ms / 389 ms | 377 ms / 391 ms | 437 ms / 479 ms | 446 ms / 461 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 1 | +60 ms | 0.0 ms / 0.2 ms | 0.0 ms / 0.4 ms | 64 ms / 67 ms | 66 ms / 80 ms | none | none |
| Resume, healthy socket, away 5 min | 1 | +60 ms | 134 ms / 143 ms | 0.0 ms / 0.2 ms | 198 ms / 211 ms | 67 ms / 82 ms | Reconnecting 10/10 | none |
| Resume, silently dead socket, away 30 s | 1 | +60 ms | 8385 ms / 8401 ms | 629 ms / 643 ms | 8452 ms / 8477 ms | 693 ms / 710 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 1 | +60 ms | 3385 ms / 3405 ms | 635 ms / 651 ms | 3451 ms / 3478 ms | 703 ms / 722 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 1 | +60 ms | 627 ms / 718 ms | 379 ms / 394 ms | 693 ms / 790 ms | 443 ms / 464 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 1 | +60 ms | 623 ms / 709 ms | 371 ms / 390 ms | 686 ms / 773 ms | 435 ms / 467 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 1 | +60 ms | 600.1 s / 600.1 s | 373 ms / 389 ms | 600.2 s / 600.2 s | 437 ms / 458 ms | Reconnecting 10/10, Offline 10/10 | Reconnecting 10/10 |
| Cold start, keys loaded | 4 | +60 ms | 379 ms / 420 ms | 377 ms / 416 ms | 449 ms / 496 ms | 443 ms / 495 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, healthy socket, away 30 s | 4 | +60 ms | 0.7 ms / 1.5 ms | 0.4 ms / 0.7 ms | 72 ms / 84 ms | 67 ms / 69 ms | none | none |
| Resume, healthy socket, away 5 min | 4 | +60 ms | 144 ms / 160 ms | 0.5 ms / 1.2 ms | 212 ms / 237 ms | 68 ms / 80 ms | Reconnecting 10/10 | none |
| Resume, silently dead socket, away 30 s | 4 | +60 ms | 8398 ms / 8412 ms | 648 ms / 665 ms | 8466 ms / 8480 ms | 715 ms / 734 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, silently dead socket, away 5 min | 4 | +60 ms | 3394 ms / 3405 ms | 645 ms / 663 ms | 3461 ms / 3472 ms | 719 ms / 744 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 30 s | 4 | +60 ms | 676 ms / 748 ms | 387 ms / 417 ms | 742 ms / 816 ms | 458 ms / 482 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 5 min | 4 | +60 ms | 674 ms / 748 ms | 391 ms / 426 ms | 738 ms / 818 ms | 470 ms / 499 ms | Reconnecting 10/10 | Reconnecting 10/10 |
| Resume, attempts failing, away 20 min | 4 | +60 ms | 600.2 s / 600.2 s | 396 ms / 439 ms | 600.2 s / 600.3 s | 465 ms / 507 ms | Reconnecting 10/10, Offline 10/10 | Reconnecting 10/10 |

Every resume at +60 ms had every Host connected with a Snapshot in under a second; the slowest sample took 744 ms. No healthy connection was lost. The healthy Snapshots at +0 ms read higher than before because other work ran meanwhile: rerun one after the other on a quieter machine, the code before and after this task both took about 5 ms. The labels are the Connection State's own: Home says "Updating", or nothing for a resume's first second (ADR 0168).

The benchmark itself changed in between, in `path.ts`. It let the clock skip ahead while a Host's answer was due, if the relay had answered something else first, and so ended healthy connections that no phone would have lost: with the Host's bytes 100 ms late, 10 of 20 samples were dropped after 5 s, and none with the fix. It could also swap bytes sent within one millisecond, which breaks a session. Neither shows in the figures of `before.json`.

## What a connect still costs

One Host at +60 ms, medians. A dead socket's 629 ms is the 250 ms the old socket has to answer, then the cold connect's 377 ms; its Snapshot is one more round trip.

| What | Costs | Why it stays |
| --- | --- | --- |
| TCP and TLS 1.3 | 2 round trips, 120 ms | The platform's. |
| The wait before the stand-by | 250 ms, dead sockets only | Dialling at once would cost a dial at every return to the app (ADR 0167). |
| Upgrade and challenge, then the key proof | 2 round trips, 123 ms | The proof needs the relay's challenge. Sending the Noise init along with it would save 60 ms, but the relay closes a socket that sends anything before `ready`: its contract and every deployed relay would have to change. |
| Noise | 1 round trip and 7 ms of CPU | Making the keys during the dial would save about 1 ms here, and about 6 ms on Hermes. |
| `hello`, then the feed | 2 round trips, 130 ms | Subscribing before `hello` is answered would save 60 ms, only for the Snapshot, but the stream would open before the protocol versions are compared and the Client's capabilities are known. |
| Several Hosts | 4 cost up to about 35 ms more than 1 | They already connect side by side over one socket. |

None is worth its complexity while Home shows its last known rows at once. On a real network the Snapshot's size may matter more: a connect to a Host with 24 idle Agent Sessions brings 47 KB to the phone, and one with 201 brings 343 KB, about 0.27 s at 10 Mbit/s (calculated). Only a cold start pays it, as a resume goes on from its cursor. That is ENG-1827.
