import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";

export default function ConsoleNotFound() {
  return (
    <div className="grid min-h-screen grid-cols-1 place-items-center [overflow-wrap:anywhere] bg-background p-[min(6vw,1.5rem)]">
      <Card className="w-full max-w-md">
        <CardContent className="grid grid-cols-1 gap-4 p-[min(6vw,1.5rem)]">
          <div className="grid grid-cols-1 gap-1">
            <h1 className="text-lg font-semibold">
              {strings.common.notFoundTitle}
            </h1>
            <p className="text-sm text-muted-foreground">
              {strings.common.notFoundBody}
            </p>
          </div>
          <div>
            <Link className={buttonVariants({})} href={routes.home()}>
              {strings.common.backHome}
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
