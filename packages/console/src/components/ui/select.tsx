"use client";
import { Select as Base } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

export function Select({
  onValueChange,
  ...props
}: Omit<Base.Root.Props<string>, "onValueChange"> & {
  onValueChange: (value: string) => void;
}) {
  return (
    <Base.Root
      {...props}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
    />
  );
}
export const SelectValue = Base.Value;
export function SelectTrigger({
  children,
  className,
  ...props
}: Base.Trigger.Props & { className?: string }) {
  return (
    <Base.Trigger
      className={cn(
        "inline-flex h-9 min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-sm shadow-xs focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
      <Base.Icon>
        <ChevronDownIcon className="size-3.5 text-muted-foreground" />
      </Base.Icon>
    </Base.Trigger>
  );
}
export function SelectContent({ children }: { children: React.ReactNode }) {
  return (
    <Base.Portal>
      <Base.Positioner
        className="z-50"
        alignItemWithTrigger={false}
        sideOffset={4}
      >
        <Base.Popup className="max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-xl border bg-popover p-1 shadow-overlay">
          <Base.List>{children}</Base.List>
        </Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  );
}
export function SelectItem({ children, ...props }: Base.Item.Props) {
  return (
    <Base.Item
      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent data-disabled:opacity-50"
      {...props}
    >
      <span className="size-4">
        <Base.ItemIndicator>
          <CheckIcon className="size-4" />
        </Base.ItemIndicator>
      </span>
      <Base.ItemText>{children}</Base.ItemText>
    </Base.Item>
  );
}
