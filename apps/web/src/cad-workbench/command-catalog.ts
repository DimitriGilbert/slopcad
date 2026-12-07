/**
 * The complete workbench's command catalog, as a PURE builder: the keyword
 * maps and `buildWorkbenchCommands(deps)` — the ~460-line `commands` memo
 * body carved verbatim out of the composition. Every closed-over value the
 * memo read is now an explicit field of {@link WorkbenchCommandDeps}; the
 * composition builds the deps object inside its `useMemo` callback under
 * the SAME dep-list semantics as before (same inputs → same catalog).
 *
 * COMMAND IDS AND GROUP ORDER ARE PINNED: the command-surface audit
 * (`apps/web/e2e-workbench/command-surface.checklist.json` +
 * `scripts/command-surface-audit.mjs`, and the e2e session's row-set
 * equality check) matches the route's menu rows against this catalog
 * exactly, both directions. Do not rename an id, regroup a row, or
 * reorder the pushes.
 *
 * This module is the future KernelSelector plug seam: when command
 * enablement grows per-kernel awareness, the deps object is the one
 * surface a selector replaces — keep every dep explicit and documented.
 */

import type { RenderCamera } from "@slopcad/cad-core";
import {
  MEASURE_TOOL_ID,
  ROTATE_TOOL_ID,
  SELECT_TOOL_ID,
} from "@slopcad/cad-react";
import type { CadCommandDescriptor } from "@slopcad/ui/components/cad/cad-command-menu";
import type { AgentChatSession } from "@slopcad/ui/agent/chat/session-slot";
import type { AgentChatView } from "../agent/chat/view-state";
import type { FixtureSessionBackendId } from "../render-fixture/session-backend";
import type { FeatureDialogKind } from "./feature-dialog-host";
import type { WorkbenchEngine } from "./workbench-engine";

import { createAgentChatCommands } from "../agent/chat/chat-commands";
import {
  faceOpFormTitle,
  primitiveFormTitle,
  topologyCutFormTitle,
} from "./feature-forms";
import { KERNEL_SELECTOR_OPTIONS } from "./kernel-selector";
import { PRIMITIVE_KINDS, type PrimitiveKind } from "./primitive";
import { TOPOLOGY_CUT_KINDS, type TopologyCutKind } from "./topology-pick";
import { FACE_OP_KINDS, type FaceOpKind } from "./face-op-pick";

/**
 * The primitive verbs' search keywords: the kind's own name plus the
 * synonyms an author types for it (`cube`, `ball`, `rod`, …) and the
 * shared "primitive solid" vocabulary, so a blank-bench author finds the
 * sketch-free path from the command menu.
 */
const PRIMITIVE_COMMAND_KEYWORDS: Readonly<Record<PrimitiveKind, string>> = {
  box: "box cube cuboid block rectangular primitive solid create add",
  sphere: "sphere ball round primitive solid create add",
  cylinder: "cylinder rod tube round primitive solid create add",
  cone: "cone taper frustum point primitive solid create add",
};

/**
 * The topology-cut verbs' search keywords: the kind's name plus the
 * synonyms an author types for it (`round`, `bevel`, `hollow`, …).
 */
const TOPOLOGY_CUT_COMMAND_KEYWORDS: Readonly<Record<TopologyCutKind, string>> =
  {
    fillet: "fillet round radius blend edge edges pick solid modify",
    chamfer: "chamfer bevel edge edges distance pick solid modify",
    shell: "shell hollow open face faces wall thickness pick solid modify",
  };

/**
 * The face-op verbs' search keywords: the kind's name plus the synonyms
 * an author types for it (`push`, `pull`, `remove`, `flatten`, …).
 */
const FACE_OP_COMMAND_KEYWORDS: Readonly<Record<FaceOpKind, string>> = {
  moveFace: "move face push pull offset axis distance pick solid modify direct",
  deleteFace: "delete face remove heal pick solid modify direct",
  replaceFace: "replace face datum plane flatten trim pick solid modify direct",
};

/**
 * The face-op verbs' command-menu ids: kebab-case, the menu's multi-word
 * id convention (`move-body`, `pattern-path`, `sketch-on-face`).
 */
const FACE_OP_COMMAND_IDS: Readonly<Record<FaceOpKind, string>> = {
  moveFace: "move-face",
  deleteFace: "delete-face",
  replaceFace: "replace-face",
};

/**
 * Every input the catalog reads. One object instead of ~30 closure
 * captures: the composition's `useMemo` dep list names the same facts,
 * and the builder is pure in exactly those facts.
 */
