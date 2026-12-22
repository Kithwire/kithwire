import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { createAdminClient } from "@/api/admin-client";
import { AdminClientProvider } from "@/api/context";
import type { Me, RoleGrant } from "@/api/types";
import { createConsoleAuth } from "@/auth/auth-client";
import { ConsoleAuthProvider } from "@/auth/context";
import { ToastProvider } from "@/components/ui/toast";
import { fakeAdminApi } from "./fake-admin-api";
import { navigation } from "./navigation";

const AUTH_ORIGIN = "http://console.test";

export const operator = (roles: RoleGrant[], isOwner = false): Me => ({
  id: "op-1",
  email: "ops@example.com",
  name: "Ops",
  is_owner: isOwner,
  roles,
});

/**
 * Renders a Console page for an Operator against an in-memory Admin API (and
 * `/api/auth`), at `pathname?search`.
 */
export function renderPage(
  ui: ReactNode,
  {
    me,
    routes = {},
    pathname = "/",
    search = {},
  }: {
    me: Me;
    routes?: Record<string, unknown>;
    pathname?: string;
    search?: Record<string, string>;
  },
) {
  navigation.reset(pathname, search);
  const api = fakeAdminApi({ "GET /me": me, ...routes });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const client = createAdminClient({ origin: "", fetch: api.fetch });
  const auth = createConsoleAuth({ origin: AUTH_ORIGIN, fetch: api.fetch });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ToastProvider>
      <QueryClientProvider client={queryClient}>
        <AdminClientProvider client={client}>
          <ConsoleAuthProvider auth={auth}>{children}</ConsoleAuthProvider>
        </AdminClientProvider>
      </QueryClientProvider>
    </ToastProvider>
  );
  const view = render(ui, { wrapper });
  return { ...view, api, queryClient };
}
