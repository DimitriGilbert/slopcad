/**
 * The complete workbench composition's public types and its viewport class:
 * the import preview record, the host-wired IO surface, the slot contract,
 * the slots map, and the composition's props — the pure leaves
 * `complete-workbench.tsx` re-exports.
 */

import type { ReactNode } from "react";
import type { RenderProjection } from "@slopcad/cad-core";
import type {
  CadExportEntry,
  CadExportFormatOption,
  CadImportFormatOption,
  CadImportHeldEntry,
  CadImportOutcome,
} from "@slopcad/ui/components/cad/cad-io-dialog";
import type { FixtureSessionBackendId } from "../render-fixture/session-backend";
import type { WorkbenchEngine } from "./workbench-engine";

/** The viewport fills its workspace region at every width (the camera
 * rig re-applies the spec's aspect on resize; the scene stays dpr 1). */
export const VIEWPORT_CLASS = "h-full w-full";

/** The imported-mesh preview the composition renders in the viewport. */
export interface CadImportPreview {
  /** The format the mesh arrived through — the honest provenance. */
  readonly source: string;
  /** Provenance detail as stable JSON (flavor, unit, solids). */
  readonly detailJson: string;
  /** The validated, renderable imported projection. */
  readonly projection: RenderProjection;
  /** The imported soup's 3dp volume text (the settle stamp value). */
  readonly volumeText: string;
  /** The imported soup's triangle count. */
  readonly triangles: number;
}

/** The IO surface the host wires: formats, held bytes, and outcomes. */
export interface CadWorkbenchIo {
  /** The exportable formats (display order). */
  readonly exportFormats: readonly CadExportFormatOption[];
  /** The held exports (byte counts, details, download affordances). */
  readonly exportEntries: readonly CadExportEntry[];
  /** The format currently exporting, or `null`. */
  readonly exportPendingFormatId: string | null;
  /** The export error text ("" when none). */
  readonly exportError: string;
  /** Runs one export. */
  readonly onExport: (formatId: string) => void;
  /** The importable formats (display order). */
  readonly importFormats: readonly CadImportFormatOption[];
  /** Hands selected files to the host's import adapters. */
  readonly onImportFiles: (files: readonly File[]) => void;
  /** The held exports offered for a round-trip import. */
  readonly importHeld: readonly CadImportHeldEntry[];
  /** Whether an import is running. */
  readonly importPending: boolean;
  /** The import error text ("" when none). */
  readonly importError: string;
  /** The latest import's structured outcome, or `null`. */
  readonly importOutcome: CadImportOutcome | null;
  /** The active imported-mesh preview, or `null`. */
  readonly preview: CadImportPreview | null;
  /** Clears the preview (the viewport returns to the document). */
  readonly onClearPreview: () => void;
}

/** What every slot replacement receives: the public state, nothing else. */
export interface CadWorkbenchSlotContext {
  /** The shared workbench engine (public hooks, loop, actions, readouts). */
  readonly engine: WorkbenchEngine;
  /** The host-wired IO surface. */
  readonly io: CadWorkbenchIo;
}

/** A slot: returning a node replaces that surface's default piece. */
export type CadWorkbenchSlot = (context: CadWorkbenchSlotContext) => ReactNode;

/** The replaceable surfaces of the complete workbench. */
export interface CadWorkbenchSlots {
  /**
   * The host's one page-level row ABOVE the command row — the project
   * persistence bar of the document route (the WorkbenchLayout `bar`
   * slot's contract, carried over): one honest row of document-level
   * chrome, wrapped by the composition in the same hairline band the
   * old layout used. Absent on the bare route, whose DOM stays
   * unchanged.
   */
  readonly bar?: CadWorkbenchSlot;
  /** The TOP zone's tool cluster (the strip's first group). */
  readonly toolbar?: CadWorkbenchSlot;
  /** The feature band's history timeline (full width, below the workspace). */
  readonly historyTimeline?: CadWorkbenchSlot;
  /** The command menu (trigger + palette; the palette is portal-mounted). */
  readonly commandMenu?: CadWorkbenchSlot;
  /** The workspace's dominant viewport (fixed 800x520 box). */
  readonly viewport?: CadWorkbenchSlot;
  /** The left dock's model tree. */
  readonly modelTree?: CadWorkbenchSlot;
  /** The right dock's property panel. */
  readonly propertyPanel?: CadWorkbenchSlot;
  /** The right dock's parameter panel. */
  readonly parameterPanel?: CadWorkbenchSlot;
  /** The Phase 57 configuration surface (switcher, table, create, CSV). */
  readonly configurationPanel?: CadWorkbenchSlot;
  /**
   * The status band's content. The BAND (`WorkbenchStatusBand`) owns the
   * zone's top rule, surface and the settle lamp, so a node supplied here
   * renders transparent and borderless inside it — a slot that draws its
   * own band chrome doubles the frame's bottom rule.
   */
  readonly statusBar?: CadWorkbenchSlot;
  /** The import/export dialogs (portal-mounted). */
  readonly ioDialogs?: CadWorkbenchSlot;
}

/** Props of {@link CompleteCadWorkbench}. */
export interface CompleteCadWorkbenchProps {
  /**
   * The worker backend the engine's session boots. The default
   * `"springrep"` is the workbench backend — the exact B-rep kernel
   * executing the sweep/loft/blend/edit families with persistent
   * construction names; `"occt"` serves the compositions that need the
   * surface-op family or BREP/IGES exchange SpringRep declines; a
   * baseline needing Manifold byte-determinism must pin `"manifold"`
   * explicitly — none currently do. Boot-time configuration: remount to
   * change it.
   */
  readonly backend?: FixtureSessionBackendId;
  /**
   * The kernel-switch writer: receives the next backend id and remounts
   * the engine host onto it (the boot law above). When `undefined` — a
   * host that pins `backend` — the Kernel command rows are structurally
   * absent from the palette (the `hasIo` honesty law: never a verb that
   * cannot run).
   */
  readonly onBackendChange?:
    ((next: FixtureSessionBackendId) => void) | undefined;
  /** Surface replacements, per named slot (see the composition contract). */
  readonly slots?: CadWorkbenchSlots;
  /**
   * The host-wired IO surface — either the object itself or a builder
   * receiving the engine (the export path reads the SETTLED scene through
   * that public surface). WITHOUT it the File commands and the dialogs
   * are structurally absent — the workbench never pretends to exchange
   * files it has no adapters for.
   */
  readonly io?: CadWorkbenchIo | ((engine: WorkbenchEngine) => CadWorkbenchIo);
  /** The root element id (the machine surface's anchor). */
  readonly rootId?: string;
}
