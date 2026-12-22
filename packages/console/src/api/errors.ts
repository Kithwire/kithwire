/** A refusal from the Admin API: its HTTP status and `{ error }` message. */
export class AdminApiError extends Error {
  override readonly name = "AdminApiError";

  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

/** The `{ error }` of a refusal body, or the status line when there is none. */
export async function errorFromResponse(
  response: Response,
): Promise<AdminApiError> {
  const text = await response.text().catch(() => "");
  return new AdminApiError(response.status, refusalMessage(text, response));
}

function refusalMessage(text: string, response: Response): string {
  try {
    const body: unknown = JSON.parse(text);
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string" &&
      body.error !== ""
    )
      return body.error;
  } catch {
    // Not JSON: a proxy page or an empty body.
  }
  return response.statusText || `Request failed (${response.status})`;
}
