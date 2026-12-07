/**
 * The complete workbench's IO format tables (Carve Batch 6): the export
 * title the 3MF exporter stamps, the exportable formats, and the
 * importable formats — pure data, carved verbatim from the workbench page
 * so the IO assembly (`./hooks/use-complete-exports`) reads ONE table set
 * and the dialogs' format lists keep their single source of truth.
 */

import type {
  CadExportFormatOption,
  CadImportFormatOption,
} from "@slopcad/ui/components/cad/cad-io-dialog";

/** The export title the 3MF exporter stamps (round-trips the import). */
export const EXPORT_TITLE = "slopcad workbench model";

/** The exportable formats: what the settled workbench scene can produce. */
export const EXPORT_FORMATS: readonly CadExportFormatOption[] = [
  {
    id: "stl",
    label: "STL",
    description: "Binary triangle soup of the settled solid.",
    meta: "mesh / binary",
  },
  {
    id: "3mf",
    label: "3MF",
    description: "XML mesh package; import parses on the app server.",
    meta: "mesh / zip+xml",
  },
  {
    id: "glb",
    label: "GLB",
    description: "The render projection as a glTF scene, one node per body.",
    meta: "scene / binary",
  },
  {
    id: "tsx",
    label: "TSX",
    description:
      "The document as a @slopcad/cad-jsx model (parameters, sketches, feature DAG); generated in the browser.",
    meta: "model / source",
  },
];

/** The importable formats, with the honest channel each one uses. */
export const IMPORT_FORMATS: readonly CadImportFormatOption[] = [
  {
    id: "stl",
    label: "STL",
    description: "Mesh import fully in the browser.",
    extensions: [".stl"],
    meta: "mesh / browser",
  },
  {
    id: "3mf",
    label: "3MF",
    description: "Parsed by the app server (the importer is Node-targeted).",
    extensions: [".3mf"],
    meta: "mesh / server",
  },
  {
    id: "tsx",
    label: "TSX",
    description:
      "A @slopcad/cad-jsx model, compiled on the app server into the document.",
    extensions: [".tsx"],
    meta: "model / server",
  },
  {
    id: "obj",
    label: "OBJ",
    description: "Mesh import fully in the browser.",
    extensions: [".obj"],
    meta: "mesh / browser",
  },
  {
    id: "step",
    label: "STEP",
    description: "BREP solids through the OpenCascade worker (boots on use).",
    extensions: [".step", ".stp"],
    meta: "brep / worker",
  },
  {
    id: "brep",
    label: "BREP",
    description: "OCCT's native form through the same worker.",
    extensions: [".brep"],
    meta: "brep / worker",
  },
  {
    id: "iges",
    label: "IGES",
    description: "Mesh bodies on the main thread (fallback engine).",
    extensions: [".igs", ".iges"],
    meta: "mesh / main thread",
  },
];
