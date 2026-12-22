"use client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ADMIN_ACTIONS, type AdminAction } from "@/permissions";
import { strings } from "@/strings";

/**
 * The catalog as checkboxes, limited to what the Operator holds: an actor can
 * give a key only grants it holds itself (the gateway refuses the rest).
 */
export function GrantsPicker({
  value,
  offered,
  onChange,
}: {
  value: ReadonlySet<AdminAction>;
  offered: ReadonlySet<AdminAction>;
  onChange: (grants: ReadonlySet<AdminAction>) => void;
}) {
  const available = ADMIN_ACTIONS.filter((action) => offered.has(action));
  const flip = (action: AdminAction) => {
    const next = new Set(value);
    if (next.has(action)) next.delete(action);
    else next.add(action);
    onChange(next);
  };
  return (
    <fieldset className="grid max-h-72 gap-1 overflow-y-auto rounded-md border p-2">
      <legend className="px-1 text-xs font-medium">
        {strings.apiKeys.grants} ({value.size}/{available.length})
      </legend>
      <div className="flex items-center justify-end gap-2 px-1 pb-1 text-xs">
        <Button
          variant="link"
          size="sm"
          className="h-6 px-0 text-primary hover:underline"
          onClick={() => onChange(new Set(available))}
        >
          {strings.common.selectAll}
        </Button>
        <span className="text-muted-foreground">·</span>
        <Button
          variant="link"
          size="sm"
          className="h-6 px-0 text-muted-foreground hover:text-foreground hover:underline"
          onClick={() => onChange(new Set())}
        >
          {strings.common.clearSelection}
        </Button>
      </div>
      {available.map((action) => (
        <label
          key={action}
          className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50"
        >
          <Checkbox
            className="mt-0.5"
            checked={value.has(action)}
            onCheckedChange={() => flip(action)}
          />
          <span>
            <span className="font-mono text-xs">{action}</span>
            <span className="block text-xs text-muted-foreground">
              {strings.actions[action]}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Grants in catalog order, as the wire carries them. */
export const orderedGrants = (
  grants: ReadonlySet<AdminAction>,
): AdminAction[] => ADMIN_ACTIONS.filter((action) => grants.has(action));
