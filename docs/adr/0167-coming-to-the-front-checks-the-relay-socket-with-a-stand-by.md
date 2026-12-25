---
status: proposed (ENG-1821)
amends: ADR 0084, ADR 0118
---

# Coming to the front checks the relay socket with a stand-by, and restarts the Offline clock

## Context

Opening the Mobile App often showed Hosts as Offline or Reconnecting for many seconds:

- Coming to the front only pinged live connections. A Host in a backoff or Offline waited on, up
  to 10 minutes, and so did the relay socket's own backoff, up to 30 s.
- The Offline clock is wall-clock time, so suspended time counted: the first failure after a long
  suspension read Offline.
- A socket that died while suspended cost a 5 s pong wait (ADR 0084), then a 3 s probe
  (ADR 0118), then the dial.
- The RPC client's ping loop dropped a link that worked after more than 45 s away: it held the last
  ping against the Host, answered or not, and counted the suspension as silence.

## Decision

**One entry point.** `HostConnection.checkAlive` is the only call for coming to the front. It
first tells its route (`HostTransport.cameToFront`), which reaches `RelaySocket.cameToFront`.
Every Host calls it, and only the first call per relay starts anything. `CheckAlive.tsx` calls it
on the user's own and shared Hosts, when the app becomes active after `background`. Control
Centre and banners only make it `inactive`, which suspends nothing, so they ask nothing.

**The Connection State machine gets `resumed`.** It means Reconnecting now, with the backoff and
the Offline clock started afresh. A failure only the user can fix stays in Needs Attention. An
attempt over 3 s old is started over, since it began before the app left. iOS runs overdue timers
before it says the app is active, so a failure reported while the app is `away` restarts the
Offline clock too, or the Host would flash Offline.

**The relay socket is checked with a stand-by.**

1. The probe of ADR 0118 goes out at once.
2. With no answer after 250 ms, a stand-by socket is dialled beside the old one.
3. The first to hear from the relay wins. The probe's answer closes the stand-by. The relay's
   challenge on the stand-by, with nothing heard on the old socket since it was dialled, ends the
   old one. If the stand-by gets no greeting, the end of the probe's wait judges by the same mark:
   records buffered before the suspension can be read first, and don't count as life.
4. Only then does the stand-by prove the device's key. The relay closes the older of two sockets
   that prove the same key, so proving it sooner would end a live socket's sessions.

A dial takes several round trips and the probe one, so the wait scales with the network. A
pending backoff ends at once with its count reset, and a dial unanswered for 3 s is dialled again.

**A late wake isn't the Host's silence.** The RPC client's ping loop gives a link up only when its
last ping is unanswered and its own timer woke on time. After a suspension it pings again and
judges that answer, while `checkAlive` finds a dead link sooner.

The same holds for the waits of coming to the front itself: the pong's 5 s, the probe's 3 s and
the stand-by's 250 ms. A glance at the app on a slow network can end in a suspension with an answer
still due, and on waking the overdue timer runs before that answer is read. A wait that ends more
than 1 s late (`packages/client/src/suspension.ts`) starts over instead of ending the link.

ADR 0118's guarantee holds: a Host that refuses a handshake doesn't silence the relay, so the
probe is answered and no session ends. `suspect` keeps its 3 s wait and dials no stand-by.

## Consequences

- At a 60 ms round trip a black-holed socket is found dead after 430 ms, and its Hosts have
  sessions again in under 1 s (`foreground.test.ts`, on a virtual clock with simulated network
  delays; not measured on a phone).
- `HostStatus.frontAt` says when the app last came to the front, so what the screens say of a resume
  (ADR 0168) is read off the connection and needs no listener of its own.
- A live socket that takes over 250 ms to answer costs one extra dial, dropped unproven. One that
  stays silent for a whole dial, behind a large upload for example, is replaced, and its feeds
  resume.
- Buffered records from before the suspension don't pass for life: only what arrives after the
  stand-by was dialled counts.
- The ping loop is shared, so a Mac that wakes from sleep keeps its working connections too, and
  notices a dead one up to one ping interval (15 s) later than before.
- Otherwise the Desktop App is unchanged: it sends neither `resumed` nor `away`, and never calls
  `cameToFront`. A Mac that sleeps has the same Offline problem, left for its own issue.
- `retry` keeps the Offline clock: a Host the user retries by hand after 10 minutes of failures in
  use is still away if that fails.

## Considered Options

- **Redial at once.** Fastest for a dead socket (250 ms saved), but it ends every session on a
  live one at each short app switch.
- **Only shorten the probe's wait.** The dial starts after the wait, not beside it, and a slow
  network loses live sockets.
- **Dial the stand-by with the probe.** Saves the same 250 ms, but every app switch dials.
- **Close the socket on the way to the background.** Resuming would be simpler, always a dial,
  but a short app switch would lose its sessions, and an answer given from a notification or a
  Live Activity's token registration in the background would have to dial first. The way down
  does nothing; the app only reads whether it is in the background.