export interface WorkbenchCommandDeps {
  /** The tool surface (arming verbs, one row per tool id). */
  readonly toolsApi: WorkbenchEngine["toolsApi"];
  /** The history surface (undo/redo enablement and runs). */
  readonly historyApi: WorkbenchEngine["historyApi"];
  /** The rollback marker, or `null` (the clear-rollback verb's gate). */
  readonly rollback: WorkbenchEngine["rollback"];
  /** Clears the rollback marker. */
  readonly setRollback: WorkbenchEngine["setRollback"];
  /** How many entities are selected (the clear-selection verb's gate). */
  readonly selectionCount: number;
  /** Clears the selection. */
  readonly clearSelection: () => void;
  /** Enters a workspace mode (the sketch-workspace verb). */
  readonly setMode: WorkbenchEngine["setMode"];
  /** Whether the document holds two or more sketches (create-verb gate). */
  readonly canAuthorSketchFeatures: boolean;
  /** Whether the document carries an extrusion (the last-extrude gates). */
  readonly hasExtrudeBase: boolean;
  /** Whether exactly one face reference is selected (sketch-on-face). */
  readonly hasFaceSelection: boolean;
  /** Runs the sketch-on-face pick for the currently selected face. */
  readonly sketchOnSelectedFace: () => void;
  /** The datum-plane pool size (surface-create, split, mirror, replaceFace). */
  readonly datumPlaneCount: number;
  /** The sheet-body pool size (the surface verb family's gates). */
  readonly sheetCount: number;
  /** The computable-body pool size (topology/face-op/boolean gates). */
  readonly featureProducedBodyCount: number;
  /** The duplicate-source pool size (the duplicate verb's gate). */
  readonly duplicateBodyCount: number;
  /** An extrusion the QUICK hole verb can cut, or `undefined`. */
  readonly holeBase: WorkbenchEngine["holeBase"];
  /** Runs the quick hole verb. */
  readonly handleHole: WorkbenchEngine["handleHole"];
  /** Opens one feature dialog by kind. */
  readonly openFeatureDialog: (kind: FeatureDialogKind) => void;
  /** The applied render state, or `null` (the export verbs' gate). */
  readonly applied: WorkbenchEngine["applied"];
  /** Whether the host wired IO adapters (the File commands' existence). */
  readonly hasIo: boolean;
  /** Opens the export dialog. */
  readonly setExportDialogOpen: (open: boolean) => void;
  /** Opens the import dialog. */
  readonly setImportDialogOpen: (open: boolean) => void;
  /** Exports the viewport snapshot as a PNG. */
  readonly exportSnapshotPng: () => void | Promise<void>;
  /** Exports a camera series around `base` (the turntable verb). */
  readonly exportTurntableSeries: (base: RenderCamera) => void | Promise<void>;
  /** Exports the isometric series. */
  readonly exportIsometricSeries: () => void | Promise<void>;
  /** Whether an imported-mesh preview is on the stage. */
  readonly showingPreview: boolean;
  /** The import preview's camera, or `null` (the turntable verb's base). */
  readonly previewCamera: RenderCamera | null;
  /** The session's user camera overlay, or `null`. */
  readonly userCamera: RenderCamera | null;
  /** The mounted chat panel's session, or `null` while chat is closed. */
  readonly agentChatSession: AgentChatSession | null;
  /** The live right-sidebar view (the agent toggle's label + target). */
  readonly agentChatView: AgentChatView;
  /** Receives the next right-sidebar view. */
  readonly setAgentChatView: (view: AgentChatView) => void;
  /**
   * The booted kernel id (the Kernel rows' active disable — the armed
   * tool row's precedent). The session-boot default applies when absent.
   */
  readonly backend?: FixtureSessionBackendId;
  /**
   * The kernel-switch writer: the SAME callback the in-page selector
   * runs (`./kernel-selector` — the host remounts onto the next kernel,
   * the boot law). When `undefined` — a host that pins the backend — the
   * Kernel rows are structurally absent (the `hasIo` law: never a verb
   * that cannot run).
   */
  readonly onBackendChange?:
    ((next: FixtureSessionBackendId) => void) | undefined;
}

/**
 * Builds the command list: every command the composition can honestly
 * run, one descriptor per verb, pure in `deps`. The composition memoizes
 * the result under the same dep list the pre-carve memo used; this body
 * is that memo's body verbatim, its closure captures spelled as deps.
 */
