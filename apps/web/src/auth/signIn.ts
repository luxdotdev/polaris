export type RequestAuth = (
  path: string,
  body?: Readonly<Record<string, string>>,
  generation?: string
) => Promise<Response>;

const header = "x-polaris-session";

export interface SignIn {
  readonly request: RequestAuth;
  readonly pending: () => boolean;
  readonly generation?: string;
  // The session endpoint only identifies the sign-in. The directory supplies its Account.
  readonly account?: string;
}

type LogoutConfirmation = 401 | "explicit" | "broadcast";

export type ConfirmedLoss =
  | { readonly kind: "signed-out"; readonly confirmed: LogoutConfirmation }
  | { readonly kind: "account-changed" };

type SessionCheck<T> =
  | {
      readonly kind: "signed-in";
      readonly generation: string;
      readonly account: string | undefined;
      readonly value: T;
    }
  | ConfirmedLoss
  | { readonly kind: "unknown"; readonly error: unknown };

export const confirmedLogout = (confirmed: LogoutConfirmation): ConfirmedLoss => ({
  kind: "signed-out",
  confirmed,
});

interface Observation<T> {
  readonly generation: string;
  readonly account?: string;
  readonly value: T;
}

// Only positive evidence ends a sign-in. In particular, never turn a missing header into a 401.
const classifySession = async <T>(
  env: SignIn,
  probe: () => Promise<Observation<T> | null>
): Promise<SessionCheck<T>> => {
  try {
    if (env.pending()) return confirmedLogout("explicit");
    const result = await probe();

    if (env.pending()) return confirmedLogout("explicit");

    if (result === null) return confirmedLogout(401);

    if (
      (env.generation !== undefined && result.generation !== env.generation) ||
      (result.account !== undefined && env.account !== undefined && result.account !== env.account)
    )
      return { kind: "account-changed" };

    return { kind: "signed-in", ...result, account: result.account ?? env.account };
  } catch (error) {
    return { kind: "unknown", error };
  }
};

// A watcher keeps its last state and subscription on an outage, including while waiting in another tab.
export const observeSession = <T>(
  check: SessionCheck<T>,
  expire: (loss: ConfirmedLoss) => void,
  refresh?: (value: T) => void
) => {
  if (check.kind === "unknown") return;

  if (check.kind === "signed-in") return refresh?.(check.value);
  expire(check);
};

// Opening and issuing a statement must fail closed on an outage, without expiring a live tab.
export const requireKnown = <T>(check: SessionCheck<T>) => {
  if (check.kind === "unknown") throw check.error;

  return check;
};

const generationOf = (response: Response) => {
  const generation = response.headers.get(header);

  if (!generation) throw new Error("Could not check the sign-in.");

  return generation;
};

/** No Account Server call or rotation. Also runs outside the lock to notify a busy tab. */
export const currentSignIn = async (request: RequestAuth, body?: Record<string, string>) => {
  const response = await request("session", body);

  if (response.status === 401) return null;

  if (!response.ok) throw new Error("Could not check the sign-in.");

  return generationOf(response);
};

/** Never consume a directory or statement until a fresh request has confirmed its sign-in. */
export const checkedRequest =
  (request: RequestAuth, generation: string): RequestAuth =>
  async (path, body) => {
    const response = await request(path, body, generation);

    if (!response.ok && !response.headers.has(header)) return response;

    if (generationOf(response) !== generation) return new Response(null, { status: 401 });
    // Fetch resolves at headers. A callback may replace the sign-in while the body is in transit.
    const payload = response.ok ? await response.arrayBuffer() : null;
    const update = response.headers.get("x-polaris-update");
    const current = await currentSignIn(request, update ? { generation, update } : { generation });

    if (current !== generation) return new Response(null, { status: 401 });

    return payload ? new Response(payload, { status: response.status }) : response;
  };

export const checkSignIn = (env: SignIn) =>
  classifySession(env, async () => {
    const generation = await currentSignIn(env.request);

    return generation === null ? null : { generation, value: undefined };
  });

export const checkResource = <T>(
  env: SignIn & { readonly generation: string },
  path: "hosts" | "statement",
  body: Readonly<Record<string, string>> | undefined,
  read: (response: Response) => Promise<{ value: T; account?: string }>
) =>
  classifySession<T>(env, async () => {
    const { generation } = env;
    const response = await checkedRequest(env.request, generation)(path, body);

    if (response.status === 401) return null;

    return { generation, ...(await read(response)) };
  });
