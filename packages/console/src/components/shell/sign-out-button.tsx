"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useConsoleAuth } from "@/auth/context";
import { SignOutIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";

/** Ends the Console session, forgets every cached answer and goes to sign in. */
export function SignOutButton() {
  const auth = useConsoleAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const leave = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await auth.signOut().catch(() => undefined);
      queryClient.clear();
      router.replace(routes.signIn().pathname);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button variant="outline" size="sm" disabled={busy} onClick={leave}>
      <SignOutIcon className="size-3.5" />
      {busy ? strings.auth.signingOut : strings.auth.signOut}
    </Button>
  );
}
