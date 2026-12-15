/**
 * The geometry-kernel selector: the one reusable control that names which
 * kernel the workbench boots — SpringRep (the exact B-rep default),
 * OpenCascade, or Manifold. Purely presentational: it holds no state,
 * imports no engine surface, and knows nothing about session lifecycles —
 * the host owns the value and the remount law (backend is boot-time
 * configuration; see `./engine/session-boot` — "remount the host to change
 * it"). Every option's description is the truthful one-line capability
 * statement from `docs/guides/kernels.md`'s matrix, never marketing.
 *
 * The control speaks the cockpit's status-row register (the DRO band's
 * dim-caption + mono-cell vocabulary) so it rides the status band's free
 * right end beside the share bar without consuming layout height — the
 * same contract `WorkbenchShareBar` keeps. The accessibility shape is the
 * configuration switcher's (`@slopcad/ui` cad-configuration-panel): a
 * `role="radiogroup"` fieldset with an sr-only legend and one native
 * radio per kernel, so arrow-key navigation and the checked state come
 * from the platform, not a roving-tabindex imitation. The sr-only radios
 * cannot paint a focus ring, so each chip's label wears the product's
 * `has-[:focus-visible]:outline-*` treatment (the configuration panel's
 * file-input precedent); and because the host's keyed remount unmounts
 * the radiogroup on every switch, the host's pending-focus flag
 * (`pendingFocusRef`) restores the keyboard place onto the newly checked
 * radio — the page-level live region announces the switch itself.
 */

import { useEffect, useRef } from "react";
import type { ReactElement, RefObject } from "react";
import type { FixtureSessionBackendId } from "../render-fixture/session-backend";

/** One selectable kernel: its boot id, label, truthful one-liner. */
export interface KernelSelectorOption {
  readonly id: FixtureSessionBackendId;
  readonly label: string;
  /** The one-line capability truth (docs/guides/kernels.md's matrix). */
  readonly description: string;
}

/**
 * The three bootable kernels, display order: the default first, then the
 * B-rep that carries what the default declines, then the mesh kernel.
 */
export const KERNEL_SELECTOR_OPTIONS: readonly KernelSelectorOption[] = [
  {
    id: "springrep",
    label: "SpringRep",
    description: "Exact B-rep — the default",
  },
  {
    id: "occt",
    label: "OpenCascade",
    description: "B-rep with surface ops, IGES/.brep exchange",
  },
  {
    id: "manifold",
    label: "Manifold",
    description: "Mesh kernel — fast, no fillets",
  },
] as const;

/** True when `value` is one of the three bootable kernel ids. */
export function isKernelSelectorId(
  value: unknown,
): value is FixtureSessionBackendId {
  return KERNEL_SELECTOR_OPTIONS.some((option) => option.id === value);
}

/**
 * The kernel `?kernel=` search-param value, or `null` when absent or not
 * one of the bootable ids (the caller keeps its default then — the URL
 * never invents a fourth kernel).
 */
export function kernelFromSearchParam(
  value: string | null,
): FixtureSessionBackendId | null {
  return value !== null && isKernelSelectorId(value) ? value : null;
}

/** Props of {@link KernelSelector}. */
export interface KernelSelectorProps {
  /** The booted kernel id (the host's truth; boot-time configuration). */
  readonly value: FixtureSessionBackendId;
  /** Receives the next kernel id (the host remounts its engine host). */
  readonly onChange: (next: FixtureSessionBackendId) => void;
  /** The fieldset's element id (label wiring; optional). */
  readonly id?: string;
  /**
   * The host's pending-focus flag, consumed exactly once on THIS mount:
   * a kernel switch unmounts the focused control (the host's keyed
   * remount), so the host raises the flag in the same handler that
   * switches the kernel and this remounted selector restores the
   * keyboard place — `focus()` on its checked radio — then clears the
   * flag. Absent or still `false` on the initial mount, the page's first
   * boot never steals focus.
   */
  readonly pendingFocusRef?: RefObject<boolean>;
}

/** The radiogroup: one dim caption, one native radio per kernel. */
export function KernelSelector({
  id,
  onChange,
  pendingFocusRef,
  value,
}: KernelSelectorProps): ReactElement {
  // The checked input of THIS mount. Refs commit before effects, so the
  // mount effect below always sees the radio that `value` checked.
  const checkedRadioRef = useRef<HTMLInputElement | null>(null);

  // Focus restoration, exactly once per mount: when the host flagged an
  // explicit kernel switch, the keyed remount has already dropped the
  // user's place — take it back onto the newly checked radio, then clear
  // the flag so no later mount ever acts on a stale request.
  useEffect(() => {
    if (pendingFocusRef?.current !== true) {
      return;
    }
    pendingFocusRef.current = false;
    checkedRadioRef.current?.focus();
  }, [pendingFocusRef]);

  return (
    <fieldset
      aria-label="Geometry kernel"
      className="flex h-7 shrink-0 items-center gap-1.5 font-mono text-data whitespace-nowrap"
      data-testid="kernel-selector"
      id={id}
      role="radiogroup"
    >
      <legend className="sr-only">Geometry kernel</legend>
      <span aria-hidden="true" className="label-section ink-faint">
        kernel
      </span>
      {KERNEL_SELECTOR_OPTIONS.map((option) => {
        const active = option.id === value;
        return (
          <label
            className={`flex h-5 cursor-pointer items-center rounded-sm border px-1.5 leading-none transition-colors duration-(--dur-state) has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-(--focus) ${
              active
                ? "border-rule bg-well ink"
                : "border-transparent ink-dim hover:bg-well"
            }`}
            data-active={active}
            data-testid={`kernel-option-${option.id}`}
            key={option.id}
            title={option.description}
          >
            <input
              aria-label={`${option.label} — ${option.description}`}
              checked={active}
              className="sr-only"
              name="workbench-kernel"
              onChange={() => {
                onChange(option.id);
              }}
              ref={active ? checkedRadioRef : undefined}
              type="radio"
              value={option.id}
            />
            {option.label}
          </label>
        );
      })}
    </fieldset>
  );
}
