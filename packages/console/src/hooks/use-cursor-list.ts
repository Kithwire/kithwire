"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import type { Page } from "../api/types";

/**
 * A cursor-paginated Admin API list: pages are appended by "load more", and
 * `items` flattens them.
 */
export function useCursorList<T>(
  queryKey: readonly unknown[],
  fetchPage: (
    cursor: string | undefined,
    signal?: AbortSignal,
  ) => Promise<Page<T>>,
  enabled = true,
) {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => fetchPage(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  return { ...query, items };
}
