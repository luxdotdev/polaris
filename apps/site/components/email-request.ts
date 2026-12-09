/** The route gives every well-formed address this same reply, sent or not. */
export const requestedMessage =
  "Open the email on your Mac to download Polaris. If it hasn't arrived, go to polaris.lux.dev on your Mac.";

export async function requestDownload(
  email: string,
  website: string,
  send: (input: string, init: RequestInit) => Promise<Response> = fetch
) {
  try {
    const response = await send("/api/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, website }),
      signal: AbortSignal.timeout(15000),
    });

    if (response.ok) {
      const preview = response.headers.get("X-Polaris-Email-Preview") === "1";

      return {
        ok: true,
        preview,
        invalid: false,
        message: preview ? "Preview only. No email was sent." : requestedMessage,
      };
    }

    let message = "The email could not be sent. Try again later.";

    if (response.status === 400) message = "Enter a valid email address.";

    if (response.status === 403) message = "This request was blocked. Try again from your browser.";

    if (response.status === 503) message = "Email is unavailable right now. Try again later.";

    return { ok: false, preview: false, invalid: response.status === 400, message };
  } catch {
    return {
      ok: false,
      preview: false,
      invalid: false,
      message: "The email could not be sent. Check your connection and try again.",
    };
  }
}
