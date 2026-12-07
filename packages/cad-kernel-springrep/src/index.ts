/**
 * Public entry of `@slopcad/cad-kernel-springrep`, the SpringRep
 * geometry-kernel adapter. It depends only on the kernel abstraction,
 * cad-core's dimensional values, and the committed wasm artifacts — never
 * on React or UI. No glue type crosses this surface: the runtime handle is
 * opaque, geometry travels exclusively as kernel-neutral solids and
 * measurements, and the wire vocabulary is the typed command layer's.
 */

export { SPRINGREP_KERNEL_ID } from "./springrep-backend";

export {
  buildBooleanChain,
  buildPlateWithHole,
  BOOLEAN_CHAIN,
  PLATE_WITH_HOLE,
} from "./springrep-fixtures";

export {
  SPRINGREP_KERNEL_CAPABILITIES,
  SPRINGREP_TESSELLATE_ANGULAR_RAD,
  SPRINGREP_TESSELLATE_LINEAR_MM,
  createSpringrepKernel,
  springrepKernelFromRuntime,
} from "./springrep-kernel";

export {
  SPRINGREP_STEP_PART_NAME,
  STEP_EXPORT_ERROR_CODES,
  STEP_EXPORT_SCHEMAS,
  STEP_EXPORT_UNITS,
  STEP_IMPORT_ERROR_CODES,
  classifyStepBytes,
  opensLikeStep,
  parseStepExportOptions,
  stepImportErrorFromWire,
} from "./springrep-step";

export {
  SPRINGREP_NAME_SCHEMA,
  SPRINGREP_TOPOLOGY_IDENTITY_SCHEMAS,
  springrepRankDuplicateNames,
  springrepSnapshot,
  springrepTopologyView,
} from "./springrep-topology";

export {
  createSpringrepNodeRuntime,
  springrepRuntimeFromWebUrl,
} from "./springrep-runtime";

export {
  SPRINGREP_WIRE_CODES,
  executeSpringrepCommand,
  runSpringrepCommand,
  springrepVersion,
} from "./springrep-commands";

export type {
  SpringrepKernel,
  SpringrepTopologySnapshotOptions,
} from "./springrep-kernel";

export type {
  ImportedStepModel,
  ImportedStepSolid,
  StepExportErrorCode,
  StepExportOptions,
  StepExportSchema,
  StepExportUnit,
  StepImportErrorCode,
  StepImportError,
} from "./springrep-step";

export type {
  BooleanChainFixture,
  PlateWithHoleFixture,
} from "./springrep-fixtures";

export type { SpringrepTopologyViewOptions } from "./springrep-topology";

export type { SpringrepRuntime } from "./springrep-runtime";

export type {
  SpringrepBounds,
  SpringrepChain,
  SpringrepCommand,
  SpringrepCommandMap,
  SpringrepFaceCount,
  SpringrepFeatureArgs,
  SpringrepHelixSpineArgs,
  SpringrepHiddenLines,
  SpringrepMassProperties,
  SpringrepOk,
  SpringrepOp,
  SpringrepPathSegmentArgs,
  SpringrepPlacementArgs,
  SpringrepProfileCarrierArgs,
  SpringrepResultOf,
  SpringrepResponse,
  SpringrepRotationArgs,
  SpringrepScalar,
  SpringrepSectionMeasure,
  SpringrepSectionProduced,
  SpringrepSegmentArgs,
  SpringrepSolidProduced,
  SpringrepStepRead,
  SpringrepStepReadSolid,
  SpringrepStepWritten,
  SpringrepTessellation,
  SpringrepTopology,
  SpringrepTopologyEdge,
  SpringrepTopologyFace,
  SpringrepTopologyVertex,
  SpringrepTranslationArgs,
  SpringrepUnitResult,
  SpringrepVec2,
  SpringrepVec3,
  SpringrepVersionReport,
  SpringrepWireCreated,
  SpringrepWireError,
  SpringrepWireCode,
} from "./springrep-commands";
