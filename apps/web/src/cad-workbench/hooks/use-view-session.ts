/**
 * The Phase 45 viewport view session, as ONE hook: the session state
 * (`viewSession`) plus its five writer callbacks, carved verbatim from the
 * complete workbench composition. Session state only, never serialized
 * (ADR: docs/architecture/adr-user-camera-overlay.md); every writer is a
 * user action — the strip's commands and the gesture commits that arrive
 * through the viewport's onUserCamera.
 *
 * The composition calls this exactly where the `useState` + callback block
 * used to sit, so the session cell keeps its old slot in the composition's
 * hook order.
 */

import { useCallback, useState } from "react";

import {
  createViewportViewSession,
  sessionWithConvention,
  sessionWithDisplayMode,
  sessionWithLightRig,
  sessionWithRenderQuality,
  sessionWithUserCamera,
  type ViewportViewSession,
} from "../viewport-view";

/** What {@link useViewSession} returns: the session record and its writers. */
export interface ViewSessionApi {
  /** The live session: camera overlay, display mode, convention, rig. */
  readonly session: ViewportViewSession;
  /** Writes (or clears) the user camera overlay (a gesture or view command). */
  readonly handleUserCamera: (
    camera: ViewportViewSession["userCamera"],
  ) => void;
  /** Switches the display mode. */
  readonly handleDisplayMode: (
    displayMode: ViewportViewSession["displayMode"],
  ) => void;
  /** Switches the projection-arrangement convention. */
  readonly handleConvention: (
    convention: ViewportViewSession["convention"],
  ) => void;
  /** Switches the light rig. */
  readonly handleLightRig: (rigId: string) => void;
  /** Switches the render quality. */
  readonly handleRenderQuality: (
    quality: ViewportViewSession["renderQuality"],
  ) => void;
}

/** The viewport view session (Phase 45): state plus its five user writers. */
export function useViewSession(): ViewSessionApi {
  const [viewSession, setViewSession] = useState<ViewportViewSession>(
    createViewportViewSession,
  );
  const handleUserCamera = useCallback(
    (camera: ViewportViewSession["userCamera"]) => {
      setViewSession((session) => sessionWithUserCamera(session, camera));
    },
    [],
  );
  const handleDisplayMode = useCallback(
    (displayMode: ViewportViewSession["displayMode"]) => {
      setViewSession((session) => sessionWithDisplayMode(session, displayMode));
    },
    [],
  );
  const handleConvention = useCallback(
    (convention: ViewportViewSession["convention"]) => {
      setViewSession((session) => sessionWithConvention(session, convention));
    },
    [],
  );
  const handleLightRig = useCallback((rigId: string) => {
    setViewSession((session) => sessionWithLightRig(session, rigId));
  }, []);
  const handleRenderQuality = useCallback(
    (quality: ViewportViewSession["renderQuality"]) => {
      setViewSession((session) => sessionWithRenderQuality(session, quality));
    },
    [],
  );
  return {
    handleConvention,
    handleDisplayMode,
    handleLightRig,
    handleRenderQuality,
    handleUserCamera,
    session: viewSession,
  };
}
