import { strings } from "@/strings";
import { Button } from "./ui/button";

export function LoadMore({
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
}: {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
}) {
  if (!hasNextPage) return null;
  return (
    <div className="flex justify-center border-t p-2">
      <Button
        variant="ghost"
        size="sm"
        disabled={isFetchingNextPage}
        onClick={() => fetchNextPage()}
      >
        {isFetchingNextPage ? strings.common.loading : strings.common.loadMore}
      </Button>
    </div>
  );
}
