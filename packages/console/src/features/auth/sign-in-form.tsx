"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useConsoleAuth } from "@/auth/context";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSearchParam } from "@/hooks/use-search-param";
import { routes, safeNextPath } from "@/lib/routes";
import { strings } from "@/strings";

export function SignInForm() {
  const auth = useConsoleAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const rawNext = useSearchParam("next");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFailed(null);
    const refusal = await auth
      .signIn(email, password)
      .catch(() => strings.auth.signInFailed);
    setBusy(false);
    if (refusal !== null) {
      setFailed(refusal || strings.auth.signInFailed);
      return;
    }
    queryClient.clear();
    const target = safeNextPath(rawNext) ?? routes.home().pathname;
    router.replace(target);
  };

  return (
    <Card className="shadow-overlay">
      <CardContent className="grid grid-cols-1 gap-5 p-[min(6vw,1.5rem)] sm:p-8">
        <div className="grid grid-cols-1 gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {strings.auth.signInTitle}
          </h1>
          <p className="text-sm text-muted-foreground">
            {strings.auth.signInHint}
          </p>
        </div>
        <form className="grid grid-cols-1 gap-4" onSubmit={submit}>
          <div className="grid grid-cols-1 gap-1.5">
            <Label htmlFor="email">{strings.auth.email}</Label>
            <Input
              id="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            <Label htmlFor="password">{strings.auth.password}</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          {failed && <Alert variant="destructive">{failed}</Alert>}
          <Button size="lg" type="submit" disabled={busy}>
            {busy ? strings.auth.signingIn : strings.auth.signIn}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
