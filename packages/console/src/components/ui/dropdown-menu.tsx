"use client";
import { Menu } from "@base-ui/react/menu";
import { cn } from "@/lib/utils";
export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export function DropdownMenuContent({
  children,
  align = "start",
}: {
  children: React.ReactNode;
  align?: "start" | "center" | "end";
}) {
  return (
    <Menu.Portal>
      <Menu.Positioner align={align} sideOffset={5} className="z-50">
        <Menu.Popup className="min-w-40 max-h-(--available-height) overflow-y-auto rounded-xl border bg-popover p-1 shadow-overlay">
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}
export function DropdownMenuItem({
  destructive,
  ...props
}: Menu.Item.Props & { destructive?: boolean }) {
  return (
    <Menu.Item
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm outline-none data-highlighted:bg-accent data-disabled:opacity-50",
        destructive &&
          "text-destructive data-highlighted:bg-status-destructive-bg",
      )}
      {...props}
    />
  );
}
export function DropdownMenuSeparator() {
  return <Menu.Separator className="my-1 h-px bg-border" />;
}
