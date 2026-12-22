import { Dialog } from "@base-ui/react/dialog";
import { type ReactNode, useSyncExternalStore } from "react";
import { useLocalization } from "../localization/provider";
import { usePortalTheme } from "../providers/KithwireChatProvider";
import { KithwireIcon } from "./KithwireIcon";

const subscribe = () => () => {};
const client = () => true;
const server = () => false;
export function Modal({
  open,
  onClose,
  children,
  label,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  label?: string;
}) {
  const strings = useLocalization();
  const theme = usePortalTheme();
  const mounted = useSyncExternalStore(subscribe, client, server);
  if (!open) return null;
  const viewport = {
    "data-testid": "modal",
    "data-kithwire-appearance": theme.appearance,
    style: theme.themeStyle,
    className: "kithwire-modal-1",
  };
  const popup = {
    "aria-label": label ?? strings.DIALOG,
    className: "kithwire-modal-2",
  };
  const close = (
    <button
      type="button"
      aria-label={strings.CLOSE}
      className="kithwire-modal-3"
    >
      <KithwireIcon name="close" />
    </button>
  );
  // Preserve the SDK's inline HTML for initially open server-rendered previews.
  // After hydration Base UI owns the portal, focus, dismissal and scroll lock.
  if (!mounted)
    return (
      <div {...viewport}>
        <div {...popup} role="dialog" aria-modal="true">
          {close}
          {children}
        </div>
      </div>
    );
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Viewport {...viewport}>
          <Dialog.Popup {...popup}>
            <Dialog.Close render={close} />
            {children}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
