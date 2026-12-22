"use client";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { SearchIcon } from "@/components/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { strings } from "@/strings";
export interface CommandGroup {
  label: string;
  items: {
    label: string;
    keywords?: string;
    icon: React.ReactNode;
    detail?: string;
    run: () => void;
  }[];
}
export function Command({
  groups,
  placeholder,
  empty,
}: {
  groups: CommandGroup[];
  placeholder: string;
  empty: string;
}) {
  return (
    <Autocomplete.Root
      inline
      open
      autoHighlight="always"
      items={groups.filter((group) => group.items.length)}
      filter={(item, query) =>
        [item.label, item.keywords, item.detail]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      }
    >
      <div className="flex items-center gap-2 border-b px-3">
        <SearchIcon className="size-4 text-muted-foreground" />
        <Autocomplete.Input
          className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
          aria-label={placeholder}
          placeholder={placeholder}
        />
      </div>
      <Autocomplete.Empty className="p-5 text-center text-sm text-muted-foreground empty:hidden">
        {empty}
      </Autocomplete.Empty>
      <Autocomplete.List className="max-h-[min(50dvh,24rem)] overflow-y-auto overscroll-contain p-1.5 empty:hidden">
        {(group: CommandGroup) => (
          <Autocomplete.Group
            key={group.label}
            items={group.items}
            className="border-b py-1 last:border-0"
          >
            {group.label && (
              <Autocomplete.GroupLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                {group.label}
              </Autocomplete.GroupLabel>
            )}
            <Autocomplete.Collection>
              {(item: CommandGroup["items"][number]) => (
                <Autocomplete.Item
                  key={item.detail ?? item.label}
                  value={item}
                  onClick={item.run}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                  {item.detail && (
                    <span className="ml-auto max-w-[46%] truncate font-mono text-xs text-muted-foreground">
                      {item.detail}
                    </span>
                  )}
                </Autocomplete.Item>
              )}
            </Autocomplete.Collection>
          </Autocomplete.Group>
        )}
      </Autocomplete.List>
    </Autocomplete.Root>
  );
}
export function CommandDialog({
  open,
  onOpenChange,
  title = strings.common.quickJump,
  footer,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0" hideClose>
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{title}</DialogDescription>
        {children}
        {footer}
      </DialogContent>
    </Dialog>
  );
}
