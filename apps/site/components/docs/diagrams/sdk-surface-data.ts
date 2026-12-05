/** The SDK's surface by layer (packages/sdk/src/api.ts, client.ts), with each part in both APIs. */

export type Layer = "transports" | "client" | "feeds" | "commands" | "errors";

export const LAYERS: readonly Layer[] = ["transports", "client", "feeds", "commands", "errors"];

export type Api = "promise" | "effect";

export type Part = {
  readonly id: string;
  readonly layer: Layer;
  readonly name: string;
  readonly grant: string;
  readonly fails: string;
  readonly signature: Readonly<Record<Api, string>>;
  readonly code: Readonly<Record<Api, string>>;
};

export const PARTS: readonly Part[] = [
  {
    id: "transport",
    layer: "transports",
    name: "openTransport",
    grant: "none",
    fails: "HostUnreachable",
    signature: {
      promise: "createPolarisWith(options, openTransport): Promise<PolarisClient>",
      effect: "openPolarisWith(options, openTransport): Effect<Polaris, InvalidPairing, Scope>",
    },
    code: {
      promise: `const logged: OpenTransport = (pairing) =>
  openTransport(pairing).pipe(
    Effect.tap(() => Effect.log(\`open \${pairing.hostName}\`))
  );

const polaris = await createPolarisWith(options, logged);`,
      effect: `const logged: OpenTransport = (pairing) =>
  openTransport(pairing).pipe(
    Effect.tap(() => Effect.log(\`open \${pairing.hostName}\`))
  );

const polaris = yield* openPolarisWith(options, logged);`,
    },
  },
  {
    id: "client",
    layer: "client",
    name: "createPolaris",
    grant: "none",
    fails: "InvalidPairing",
    signature: {
      promise: "createPolaris(options): Promise<PolarisClient>",
      effect: "openPolaris(options): Effect<Polaris, InvalidPairing, Scope>",
    },
    code: {
      promise: `const polaris = await createPolaris({
  pairings: [pairing],
  clientName: "Standup",
});
const info = await polaris.connect(hostId);
await polaris.close();`,
      effect: `const program = Effect.gen(function* () {
  const polaris = yield* openPolaris({
    pairings: [pairing],
    clientName: "Standup",
  });
  const info = yield* polaris.connect(hostId);
});

Effect.runPromise(Effect.scoped(program));`,
    },
  },
  {
    id: "host",
    layer: "feeds",
    name: "subscribeHost",
    grant: "read",
    fails: "DispatchError",
    signature: {
      promise: "subscribeHost(hostId): AsyncIterable<HostView>",
      effect: "subscribeHost(hostId): Stream<HostView, DispatchError>",
    },
    code: {
      promise: `for await (const view of polaris.subscribeHost(hostId)) {
  console.log(view.sessions.length, view.approvals.length);
}`,
      effect: `yield* polaris.subscribeHost(hostId).pipe(
  Stream.runForEach((view) =>
    Effect.log(view.sessions.length, view.approvals.length)
  )
);`,
    },
  },
  {
    id: "session",
    layer: "feeds",
    name: "subscribeSession",
    grant: "read",
    fails: "DispatchError",
    signature: {
      promise: "subscribeSession(hostId, sessionId, options?): AsyncIterable<SessionView>",
      effect: "subscribeSession(hostId, sessionId, options?): Stream<SessionView, DispatchError>",
    },
    code: {
      promise: `const feed = polaris.subscribeSession(hostId, sessionId, { turnLimit: 5 });
for await (const view of feed) {
  console.log(view.session.state, view.turns.length);
}`,
      effect: `yield* polaris.subscribeSession(hostId, sessionId, { turnLimit: 5 }).pipe(
  Stream.runForEach((view) =>
    Effect.log(view.session.state, view.turns.length)
  )
);`,
    },
  },
  {
    id: "transcribe",
    layer: "feeds",
    name: "transcribe",
    grant: "voice",
    fails: "TranscribeError | UnknownHost",
    signature: {
      promise: "transcribe(hostId, audio): AsyncIterable<Transcript>",
      effect: "transcribe(hostId, audio): Stream<Transcript, TranscribeError | UnknownHost>",
    },
    code: {
      promise: `for await (const t of polaris.transcribe(hostId, microphone)) {
  show(t.finalText + t.interimText);
}`,
      effect: `yield* polaris.transcribe(hostId, microphone).pipe(
  Stream.runForEach((t) =>
    Effect.sync(() => show(t.finalText + t.interimText))
  )
);`,
    },
  },
  {
    id: "turn",
    layer: "commands",
    name: "sendTurn",
    grant: "turn",
    fails: "DispatchError",
    signature: {
      promise: "sendTurn(hostId, sessionId, prompt): Promise<void>",
      effect: "sendTurn(hostId, sessionId, prompt): Effect<void, DispatchError>",
    },
    code: {
      promise: `await polaris.sendTurn(hostId, sessionId, "Run the tests again");`,
      effect: `yield* polaris.sendTurn(hostId, sessionId, "Run the tests again");`,
    },
  },
  {
    id: "approve",
    layer: "commands",
    name: "respondToApproval",
    grant: "approve",
    fails: "DispatchError",
    signature: {
      promise: "respondToApproval(hostId, sessionId, requestId, response): Promise<void>",
      effect:
        "respondToApproval(hostId, sessionId, requestId, response): Effect<void, DispatchError>",
    },
    code: {
      promise: `await polaris.respondToApproval(hostId, sessionId, approval.id, {
  kind: "allow",
});`,
      effect: `yield* polaris.respondToApproval(hostId, sessionId, approval.id, {
  kind: "allow",
});`,
    },
  },
  {
    id: "start",
    layer: "commands",
    name: "startSession",
    grant: "start",
    fails: "DispatchError",
    signature: {
      promise: "startSession(hostId, input): Promise<string>",
      effect: "startSession(hostId, input): Effect<string, DispatchError>",
    },
    code: {
      promise: `const sessionId = await polaris.startSession(hostId, {
  workspaceId,
  harness: "claude",
  prompt: "Draft the release notes",
});`,
      effect: `const sessionId = yield* polaris.startSession(hostId, {
  workspaceId,
  harness: "claude",
  prompt: "Draft the release notes",
});`,
    },
  },
  {
    id: "granted",
    layer: "errors",
    name: "NotGranted",
    grant: "the one the call needs",
    fails: "NotGranted",
    signature: {
      promise: "error instanceof NotGranted · error.needed: GrantKind | null",
      effect: 'Effect.catchTag("NotGranted", …) · error.needed: GrantKind | null',
    },
    code: {
      promise: `try {
  await polaris.sendTurn(hostId, sessionId, prompt);
} catch (error) {
  if (error instanceof NotGranted) console.log(\`needs \${error.needed}\`);
  else throw error;
}`,
      effect: `yield* polaris.sendTurn(hostId, sessionId, prompt).pipe(
  Effect.catchTag("NotGranted", (error) =>
    Effect.log(\`needs \${error.needed}\`)
  )
);`,
    },
  },
];
