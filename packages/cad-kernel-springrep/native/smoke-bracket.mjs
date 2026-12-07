#!/usr/bin/env node
// The post-build smoke: the upstream SpringRep `examples/bracket.rs` sequence,
// walked through the REAL committed wasm (artifacts/node) over this wrapper's
// JSON protocol — extrude the 60×40×8 plate, extrude the Ø12 bore from below,
// boolean.difference, blend.fillet of the ("plate.end","bore.side") rim
// resolved through solid.topology names, then measure. The pinned numbers are
// upstream's own printed values (springrep 2.2.1, `cargo run --example
// bracket`):
//
//   volume  18276.001643 mm³
//   area    6452.128187 mm²
//
// Any mismatch exits non-zero. Run after ./build-wasm.sh:
//
//   node native/smoke-bracket.mjs
//
// (any working directory; the glue is resolved relative to this script).

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// The nodejs glue is CommonJS (the `{"type": "commonjs"}` marker inside
// artifacts/node keeps it loadable from this ESM module scope).
const require = createRequire(import.meta.url);
const kernel = require(
  path.join(here, "artifacts", "node", "springrep_wasm.js"),
);

/** Executes one JSON command, asserts `ok`, and returns the `result`. */
function run(op, args = {}) {
  const response = JSON.parse(kernel.execute(JSON.stringify({ op, args })));
  if (response.ok !== true) {
    fail(`${op} failed: ${JSON.stringify(response.error)}`);
  }
  return response.result;
}

function fail(message) {
  console.error(`smoke FAILED: ${message}`);
  process.exit(1);
}

const RELATIVE = 1e-6;
const failures = [];

/** Asserts `actual ≈ expected` within a relative tolerance. */
function expectClose(actual, expected, what) {
  if (!(Math.abs(actual - expected) <= RELATIVE * Math.abs(expected))) {
    failures.push(`${what}: expected ${expected}, got ${actual}`);
  }
}

function expect(condition, what) {
  if (!condition) {
    failures.push(what);
  }
}

// --- the upstream bracket ------------------------------------------------

// The plate: the 60×40 rectangle centred on the origin, extruded 8 up
// (`Profile::rect(Vec2::ZERO, 60, 40)` on the world frame).
const plate = run("sweep.extrude", {
  loop: [
    { kind: "line", start: [-30, -20], end: [30, -20] },
    { kind: "line", start: [30, -20], end: [30, 20] },
    { kind: "line", start: [30, 20], end: [-30, 20] },
    { kind: "line", start: [-30, 20], end: [-30, -20] },
  ],
  height: 8,
  direction: 1,
  featureId: "plate",
  placement: {
    rotation: { axis: [0, 0, 1], angle: 0 },
    translation: { x: 0, y: 0, z: 0 },
  },
}).solid;

// The bore: Ø12 (radius 6 — springrep's `Profile::circle` takes a diameter),
// on a frame one millimetre below the sketch plane, 10 long, so it pierces
// the plate with a millimetre of overhang each way.
const bore = run("sweep.extrude", {
  loop: [{ kind: "circle", center: [0, 0], radius: 6 }],
  height: 10,
  direction: 1,
  featureId: "bore",
  placement: {
    rotation: { axis: [0, 0, 1], angle: 0 },
    translation: { x: 0, y: 0, z: -1 },
  },
}).solid;

const part = run("boolean.difference", { target: plate, tools: [bore] }).solid;

// The upstream fillet addresses the rim by the name pair
// ("plate.end", "bore.side"); the wrapper's blend takes snapshot ordinals,
// so resolve the pair through the topology walk. One naming difference: the
// upstream profile names the circle's edge `side` (bore.side), while the
// contract carries no profile names and this wrapper names segments
// `seg<i>` — so the bore's wall is `bore.seg0` here. The rim is the edge
// whose two DISTINCT faces are the plate.end cap and the bore wall.
const topology = run("solid.topology", { solid: part });
const faceHas = (ordinal, name) => topology.faces[ordinal].names.includes(name);
const rim = topology.edges.find(
  (edge) =>
    edge.faces.length === 2 &&
    edge.faces[0] !== edge.faces[1] &&
    edge.faces.some((f) => faceHas(f, "plate.end")) &&
    edge.faces.some((f) =>
      topology.faces[f].names.some((n) => n.startsWith("bore.")),
    ),
);
if (rim === undefined) {
  fail("no (plate.end, bore wall) rim edge in the topology snapshot");
}

const rounded = run("blend.fillet", {
  solid: part,
  edges: [rim.ordinal],
  radius: 1.5,
  featureId: "round",
}).solid;

const volume = run("measure.volume", { solid: rounded }).value;
const area = run("measure.area", { solid: rounded }).value;
const faces = run("solid.faceCount", { solid: rounded }).faces;

console.log(`volume  ${volume.toFixed(6)} mm³`);
console.log(`area    ${area.toFixed(6)} mm²`);
console.log(`faces   ${faces}`);
expectClose(volume, 18276.001643, "volume");
expectClose(area, 6452.128187, "area");
expect(faces === 8, `faces: expected 8, got ${faces}`);

// --- the round trip through step.write / step.read -----------------------

const before = run("solid.topology", { solid: rounded });
const namesOf = (snapshot) =>
  snapshot.faces.flatMap((face) => face.names).sort();
const names = namesOf(before);
expect(names.includes("plate.end"), 'the name "plate.end" is on the body');
expect(names.includes("bore.seg0"), 'the bore wall "bore.seg0" is on the body');
expect(
  names.includes("round.round_0"),
  'the name "round.round_0" is on the body',
);

const text = run("step.write", { solids: [rounded], name: "bracket" }).text;
expect(text.startsWith("ISO-10303-21;"), "step.write answers a STEP file");
const imported = run("step.read", { text, featureId: "reimported" });
expect(
  Array.isArray(imported.rejected) && imported.rejected.length === 0,
  `the round trip rejects nothing: ${JSON.stringify(imported.rejected)}`,
);
expect(imported.solids.length === 1, "the round trip imports one solid");
expect(
  imported.solids[0].healed === false,
  "a file this kernel wrote needs no healing",
);
expect(
  imported.unioned === imported.solids[0].solid,
  "the union of the single piece is that piece's own handle",
);
const reimported = imported.solids[0].solid;
expectClose(
  run("measure.volume", { solid: reimported }).value,
  volume,
  "round-trip volume",
);
expectClose(
  run("measure.area", { solid: reimported }).value,
  area,
  "round-trip area",
);
const namesAfter = namesOf(run("solid.topology", { solid: reimported }));
expect(
  JSON.stringify(namesAfter) === JSON.stringify(names),
  "the round-tripped body wears the same face names",
);

// --- the verdict ----------------------------------------------------------

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`smoke FAILED: ${failure}`);
  }
  process.exit(1);
}
console.log("smoke passed: bracket matches upstream, round trip exact");
