// TanStack Query keys. Application-scoped keys start with the Application id
// so switching Applications never shows another one's cache.
export const keys = {
  me: ["me"] as const,
  applications: ["applications"] as const,
  operators: ["operators"] as const,
  deploymentAudit: ["deployment-audit"] as const,
  application: (app: string) => [app, "application"] as const,
  policy: (app: string) => [app, "policy"] as const,
  apiKeys: (app: string) => [app, "api-keys"] as const,
  webhooks: (app: string) => [app, "webhooks"] as const,
  webhook: (app: string, id: string) => [app, "webhook", id] as const,
  webhookDeliveries: (app: string, id: string) =>
    [app, "webhook-deliveries", id] as const,
  push: (app: string) => [app, "push"] as const,
  users: (app: string) => [app, "users"] as const,
  user: (app: string, id: string) => [app, "user", id] as const,
  sessions: (app: string, id: string) => [app, "sessions", id] as const,
  channels: (app: string) => [app, "channels"] as const,
  channel: (app: string, id: string) => [app, "channel", id] as const,
  participants: (app: string, id: string) => [app, "participants", id] as const,
  messages: (app: string, id: string) => [app, "messages", id] as const,
  audit: (app: string) => [app, "audit"] as const,
};
