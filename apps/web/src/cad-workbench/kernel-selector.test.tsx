/**
 * The kernel selector's component contract: the three bootable kernels
 * in display order (the default first) with their truthful one-line
 * descriptions, the radiogroup aria contract (the configuration
 * switcher's discipline), the checked state following `value` — and
 * `onChange` firing exactly once per option pick. The sr-only radios
 * cannot paint a focus ring, so the chip LABEL wears the product's
 * `has-[:focus-visible]` outline trio (asserted here as the className
 * contract — jsdom does not render focus-visible); and the host's
 * pending-focus flag is consumed exactly once per mount (focus onto the
 * checked radio, flag cleared), so a keyed remount restores the keyboard
 * place while a first boot never steals it. Plus the search-param
 * helpers the route and the page share: only the three bootable ids
 * pass, everything else falls back to the caller's default.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isKernelSelectorId,
  KERNEL_SELECTOR_OPTIONS,
  kernelFromSearchParam,
  KernelSelector,
} from "./kernel-selector";

afterEach(cleanup);

describe("KernelSelector", () => {
  it("renders the three bootable kernels in display order, the default first", () => {
    render(<KernelSelector onChange={() => {}} value="springrep" />);
    const group = screen.getByTestId("kernel-selector");
    // The DOM order IS the option table's order: springrep, occt,
    // manifold (the default first, then the B-rep that carries what the
    // default declines, then the mesh kernel).
    expect(KERNEL_SELECTOR_OPTIONS.map((option) => option.id)).toEqual([
      "springrep",
      "occt",
      "manifold",
    ]);
    expect(
      Array.from(group.querySelectorAll("[data-testid]")).map(
        (element) => element.getAttribute("data-testid") ?? "",
      ),
    ).toEqual([
      "kernel-option-springrep",
      "kernel-option-occt",
      "kernel-option-manifold",
    ]);
  });

  it("carries the radiogroup aria contract and the truthful descriptions", () => {
    render(<KernelSelector onChange={() => {}} value="occt" />);
    const group = screen.getByTestId("kernel-selector");
    expect(group.getAttribute("role")).toBe("radiogroup");
    expect(group.getAttribute("aria-label")).toBe("Geometry kernel");
    // Every option's one-liner is the capability truth from
    // docs/guides/kernels.md — carried by the radio's accessible name and
    // the chip's tooltip, never invented per host.
    expect(
      screen
        .getByTestId("kernel-option-springrep")
        .querySelector('input[type="radio"]')
        ?.getAttribute("aria-label"),
    ).toBe("SpringRep — Exact B-rep — the default");
    expect(screen.getByTestId("kernel-option-occt").getAttribute("title")).toBe(
      "B-rep with surface ops, IGES/.brep exchange",
    );
    expect(
      screen.getByTestId("kernel-option-manifold").getAttribute("title"),
    ).toBe("Mesh kernel — fast, no fillets");
  });

  it("marks exactly the value's option checked", () => {
    render(<KernelSelector onChange={() => {}} value="manifold" />);
    const checked = KERNEL_SELECTOR_OPTIONS.map(
      (option) =>
        screen
          .getByTestId(`kernel-option-${option.id}`)
          .querySelector<HTMLInputElement>('input[type="radio"]')?.checked,
    );
    expect(checked).toEqual([false, false, true]);
  });

  it("fires onChange once with the picked kernel id", () => {
    const onChange = vi.fn();
    render(<KernelSelector onChange={onChange} value="springrep" />);
    fireEvent.click(screen.getByTestId("kernel-option-occt"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("occt");
  });

  it("wears the focus-visible outline trio on the chip label, not the sr-only input", () => {
    render(<KernelSelector onChange={() => {}} value="springrep" />);
    // The radios are sr-only, so their UA ring is clipped away: the LABEL
    // must carry the treatment (the configuration panel's exact trio).
    // jsdom cannot render focus-visible — a UA heuristic, not a style —
    // so the assertable contract is the className itself.
    for (const testId of [
      "kernel-option-springrep",
      "kernel-option-occt",
      "kernel-option-manifold",
    ]) {
      const className = screen.getByTestId(testId).className;
      expect(className).toContain("has-[:focus-visible]:outline-2");
      expect(className).toContain("has-[:focus-visible]:outline-offset-1");
      expect(className).toContain("has-[:focus-visible]:outline-(--focus)");
    }
  });

  it("focuses the checked radio on mount only when the pending-focus flag is raised, then clears it", () => {
    const pendingFocusRef = { current: true };
    render(
      <KernelSelector
        onChange={() => {}}
        pendingFocusRef={pendingFocusRef}
        value="occt"
      />,
    );
    expect(document.activeElement).toBe(
      screen.getByLabelText(
        "OpenCascade — B-rep with surface ops, IGES/.brep exchange",
      ),
    );
    // Consumed exactly once: a later mount (the next switch) must not act
    // on a stale request — and the host cleared it, not the selector's
    // render.
    expect(pendingFocusRef.current).toBe(false);
  });

  it("does not move focus on mount while the pending-focus flag is unset", () => {
    render(<KernelSelector onChange={() => {}} value="springrep" />);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("the kernel search-param helpers", () => {
  it("accepts exactly the three bootable ids", () => {
    for (const id of ["springrep", "occt", "manifold"]) {
      expect(isKernelSelectorId(id)).toBe(true);
      expect(kernelFromSearchParam(id)).toBe(id);
    }
  });

  it("rejects absent, junk, and case-mangled values", () => {
    expect(kernelFromSearchParam(null)).toBeNull();
    expect(kernelFromSearchParam("jscad")).toBeNull();
    expect(kernelFromSearchParam("OCCT")).toBeNull();
    expect(kernelFromSearchParam("")).toBeNull();
    expect(isKernelSelectorId(1)).toBe(false);
  });
});
