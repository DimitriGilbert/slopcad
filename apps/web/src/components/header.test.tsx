/**
 * The app bar's destination links under a real router. The Workbench
 * entry carries `search: true` so a navigation from a URL that already
 * carries `?kernel=` resolves to a workbench target that keeps the param
 * — a plain Link would land with no destination search, the router's
 * search middleware would drop the inherited one, and the route's
 * `validateSearch` would re-default the kernel (`springrep`), silently
 * rebooting it. The second case pins the accepted residual: from a
 * kernel-less current URL the target carries no `?kernel` and the
 * default boots (see the link's doc comment in `header.tsx`).
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Header from "./header";

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({ data: null, error: null, isPending: false }),
  },
}));

/**
 * Mounts the header inside a minimal real router whose current location
 * is `initialUrl` — a real router is required because the assertion is
 * the RESOLVED href: the router builds it from the current location's
 * search, which is exactly the preservation under test.
 */
function renderHeaderAt(initialUrl: string): void {
  const rootRoute = createRootRoute({ component: () => <Header /> });
  const homeRoute = createRoute({
    component: () => null,
    getParentRoute: () => rootRoute,
    path: "/",
  });
  const workbenchRoute = createRoute({
    component: () => null,
    getParentRoute: () => rootRoute,
    path: "/workbench-complete",
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [initialUrl] }),
    routeTree: rootRoute.addChildren([homeRoute, workbenchRoute]),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("Header", () => {
  it("preserves ?kernel= in the workbench link's resolved target when the current URL carries it", async () => {
    renderHeaderAt("/workbench-complete?kernel=manifold");

    const link = await screen.findByRole("link", { name: "Workbench" });
    expect(link.getAttribute("href")).toBe(
      "/workbench-complete?kernel=manifold",
    );
  });

  it("resolves a kernel-less workbench target from a kernel-less URL (the accepted residual)", async () => {
    renderHeaderAt("/");

    const link = await screen.findByRole("link", { name: "Workbench" });
    expect(link.getAttribute("href")).toBe("/workbench-complete");
  });
});
