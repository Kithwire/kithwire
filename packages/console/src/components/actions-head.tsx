import { strings } from "@/strings";
import { TableHead } from "./ui/table";

/** The header of a row-actions column: named for screen readers, blank on screen. */
export function ActionsHead() {
  return (
    <TableHead>
      <span className="sr-only">{strings.common.actions}</span>
    </TableHead>
  );
}
