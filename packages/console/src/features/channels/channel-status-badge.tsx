import type { ChannelStatus } from "@/api/types";
import { Badge } from "@/components/ui/badge";
import { strings } from "@/strings";

const VARIANT = {
  active: "success",
  ended: "secondary",
  archived: "outline",
} as const;

export function ChannelStatusBadge({ status }: { status: ChannelStatus }) {
  return (
    <Badge variant={VARIANT[status]}>{strings.channels.statuses[status]}</Badge>
  );
}
