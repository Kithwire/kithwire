"use client";

import { ApplicationGate } from "@/components/application-gate";
import { useSearchParam } from "@/hooks/use-search-param";
import { WebhookDeliveries } from "./webhook-deliveries";
import { WebhooksList } from "./webhooks-list";

/** `/webhooks/?app=…` lists the endpoints; `&id=…` shows one's deliveries. */
export function WebhooksPage() {
  const id = useSearchParam("id");
  return (
    <ApplicationGate action="webhooks.manage">
      {(app, permissions) =>
        id === undefined ? (
          <WebhooksList
            key={app}
            app={app}
            canSendContent={permissions.can("messages.read")}
          />
        ) : (
          <WebhookDeliveries app={app} webhookId={id} />
        )
      }
    </ApplicationGate>
  );
}
