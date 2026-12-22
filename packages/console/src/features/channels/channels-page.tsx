"use client";

import { ApplicationGate } from "@/components/application-gate";
import { useSearchParam } from "@/hooks/use-search-param";
import { ChannelDetail } from "./channel-detail";
import { ChannelsList } from "./channels-list";

/** `/channels/?app=…` lists Channels; `&id=…` shows one. */
export function ChannelsPage() {
  const id = useSearchParam("id");
  return (
    <ApplicationGate action="channels.read">
      {(app, permissions) =>
        id === undefined ? (
          <ChannelsList app={app} />
        ) : (
          <ChannelDetail app={app} channelId={id} permissions={permissions} />
        )
      }
    </ApplicationGate>
  );
}
