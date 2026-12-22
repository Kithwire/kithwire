"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { useConsoleAuth } from "@/auth/context";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";

const MIN_PASSWORD = 8;

/** Why a new password cannot be submitted yet, or null. */
function passwordProblem(password: string, confirmation: string) {
  if (password.length < MIN_PASSWORD) return strings.auth.passwordTooShort;
  if (password !== confirmation) return strings.auth.passwordsDiffer;
  return null;
}

/**
 * The token of the link that opened this page, held in memory only.
 *
 * It arrives in the fragment (`#token=…`), the one part of a URL a browser
 * sends to no server: it reaches no proxy's access log and no `Referer`. The
 * page takes it out of the address bar and the history entry as it mounts,
 * before the Console's first request, and sends it only in the body of the
 * request that sets the password. `null` until the address has been read.
 */
function useLinkToken(): string | undefined | null {
  const [token, setToken] = useState<string | undefined | null>(null);
  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.hash.slice(1)).get(
      "token",
    );
    if (fromLink) {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
      setToken(fromLink);
      // An effect that runs again (React's strict mode) finds the address
      // already cleared: it keeps the token the first run took.
    } else setToken((known) => known ?? undefined);
  }, []);
  return token;
}

/** The page a set-password link opens: `/console/set-password/#token=…`. */
export function SetPasswordForm() {
  const auth = useConsoleAuth();
  const token = useLinkToken();
  const [password, setValue] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [problem, setProblem] = useState<string | null>(null);

  if (state === "done")
    return (
      <Card className="shadow-overlay">
        <CardContent className="grid grid-cols-1 gap-5 p-[min(6vw,1.5rem)] sm:p-8">
          <Alert variant="success">{strings.auth.setPasswordDone}</Alert>
          <Link className={buttonVariants({})} href={routes.signIn()}>
            {strings.auth.goToSignIn}
          </Link>
        </CardContent>
      </Card>
    );

  // The address has not been read yet (the first render, and the export's).
  if (token === null) return null;
  if (token === undefined)
    return (
      <Card className="shadow-overlay">
        <CardContent className="grid grid-cols-1 gap-5 p-[min(6vw,1.5rem)] sm:p-8">
          <h1 className="text-2xl font-semibold tracking-tight">
            {strings.auth.setPasswordTitle}
          </h1>
          <Alert variant="destructive">{strings.auth.missingToken}</Alert>
          <Link
            className={buttonVariants({ variant: "outline" })}
            href={routes.signIn()}
          >
            {strings.auth.goToSignIn}
          </Link>
        </CardContent>
      </Card>
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const invalid = passwordProblem(password, confirmation);
    setProblem(invalid);
    if (invalid) return;
    setState("busy");
    const result = await auth.setPassword(token, password);
    if (!result.ok) {
      setState("idle");
      if (result.kind === "rate_limited") {
        setProblem(strings.auth.setPasswordRateLimited);
      } else if (result.kind === "transient") {
        setProblem(strings.auth.setPasswordUnavailable);
      } else {
        setProblem(strings.auth.setPasswordFailed);
      }
      return;
    }
    setState("done");
  };

  return (
    <Card className="shadow-overlay">
      <CardContent className="grid grid-cols-1 gap-5 p-[min(6vw,1.5rem)] sm:p-8">
        <div className="grid grid-cols-1 gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {strings.auth.setPasswordTitle}
          </h1>
          <p className="text-sm text-muted-foreground">
            {strings.auth.setPasswordHint}
          </p>
        </div>
        <form className="grid grid-cols-1 gap-4" onSubmit={submit}>
          <div className="grid grid-cols-1 gap-1.5">
            <Label htmlFor="new-password">{strings.auth.newPassword}</Label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(event) => setValue(event.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            <Label htmlFor="confirm-password">
              {strings.auth.confirmPassword}
            </Label>
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              required
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </div>
          {problem && <Alert variant="destructive">{problem}</Alert>}
          <Button size="lg" type="submit" disabled={state === "busy"}>
            {state === "busy"
              ? strings.auth.settingPassword
              : strings.auth.setPassword}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
