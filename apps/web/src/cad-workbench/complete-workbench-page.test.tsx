/**
 * The complete workbench PAGE's kernel-wiring contract (the route merge):
 *
 * - the `?kernel=` search param seeds the booted kernel — valid ids only,
 *   the default boot otherwise — and the root id follows the kernel
 *   (`workbench-complete-occt-root` under OCCT, so every locator keyed to
 *   the retired OCCT route's root keeps answering);
 * - a pinned `backend` prop WINS over the URL (routes and tests may pin),
 *   and the in-page selector is then structurally absent — the `hasIo`
 *   honesty law, never a control that cannot work;
 * - switching through the selector exercises the REMOUNT LAW: the keyed
 *   body unmounts (its session disposed) and the next boot carries the
 *   new backend, with `history.replaceState` keeping the URL in
 *   agreement — the same writer the palette's Kernel rows run.
 *
 * The engine's worker session is stubbed at the boot seam (the
 * workbench-engine suite's pattern): every boot's backend id is recorded
 * so the remount law is asserted on the real boots, not on markup alone.
 * The R3F viewport is stubbed to nothing — Canvas rendering is browser
 * evidence, not a wiring fact.
 */

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import type { AppRouter } from "@slopcad/api/routers/index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FixtureSessionBackendId } from "../render-fixture/session-backend";

import { CompleteWorkbenchPage } from "./CompleteWorkbenchPage";

import { TRPCProvider } from "@/utils/trpc";

/** Every boot the stubbed session recorded, in order (the remount seam). */
const bootedBackends: (FixtureSessionBackendId | undefined)[] = [];

vi.mock("../render-fixture/fixture-session", () => ({
  bootRenderFixtureSession: (
    _targets: unknown,
    _onApplied: unknown,
    options?: { backend?: FixtureSessionBackendId },
  ): {
    dispatch(): void;
    dispatchDocument(): void;
    dispose(): void;
  } => {
    bootedBackends.push(options?.backend);
    return {
      dispatch: () => {},
      dispatchDocument: () => {},
      dispose: () => {},
    };
  },
  faceAnchorSurface: (): string => "[]",
}));

vi.mock("@slopcad/ui/components/cad/cad-viewport", () => ({
  CadViewport: (): null => null,
}));

beforeEach(() => {
  bootedBackends.length = 0;
});

afterEach(cleanup);

/** Renders the page under the providers the route's shell supplies. */
function renderPage(props?: { backend?: FixtureSessionBackendId }): void {
  const queryClient = new QueryClient();
  const trpcClient = createTRPCClient<AppRouter>({
    links: [httpBatchLink({ url: "/api/trpc" })],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
        <CompleteWorkbenchPage backend={props?.backend} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

describe("the complete workbench page's kernel wiring", () => {
  it("seeds the boot from the ?kernel= search param and keys the root", async () => {
    window.history.replaceState(null, "", "/workbench-complete?kernel=occt");
    renderPage();

    // The hydration-safe seed: the first client render boots the default
    // (matching the server shell), then the mount effect remounts onto
    // the URL's kernel — the remount law does the switch.
    await waitFor(() => {
      expect(bootedBackends).toContain("occt");
    });
    await waitFor(() => {
      expect(
        document.getElementById("workbench-complete-occt-root"),
      ).not.toBeNull();
    });
    expect(
      document
        .getElementById("workbench-complete-occt-root")
        ?.getAttribute("data-kernel"),
    ).toBe("occt");
  });

  it("ignores a junk ?kernel= value (the default boot)", async () => {
    window.history.replaceState(null, "", "/workbench-complete?kernel=jscad");
    renderPage();

    await waitFor(() => {
      expect(document.getElementById("workbench-complete-root")).not.toBeNull();
    });
    // One boot, the default — a junk param never invents a fourth kernel.
    expect(bootedBackends).toEqual(["springrep"]);
    expect(
      document
        .getElementById("workbench-complete-root")
        ?.getAttribute("data-kernel"),
    ).toBe("springrep");
  });

  it("a pinned backend prop wins over the URL and hides the selector", async () => {
    window.history.replaceState(null, "", "/workbench-complete?kernel=occt");
    renderPage({ backend: "manifold" });

    await waitFor(() => {
      expect(document.getElementById("workbench-complete-root")).not.toBeNull();
    });
    // One boot, the pinned one — and never the URL's.
    expect(bootedBackends).toEqual(["manifold"]);
    expect(
      document
        .getElementById("workbench-complete-root")
        ?.getAttribute("data-kernel"),
    ).toBe("manifold");
    // The honest absence: a control that cannot switch is not rendered.
    expect(
      document.querySelector('[data-testid="kernel-selector"]'),
    ).toBeNull();
    // The URL is the host's, untouched by a boot it did not drive.
    expect(window.location.search).toBe("?kernel=occt");
  });

  it("the selector remounts the body onto the picked kernel and syncs the URL", async () => {
    window.history.replaceState(null, "", "/workbench-complete");
    renderPage();

    await waitFor(() => {
      expect(
        document.querySelector('[data-testid="kernel-selector"]'),
      ).not.toBeNull();
    });
    expect(bootedBackends).toEqual(["springrep"]);

    fireEvent.click(
      document.querySelector<HTMLElement>(
        '[data-testid="kernel-option-occt"]',
      ) as HTMLElement,
    );

    // The remount law: a SECOND boot carrying the new backend, the old
    // root gone, the OCCT root keyed in, and the URL carrying the boot.
    await waitFor(() => {
      expect(bootedBackends).toEqual(["springrep", "occt"]);
    });
    await waitFor(() => {
      expect(
        document.getElementById("workbench-complete-occt-root"),
      ).not.toBeNull();
    });
    expect(document.getElementById("workbench-complete-root")).toBeNull();
    expect(window.location.search).toBe("?kernel=occt");
  });
});
