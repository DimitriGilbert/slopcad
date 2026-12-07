/**
 * The first-run sketch hint's storage seam: the persisted dismissal key
 * and its tolerant reader, shared by `complete-workbench.tsx`.
 */

/** Persistence: dismissed once per browser (entering sketch mode counts as
 * dismissed — the discovery worked). */
export const SKETCH_HINT_STORAGE_KEY = "slopcad.sketch-hint.dismissed";

/** Reads the hint's persisted dismissal, tolerating stripped storage. */
export function sketchHintStoredDismissal(): boolean {
  try {
    return window.localStorage.getItem(SKETCH_HINT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}
