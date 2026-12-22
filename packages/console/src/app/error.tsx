"use client";

import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";

export default function ConsoleError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="grid min-h-screen place-items-center bg-background p-6">
      <Card className="w-full max-w-md">
        <CardContent className="grid gap-4 p-6">
          <div className="grid gap-1">
            <h1 className="text-lg font-semibold">
              {strings.common.errorTitle}
            </h1>
            <p className="text-sm text-muted-foreground">
              {strings.common.unexpectedError}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => reset()}>{strings.common.retry}</Button>
            <Link
              className={buttonVariants({ variant: "outline" })}
              href={routes.home()}
            >
              {strings.common.backHome}
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
