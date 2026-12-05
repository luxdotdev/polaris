/** Markdown and plain-text responses for agents: the right type, `Vary: Accept`, and the HTML page as canonical. */
export type TextResponseOptions = {
  /** The HTML page this text stands for; sent as `Link: <…>; rel="canonical"`. */
  readonly canonical?: string;
  readonly status?: number;
};

function respond(body: string, type: string, options: TextResponseOptions): Response {
  const headers = new Headers({
    "Content-Type": `${type}; charset=utf-8`,
    Vary: "Accept",
    "X-Content-Type-Options": "nosniff",
  });

  if (options.canonical) headers.set("Link", `<${options.canonical}>; rel="canonical"`);

  return new Response(body, { status: options.status ?? 200, headers });
}

export const markdownResponse = (body: string, options: TextResponseOptions = {}): Response =>
  respond(body, "text/markdown", options);

export const textResponse = (body: string, options: TextResponseOptions = {}): Response =>
  respond(body, "text/plain", options);
