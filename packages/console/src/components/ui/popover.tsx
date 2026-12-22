"use client";
import { Popover as Base } from "@base-ui/react/popover";
import { cn } from "@/lib/utils";
export const Popover = Base.Root;
export const PopoverTrigger = Base.Trigger;
export function PopoverContent({
  className,
  align,
  children,
}: {
  className?: string;
  align?: "start" | "end" | "center";
  children: React.ReactNode;
}) {
  return (
    <Base.Portal>
      <Base.Positioner className="z-50" align={align} sideOffset={5}>
        <Base.Popup
          className={cn(
            "max-h-(--available-height) max-w-(--available-width) overflow-auto rounded-xl border bg-popover shadow-overlay outline-none",
            className,
          )}
        >
          {children}
        </Base.Popup>
      </Base.Positioner>
    </Base.Portal>
  );
}
