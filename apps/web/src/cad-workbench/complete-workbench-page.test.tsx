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
 * evidence, not a wiring fact. The a11y block drives the kernel switch's
 * accessibility contract on the real chrome: the remounted radiogroup's
 * restored keyboard focus, the page's polite live region, and the
 * palette's Kernel rows (the real dialog, opened and clicked — cmdk
 * observes the list with a ResizeObserver and scrolls with
 * scrollIntoView, neither of which jsdom implements; no-op stubs keep
 * the component's real code path intact).
 */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import type { AppRouter } from "@slopcad/api/routers/index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FixtureSessionBackendId } from "../render-fixture/session-backend";

import { CompleteWorkbenchPage } from "./CompleteWorkbenchPage";

import { TRPCProvider } from "@/utils/trpc";

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
window.ResizeObserver = ResizeObserverStub;
Element.prototype.scrollIntoView = (): void => {};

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

describe("the kernel switch's accessibility contract", () => {
  /** The checked radio of the CURRENT group under one option's chip. */
  function checkedRadio(optionId: string): HTMLInputElement | null {
    return document.querySelector<HTMLInputElement>(
      `[data-testid="kernel-option-${optionId}"] input[type="radio"]:checked`,
    );
  }

  function announcement(): string {
    return (
      screen.getByTestId("workbench-kernel-announcement").textContent ?? ""
    );
  }

  it("does not move focus or announce on the initial mount — not even a ?kernel= seed remount", async () => {
    window.history.replaceState(null, "", "/workbench-complete?kernel=occt");
    renderPage();

    // The seed path REMOUNTS the body (the hydration-safe default boot,
    // then the URL's kernel) — a remount a switch must react to and a
    // boot must never steal focus through.
    await waitFor(() => {
      expect(
        document.getElementById("workbench-complete-occt-root"),
      ).not.toBeNull();
    });
    expect(document.activeElement).toBe(document.body);
    expect(
      document.querySelector('[data-testid="kernel-selector"]'),
    ).not.toBeNull();
    expect(announcement()).toBe("");
  });

  it("the selector's radio switch lands focus on the new checked radio and announces the kernel", async () => {
    window.history.replaceState(null, "", "/workbench-complete");
    renderPage();

    await waitFor(() => {
      expect(
        document.querySelector('[data-testid="kernel-selector"]'),
      ).not.toBeNull();
    });

    // The radio's change event — the seam a native radiogroup's arrow-key
    // walk fires as readily as a click.
    fireEvent.click(
      document.querySelector<HTMLInputElement>(
        '[data-testid="kernel-option-occt"] input[type="radio"]',
      ) as HTMLInputElement,
    );

    await waitFor(() => {
      expect(
        document.getElementById("workbench-complete-occt-root"),
      ).not.toBeNull();
    });
    // The keyed remount unmounted the focused radio; the remounted group
    // restored the keyboard place onto ITS checked radio.
    expect(document.activeElement).toBe(checkedRadio("occt"));
    expect(announcement()).toBe("Kernel switched to OpenCascade");
  });

  it("the palette's Kernel row — focus starting outside the selector — reaches the same outcome", async () => {
    window.history.replaceState(null, "", "/workbench-complete");
    renderPage();

    await waitFor(() => {
      expect(
        document.querySelector('[data-testid="kernel-selector"]'),
      ).not.toBeNull();
    });

    // The palette user's focus starts outside the selector (here: the
    // trigger); opening the modal moves it into the palette entirely.
    fireEvent.click(
      document.querySelector<HTMLElement>(
        '[data-testid="complete-command-menu-trigger"]',
      ) as HTMLElement,
    );
    await waitFor(() => {
      expect(
        document.querySelector('[data-cad-command-id="kernel-manifold"]'),
      ).not.toBeNull();
    });
    // The row runs the SAME onBackendChange writer the selector's radio
    // runs (command-catalog's Kernel group).
    fireEvent.click(
      document.querySelector<HTMLElement>(
        '[data-cad-command-id="kernel-manifold"]',
      ) as HTMLElement,
    );

    await waitFor(() => {
      expect(bootedBackends).toEqual(["springrep", "manifold"]);
    });
    expect(document.activeElement).toBe(checkedRadio("manifold"));
    expect(announcement()).toBe("Kernel switched to Manifold");
    // The palette path syncs the URL like any other switch.
    expect(window.location.search).toBe("?kernel=manifold");
  });
});
