export type RequestAuth = (
  path: string,
  body?: Readonly<Record<string, string>>,
  generation?: string
) => Promise<Response>;

const header = "x-polaris-session";

/** No Account Server call or rotation. Also runs outside the lock to notify a busy tab. */
export const currentSignIn = async (request: RequestAuth) => {
  const response = await request("session");

  if (response.status === 401) return null;
  const generation = response.headers.get(header);

  if (!response.ok || !generation) throw new Error("Could not check the sign-in.");

  return generation;
};

/** Never consume a directory or statement until a fresh request has confirmed its sign-in. */
export const checkedRequest =
  (request: RequestAuth, generation: string): RequestAuth =>
  async (path, body) => {
    const response = await request(path, body, generation);
    const origin = response.headers.get(header);

    if (!origin && !response.ok) return response;

    if (origin !== generation) return new Response(null, { status: 401 });
    // Fetch resolves at headers. A callback may replace the sign-in while the body is in transit.
    const payload = response.ok ? await response.arrayBuffer() : null;
    const update = response.headers.get("x-polaris-update");
    const checked = await request("session", update ? { generation, update } : { generation });

    if (!checked.ok) return checked;

    if (checked.headers.get(header) !== generation) return new Response(null, { status: 401 });

    return payload ? new Response(payload, { status: response.status }) : response;
  };
