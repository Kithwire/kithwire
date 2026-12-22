export interface ServiceCredentials {
  gatewayUrl: string;
  applicationId: string;
  // An API key of the application with policy.write, users.write,
  // sessions.issue, channels.write and members.write.
  apiKey: string;
}

export type ServiceRequest = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<Record<string, unknown>>;

/** Admin API requests to /admin/v1/applications/<app><path> with the API key. */
export function serviceClient(credentials: ServiceCredentials): ServiceRequest {
  return async (method, path, body) => {
    const raw = `/admin/v1/applications/${credentials.applicationId}${path}`;
    const response = await fetch(credentials.gatewayUrl + raw, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${credentials.apiKey}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new Error(
        `${method} ${raw}: ${response.status} ${await response.text()}`,
      );
    return response.status === 204
      ? {}
      : ((await response.json()) as Record<string, unknown>);
  };
}
