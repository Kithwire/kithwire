"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useAdminClient } from "@/api/context";
import { ApplicationGate } from "@/components/application-gate";
import { PageHeader } from "@/components/page-header";
import { CardSkeleton, ErrorState } from "@/components/states";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { PushCredentialsForm } from "./push-credentials-form";
import { PushStatusCard } from "./push-status-card";
import { PushTestCard } from "./push-test-card";

function PushSettings({
  app,
  canSendContent,
}: {
  app: string;
  canSendContent: boolean;
}) {
  const client = useAdminClient();
  const [replacing, setReplacing] = useState(false);
  const push = useQuery({
    queryKey: keys.push(app),
    queryFn: ({ signal }) => client.push(app, { signal }),
  });
  if (push.isPending)
    return (
      <Card>
        <CardSkeleton />
      </Card>
    );
  if (push.isError)
    return <ErrorState error={push.error} onRetry={() => push.refetch()} />;

  const { config } = push.data;
  if (config === null || replacing)
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            {config === null
              ? strings.push.setUpTitle
              : strings.push.replaceTitle}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <PushCredentialsForm
            app={app}
            config={config}
            canSendContent={canSendContent}
            onDone={() => setReplacing(false)}
          />
        </CardContent>
      </Card>
    );
  return (
    <div className="grid grid-cols-1 gap-5">
      <PushStatusCard
        app={app}
        config={config}
        devices={push.data.devices}
        canSendContent={canSendContent}
        onReplace={() => setReplacing(true)}
      />
      <PushTestCard app={app} />
    </div>
  );
}

/** `/push/?app=…`: the Application's Firebase credentials and push settings. */
export function PushPage() {
  return (
    <ApplicationGate action="push.manage">
      {(app, permissions) => (
        <>
          <PageHeader
            title={strings.push.title}
            description={strings.push.subtitle}
          />
          <PushSettings
            key={app}
            app={app}
            canSendContent={permissions.can("messages.read")}
          />
        </>
      )}
    </ApplicationGate>
  );
}
