"use client";
import { Toast } from "@base-ui/react/toast";
import { CloseIcon } from "@/components/icons";
import { strings } from "@/strings";
export type ToastVariant = "default" | "success" | "destructive";
const manager = Toast.createToastManager();
export function notify(message: string, variant: ToastVariant = "default") {
  manager.add({
    title: message,
    type: variant,
    timeout: variant === "destructive" ? 8000 : 4000,
    priority: variant === "destructive" ? "high" : "low",
  });
}
export function useToast() {
  return { toast: notify };
}
function Notifications() {
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Portal>
      <Toast.Viewport className="fixed right-4 bottom-4 z-[60] flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2">
        {toasts.map((toast) => (
          <Toast.Root
            role="group"
            key={toast.id}
            toast={toast}
            className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm shadow-overlay data-[type=success]:text-status-success-fg data-[type=destructive]:text-status-destructive-fg"
          >
            <Toast.Title className="min-w-0 flex-1 break-words" />
            <Toast.Close
              aria-label={strings.common.close}
              className="cursor-pointer rounded p-1 hover:bg-accent"
            >
              <CloseIcon className="size-4" />
            </Toast.Close>
          </Toast.Root>
        ))}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
export function ToastProvider({ children }: { children: React.ReactNode }) {
  return (
    <Toast.Provider toastManager={manager} limit={3}>
      {children}
      <Notifications />
    </Toast.Provider>
  );
}
