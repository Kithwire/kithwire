import type { UserStatus } from "@/api/types";
import { Badge } from "@/components/ui/badge";
import { strings } from "@/strings";

export function UserStatusBadge({ status }: { status: UserStatus }) {
  return (
    <Badge variant={status === "active" ? "success" : "outline"}>
      {strings.users.statuses[status]}
    </Badge>
  );
}