export function buildWorkbenchCommands(
  deps: WorkbenchCommandDeps,
): readonly CadCommandDescriptor[] {
  const {
    agentChatSession,
    agentChatView,
    applied,
    backend,
    canAuthorSketchFeatures,
    clearSelection,
    datumPlaneCount,
    duplicateBodyCount,
    exportIsometricSeries,
    exportSnapshotPng,
    exportTurntableSeries,
    featureProducedBodyCount,
    handleHole,
    hasExtrudeBase,
    hasFaceSelection,
    hasIo,
    historyApi,
    holeBase,
    onBackendChange,
    openFeatureDialog,
    previewCamera,
    rollback,
    selectionCount,
    setAgentChatView,
    setExportDialogOpen,
    setImportDialogOpen,
    setMode,
    setRollback,
    sheetCount,
    showingPreview,
    sketchOnSelectedFace,
    toolsApi,
    userCamera,
  } = deps;
  const list: CadCommandDescriptor[] = [];
  const toolLabels: Readonly<Record<string, string>> = {
    [SELECT_TOOL_ID]: "Select",
    [MEASURE_TOOL_ID]: "Measure",
    [ROTATE_TOOL_ID]: "Rotate",
  };
  toolsApi.toolIds.forEach((toolId, index) => {
    list.push({
      disabled: toolsApi.phase === "active" && toolsApi.activeToolId === toolId,
      group: "Tools",
      id: `tool-${toolId}`,
      keywords: "activate tool arm",
      label: toolLabels[toolId] ?? toolId,
      run: () => {
        toolsApi.arm(toolId);
      },
      shortcut: index < 9 ? String(index + 1) : undefined,
    });
  });
  list.push(
    {
      disabled: !historyApi.canUndo,
      group: "History",
      id: "undo",
      label: "Undo",
      run: () => {
        historyApi.undo();
      },
    },
    {
      disabled: !historyApi.canRedo,
      group: "History",
      id: "redo",
      label: "Redo",
      run: () => {
        historyApi.redo();
      },
    },
    {
      disabled: rollback === null,
      group: "History",
      id: "clear-rollback",
      keywords: "timeline marker",
      label: "Remove rollback point",
      run: () => {
        setRollback(null);
      },
    },
  );
  list.push(
    {
      disabled: selectionCount === 0,
      group: "Workspace",
      id: "clear-selection",
      keywords: "deselect",
      label: "Clear selection",
      run: clearSelection,
    },
    {
      group: "Workspace",
      id: "sketch",
      keywords: "draw extrude revolve create",
      label: "Sketch workspace",
      run: () => {
        setMode("sketch");
      },
    },
    {
      disabled: datumPlaneCount === 0,
      group: "Workspace",
      id: "surface-create",
      keywords: "surface sheet plane patch datum create base untrimmed",
      label: "Create a base sheet on a datum plane",
      run: () => {
        openFeatureDialog("surface-create");
      },
    },
    {
      disabled: sheetCount < 2,
      group: "Workspace",
      id: "surface-trim",
      keywords: "surface trim sheet tool region keep cut",
      label: "Trim one sheet by another",
      run: () => {
        openFeatureDialog("surface-trim");
      },
    },
    {
      disabled: sheetCount === 0,
      group: "Workspace",
      id: "surface-thicken",
      keywords: "surface thicken sheet solid wall thickness",
      label: "Thicken a sheet into a solid",
      run: () => {
        openFeatureDialog("surface-thicken");
      },
    },
    {
      disabled: sheetCount < 2,
      group: "Workspace",
      id: "surface-knit",
      keywords: "surface knit sew sheets shell tolerance stitch",
      label: "Knit sheets into a shell",
      run: () => {
        openFeatureDialog("surface-knit");
      },
    },
    {
      disabled: sheetCount === 0,
      group: "Workspace",
      id: "surface-offset",
      keywords: "surface offset sheet move distance normals",
      label: "Offset a sheet",
      run: () => {
        openFeatureDialog("surface-offset");
      },
    },
    {
      disabled: holeBase === undefined,
      group: "Workspace",
      id: "hole",
      keywords: "cut drill solid create",
      label: "Hole the last extrusion",
      run: handleHole,
    },
    {
      disabled: !hasExtrudeBase,
      group: "Workspace",
      id: "hole-spec",
      keywords:
        "hole counterbore countersink taper threaded tap drill iso positions spec create",
      label: "Cut a structured hole (counterbore, countersink, taper, thread)",
      run: () => {
        openFeatureDialog("hole");
      },
    },
    // The primitive verbs: one row per kind, never disabled — a
    // primitive consumes nothing, so the verb works on a blank bench.
    ...PRIMITIVE_KINDS.map((kind) => ({
      group: "Workspace",
      id: `primitive-${kind}`,
      keywords: PRIMITIVE_COMMAND_KEYWORDS[kind],
      label: primitiveFormTitle(kind),
      run: () => {
        openFeatureDialog(kind);
      },
    })),
    // The topology-cut verbs: disabled until the document computes a
    // body to cut (the picks address a computed solid's topology).
    ...TOPOLOGY_CUT_KINDS.map((kind) => ({
      disabled: featureProducedBodyCount === 0,
      group: "Workspace",
      id: kind,
      keywords: TOPOLOGY_CUT_COMMAND_KEYWORDS[kind],
      label: topologyCutFormTitle(kind),
      run: () => {
        openFeatureDialog(kind);
      },
    })),
    // The face-op verbs: disabled until the document computes a body to
    // operate on (the face pick addresses a computed solid's topology);
    // replaceFace also needs a datum plane to re-close the face onto.
    ...FACE_OP_KINDS.map((kind) => ({
      disabled:
        featureProducedBodyCount === 0 ||
        (kind === "replaceFace" && datumPlaneCount === 0),
      group: "Workspace",
      id: FACE_OP_COMMAND_IDS[kind],
      keywords: FACE_OP_COMMAND_KEYWORDS[kind],
      label: faceOpFormTitle(kind),
      run: () => {
        openFeatureDialog(kind);
      },
    })),
    {
      disabled: !canAuthorSketchFeatures,
      group: "Workspace",
      id: "sweep",
      keywords: "sweep pipe path spine solid create",
      label: "Sweep a profile along a path",
      run: () => {
        openFeatureDialog("sweep");
      },
    },
    {
      disabled: !canAuthorSketchFeatures,
      group: "Workspace",
      id: "loft",
      keywords: "loft sections morph solid create",
      label: "Loft ordered sections",
      run: () => {
        openFeatureDialog("loft");
      },
    },
    {
      disabled: !canAuthorSketchFeatures,
      group: "Workspace",
      id: "helix",
      keywords: "helix coil spring screw spiral curve create",
      label: "Sweep a profile along a helix",
      run: () => {
        openFeatureDialog("helix");
      },
    },
    {
      disabled: !canAuthorSketchFeatures,
      group: "Workspace",
      id: "draft",
      keywords: "draft taper extrude wall angle mold create",
      label: "Extrude with a draft taper",
      run: () => {
        openFeatureDialog("draft");
      },
    },
    {
      disabled: !(canAuthorSketchFeatures && hasExtrudeBase),
      group: "Workspace",
      id: "rib",
      keywords: "rib stiffener gusset union create",
      label: "Add a rib to the last extrusion",
      run: () => {
        openFeatureDialog("rib");
      },
    },
    {
      disabled: !hasExtrudeBase,
      group: "Workspace",
      id: "scale",
      keywords: "scale uniform factor transform create",
      label: "Scale the last extrusion",
      run: () => {
        openFeatureDialog("scale");
      },
    },
    {
      disabled: !hasExtrudeBase,
      group: "Workspace",
      id: "thicken",
      keywords: "thicken hollow shell wall offset create",
      label: "Hollow the last extrusion closed",
      run: () => {
        openFeatureDialog("thicken");
      },
    },
    {
      disabled: !(datumPlaneCount >= 1 && hasExtrudeBase),
      group: "Workspace",
      id: "split",
      keywords: "split cut plane half body create",
      label: "Split the last extrusion by a plane",
      run: () => {
        openFeatureDialog("split");
      },
    },
    {
      disabled: !hasExtrudeBase,
      group: "Workspace",
      id: "pattern",
      keywords: "pattern array repeat instances legs skip linear create",
      label: "Pattern the last extrusion",
      run: () => {
        openFeatureDialog("pattern");
      },
    },
    {
      disabled: !(canAuthorSketchFeatures && hasExtrudeBase),
      group: "Workspace",
      id: "pattern-path",
      keywords: "pattern path chain arc length stations tangent follow create",
      label: "Repeat the last extrusion along a path",
      run: () => {
        openFeatureDialog("patternPath");
      },
    },
    {
      disabled: !(datumPlaneCount >= 1 && hasExtrudeBase),
      group: "Workspace",
      id: "mirror",
      keywords: "mirror reflect datum plane symmetric merge copy create",
      label: "Mirror the last extrusion by a plane",
      run: () => {
        openFeatureDialog("mirror");
      },
    },
    {
      disabled: !hasExtrudeBase,
      group: "Workspace",
      id: "thread",
      keywords: "thread iso metric screw bolt tap helical create",
      label: "Thread the last extrusion",
      run: () => {
        openFeatureDialog("thread");
      },
    },
    {
      disabled: !hasFaceSelection,
      group: "Workspace",
      id: "sketch-on-face",
      keywords: "sketch on face datum plane anchor pad create",
      label: "Sketch on the selected face",
      run: sketchOnSelectedFace,
    },
    {
      disabled: !(featureProducedBodyCount >= 2),
      group: "Workspace",
      id: "boolean",
      keywords: "boolean union subtract intersect combine bodies cut join",
      label: "Combine bodies (boolean)",
      run: () => {
        openFeatureDialog("boolean");
      },
    },
    {
      disabled: !hasExtrudeBase,
      group: "Workspace",
      id: "move-body",
      keywords: "move translate rotate body position transform",
      label: "Move the last extrusion",
      run: () => {
        openFeatureDialog("moveBody");
      },
    },
    {
      disabled: duplicateBodyCount === 0,
      group: "Workspace",
      id: "duplicate",
      keywords:
        "duplicate copy transform translate rotate array repeat instances iterative create",
      label: "Duplicate & transform a body",
      run: () => {
        openFeatureDialog("duplicate");
      },
    },
    {
      group: "Workspace",
      id: "create-datum",
      keywords: "datum plane axis point coordinate system reference create",
      label: "Create datum geometry",
      run: () => {
        openFeatureDialog("datum");
      },
    },
    {
      group: "Workspace",
      id: "create-curve",
      keywords:
        "curve spline helix equation spine wire path interpolated control create",
      label: "Create a 3D curve",
      run: () => {
        openFeatureDialog("curve");
      },
    },
  );
  if (hasIo) {
    list.push(
      {
        disabled: applied === null,
        group: "File",
        id: "export",
        keywords: "stl 3mf glb save download",
        label: "Export model",
        run: () => {
          setExportDialogOpen(true);
        },
      },
      {
        group: "File",
        id: "import",
        keywords: "stl 3mf obj step brep iges dxf svg open upload",
        label: "Import model",
        run: () => {
          setImportDialogOpen(true);
        },
      },
    );
  }
  list.push(
    {
      disabled: applied === null,
      group: "File",
      id: "export-snapshot-png",
      keywords: "snapshot png image capture viewport screenshot export",
      label: "Export viewport snapshot (PNG)",
      run: () => {
        void exportSnapshotPng();
      },
    },
    {
      disabled: applied === null,
      group: "File",
      id: "export-turntable",
      keywords: "turntable series rotate frames png snapshot export",
      label: "Export turntable series (8 frames)",
      run: () => {
        const camera =
          userCamera ??
          (showingPreview
            ? previewCamera
            : (applied?.state.projection.camera ?? null));
        if (camera !== null) void exportTurntableSeries(camera);
      },
    },
    {
      disabled: applied === null,
      group: "File",
      id: "export-isometric",
      keywords: "isometric series front top right views png snapshot export",
      label: "Export isometric series (4 views)",
      run: () => {
        void exportIsometricSeries();
      },
    },
  );
  // The four agent chat commands (Phase 4.4): the toggle rides the
  // shared view state; the session-scoped three dispatch through the
  // live session the mounted chat panel reports.
  list.push(
    ...createAgentChatCommands({
      session: agentChatSession,
      view: agentChatView,
      onViewChange: setAgentChatView,
    }),
  );
  // The kernel switch verbs (the KernelSelector plug seam the module doc
  // names): one row per bootable kernel, each running the SAME onChange
  // the in-page selector runs — the host remounts onto the next kernel
  // (the boot law), so the row's whole job is naming the target honestly.
  // The active kernel's row sits disabled (the armed tool row's
  // precedent), and the rows are structurally absent when the host pins
  // the backend (the hasIo law above).
  if (onBackendChange !== undefined) {
    list.push(
      ...KERNEL_SELECTOR_OPTIONS.map((option) => ({
        disabled: backend === option.id,
        group: "Kernel",
        id: `kernel-${option.id}`,
        keywords: `kernel backend geometry engine switch ${option.id} ${option.label.toLowerCase()} ${option.description}`,
        label: `Switch kernel to ${option.label} (${option.description})`,
        run: () => {
          onBackendChange(option.id);
        },
      })),
    );
  }
  return list;
}
