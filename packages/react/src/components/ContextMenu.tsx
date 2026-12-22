import { Menu } from "@base-ui/react/menu";
import { useMemo } from "react";
import { useLocalization } from "../localization/provider";
import { usePortalTheme } from "../providers/KithwireChatProvider";

interface MenuItem {
  label: string;
  onClick: () => void;
}

export function ContextMenu({
  items,
  position,
  onClose,
  label,
}: {
  items: MenuItem[];
  position: { x: number; y: number };
  onClose: () => void;
  label?: string;
}) {
  const strings = useLocalization();
  const theme = usePortalTheme();
  const { x, y } = position;
  const anchor = useMemo(
    () => ({ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }),
    [x, y],
  );
  return (
    <Menu.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Menu.Portal
        data-kithwire-appearance={theme.appearance}
        style={theme.themeStyle}
      >
        <Menu.Positioner
          anchor={anchor}
          align="start"
          positionMethod="fixed"
          collisionPadding={8}
          className="kithwire-context-menu-1"
        >
          <Menu.Popup
            aria-label={label ?? strings.MESSAGE_ACTIONS}
            data-testid="context-menu"
            className="kithwire-context-menu-2"
          >
            {items.map((item) => (
              <Menu.Item
                key={item.label}
                onClick={item.onClick}
                data-testid={`menu-${item.label.toLowerCase()}`}
                className="kithwire-context-menu-3"
              >
                {item.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
