import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { strings } from "@/strings";

describe("ConfirmDialog keyboard focus and accessibility", () => {
  it("focuses Cancel initially, safely cancels on Enter or Escape, restores focus to menu trigger, and confirms via keyboard Tab+Enter", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn(async () => undefined);

    function Harness() {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger ref={triggerRef}>
              Row actions
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem destructive onClick={() => setOpen(true)}>
                Delete item
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title="Delete item?"
            description="This cannot be undone."
            confirmLabel="Delete"
            returnFocusTo={triggerRef}
            onConfirm={onConfirm}
          />
        </>
      );
    }

    render(<Harness />);
    const menuTrigger = screen.getByRole("button", { name: "Row actions" });

    // Open via menu, verify Cancel receives initial focus and Enter cancels safely.
    await user.click(menuTrigger);
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete item" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    const cancelBtn = within(dialog).getByRole("button", {
      name: strings.common.cancel,
    });
    await waitFor(() => expect(document.activeElement).toBe(cancelBtn));

    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onConfirm).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(menuTrigger));

    // Reopen and press Escape: closes safely and restores focus to trigger.
    await user.click(menuTrigger);
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete item" }),
    );
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onConfirm).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(menuTrigger));

    // Reopen, Tab from Cancel to Delete, press Enter: invokes onConfirm.
    await user.click(menuTrigger);
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete item" }),
    );
    const confirmDialog = await screen.findByRole("alertdialog");
    const confirmBtn = within(confirmDialog).getByRole("button", {
      name: "Delete",
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(confirmDialog).getByRole("button", {
          name: strings.common.cancel,
        }),
      ),
    );
    await user.tab();
    expect(document.activeElement).toBe(confirmBtn);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });
});
