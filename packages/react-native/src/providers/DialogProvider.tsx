import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";

interface DialogContextValue {
  showDialog: (content: ReactNode) => void;
  hideDialog: () => void;
}

const DialogContext = createContext<DialogContextValue | null>(null);

interface Props {
  children: ReactNode;
}

export function DialogProvider({ children }: Props) {
  const [dialog, setDialog] = useState<ReactNode | null>(null);

  const showDialog = useCallback(
    (content: ReactNode) => setDialog(content),
    [],
  );
  const hideDialog = useCallback(() => setDialog(null), []);
  const value = useMemo(
    () => ({ showDialog, hideDialog }),
    [showDialog, hideDialog],
  );

  return (
    <DialogContext.Provider value={value}>
      {children}
      {dialog}
    </DialogContext.Provider>
  );
}

export function useDialog(): DialogContextValue {
  const dialog = useContext(DialogContext);
  if (!dialog) throw new Error("useDialog must be used within DialogProvider");
  return dialog;
}
