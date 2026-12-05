/**
 * The 2-stroke single-cylinder engine model: a fully parametric small
 * engine (50 cc class) authored as a cad-jsx element tree — SEVEN
 * solids, one per independently-modifiable part, meeting only through
 * the document's occurrence and joint records (the slider-crank
 * precedent beside it):
 *
 * - the CRANKCASE — the grounded frame: a shell enclosing the crank
 *   webs, main-bearing bosses and bores on both z walls, the cylinder
 *   spigot opening on top, and the intake neck on the -x face;
 * - the CYLINDER — the finned liner (ONE revolve of a stepped meridian:
 *   bore wall, deck, and the cooling-fin teeth in a single profile)
 *   plus the exhaust stub and flange, with the port cut through both;
 * - the HEAD — a revolved dome with the combustion bowl and the spark
 *   plug bore subtracted, the plug boss unioned;
 * - the SPARK PLUG — a grounded two-stage cylinder;
 * - the CRANKSHAFT — webs, crank pin, main journals, nose, and the
 *   flywheel unioned into one rotating solid;
 * - the CONNECTING ROD — big end, beam, small end unioned, both pin
 *   bores subtracted, authored PIN-LOCAL: the crank pin is the body's
 *   local origin (the big end centred on it) and the small end sits
 *   at local y = +`rodLengthMm`, so the occurrence placement carries
 *   the pin's TDC height;
 * - the PISTON — a revolved body with two ring grooves and the wrist
 *   pin bore, authored PIN-LOCAL: the wrist pin is the body's local
 *   origin (the slider demo's joint-anchor convention — every moving
 *   part's local origin sits at its joint anchor), so the occurrence
 *   placement carries the TDC height and a joint-driven placement puts
 *   the pin exactly on the wrist axis.
 *
 * The mechanism shares the slider demo's convention: the XY plane is
 * the mechanism plane, the crank axis is +z (the scene's camera is
 * y-up, so the cylinder reads vertical), and at theta = 0 the crank pin
 * points +y — top dead center, piston at its uppermost position.
 *
 * Parametric discipline: every design dimension authors a `<Parameter>`
 * record, and every feature prop the vocabulary allows references its
 * parameter (`height="param_…"`, `radius="param_…"`, translate offsets)
 * — the sketch-internal coordinates restate the same literals (entity
 * props are plain numbers by contract, the authored-record-beside-
 * geometry stance the slider demo documents). `twoStrokeLayout`
 * derives every placement from {@link TWO_STROKE} so the model tree
 * and the sim-workbench fixture's joint frames/mass twin compute from
 * the ONE constants record.
 *
 * The default export is what the package's `compile` CLI renders:
 * `pnpm --filter @slopcad/cad-jsx compile ../docs-examples/src/cadjsx/two-stroke-engine.tsx`.
 */

import {
  Body,
  Circle,
  Cylinder,
  Box,
  Extrude,
  Line,
  Parameter,
  Rectangle,
  Revolve,
  Sketch,
  Subtract,
  Translate,
  Union,
} from "@slopcad/cad-jsx";

/** The document id the example's native emission carries. */
export const TWO_STROKE_DOCUMENT_ID = "doc_two-stroke-engine";

/**
 * The engine's authored dimensions, millimetres — the joint records,
 * the mass twin, the combustion stance, and the demo scenario all
 * restate these (the SLIDER_CRANK precedent: the honest demo scale
 * stated once per layer).
 */
export const TWO_STROKE = {
  /** The bore (piston and cylinder diameter), mm. */
  boreMm: 40,
  /** The stroke — twice the crank radius, mm. */
  strokeMm: 40,
  /** The connecting rod's length, pin center to pin center, mm. */
  rodLengthMm: 85,
  /** The geometric compression ratio (the combustion stance restates it). */
  compressionRatio: 8,
  /** The wrist pin radius, mm. */
  wristPinRadiusMm: 5,
  /** The crank pin radius, mm. */
  crankPinRadiusMm: 7,
  /** The main journal radius, mm. */
  mainJournalRadiusMm: 7.5,
  /** The crank web (counterweight) radius, mm. */
  webRadiusMm: 34,
  /** The axial gap between the webs' inner faces, mm. */
  webGapMm: 18,
  /** Each web's thickness along z, mm. */
  webThicknessMm: 10,
  /** The piston's length, mm. */
  pistonLengthMm: 40,
  /** Crown top to wrist-pin center (the compression height), mm. */
  pistonPinToCrownMm: 18,
  /** The radial running clearance piston-to-bore, mm. */
  pistonClearanceMm: 0.5,
  /** The cylinder liner's wall thickness, mm. */
  linerWallMm: 5,
  /** The cooling fins' tip radius, mm. */
  finRadiusMm: 37,
  /** Each fin's thickness, mm. */
  finThickMm: 2,
  /** The fin pitch (center to center), mm. */
  finPitchMm: 7,
  /** The lowest fin's lower edge height, mm. */
  finBaseYMm: 54,
  /** The fin count (stacked over the barrel). */
  finCount: 9,
  /** The liner's lower edge (the spigot bottom inside the case), mm. */
  linerBaseYMm: 34,
  /** The deck (head mating face) height, mm. */
  deckYMm: 125,
  /** The exhaust port's center height, mm. */
  portYMm: 93,
  /** The exhaust port's diameter, mm. */
  portMm: 14,
  /** The exhaust stub pipe's outer radius, mm. */
  stubRadiusMm: 11,
  /** The exhaust stub's flange outer radius, mm. */
  flangeRadiusMm: 15,
  /** The crankcase box's half width along x, mm. */
  caseHalfXMm: 45,
  /** The crankcase box's lower extent along y, mm. */
  caseBottomYMm: -45,
  /** The crankcase box's upper extent along y, mm. */
  caseTopYMm: 50,
  /** The crankcase box's half depth along z, mm. */
  caseHalfZMm: 25,
  /** The crank cavity's radius (webs + clearance), mm. */
  cavityRadiusMm: 37,
  /** The crank cavity's half depth along z, mm. */
  cavityHalfZMm: 20,
  /** The intake neck's outer radius, mm. */
  intakeNeckMm: 11,
  /** The intake bore's radius, mm. */
  intakeBoreMm: 6,
  /** The intake neck's center height, mm. */
  intakeYMm: -10,
  /** The flywheel radius, mm. */
  flywheelRadiusMm: 45,
  /** The flywheel's width along z, mm. */
  flywheelWidthMm: 14,
  /** The crank nose's radius (flywheel mount), mm. */
  noseMm: 6,
  /** The rod's thickness along z, mm. */
  rodThicknessMm: 10,
  /** The rod big-end boss radius, mm. */
  rodBigEndMm: 16,
  /** The rod small-end boss radius, mm. */
  rodSmallEndMm: 7.5,
  /** The rod beam's half width along x, mm. */
  rodBeamHalfXMm: 4.5,
  /** The spark plug's outer radius, mm. */
  plugMm: 5.5,
  /** The head dome's base radius, mm. */
  headRadiusMm: 30,
  /** The combustion bowl's radius, mm. */
  bowlRadiusMm: 19,
} as const;

export type TwoStrokeDims = typeof TWO_STROKE;

/**
 * The derived layout — every world-space placement computed from the
 * authored dimensions so the model tree and the fixture's joint frames
 * stay on one arithmetic. World convention: crank axis +z through the
 * origin, piston sliding +y, theta = 0 at TDC.
 */
export function twoStrokeLayout(d: TwoStrokeDims = TWO_STROKE) {
  const crankRadiusMm = d.strokeMm / 2;
  const boreRadiusMm = d.boreMm / 2;
  /** The wrist-pin center at TDC, mm along +y. */
  const wristYMm = crankRadiusMm + d.rodLengthMm;
  /** The piston crown top at TDC, mm. */
  const crownYMm = wristYMm + d.pistonPinToCrownMm;
  const pistonRadiusMm = boreRadiusMm - d.pistonClearanceMm;
  const webOuterZMm = d.webGapMm / 2 + d.webThicknessMm;
  const journalTipZMm = webOuterZMm + 17;
  return {
    crankRadiusMm,
    boreRadiusMm,
    wristYMm,
    crownYMm,
    pistonRadiusMm,
    webOuterZMm,
    journalTipZMm,
    /** The piston skirt's lower edge at TDC, mm. */
    skirtYMm: crownYMm - d.pistonLengthMm,
    /** The rod's half thickness along z (its extrusion centers z = 0). */
    rodHalfZMm: d.rodThicknessMm / 2,
  };
}

/**
 * The cylinder meridian's polyline (`[x, y]` workplane pairs, x the
 * radial offset): the bore wall up to the deck, then the stepped outer
 * edge — each fin a `finThickMm`-tall tab out to `finRadiusMm`,
 * `finPitchMm` apart — down to the spigot bottom, closing back to the
 * bore wall. ONE loop, ONE revolve: the liner and every fin are the
 * same feature.
 */
function linerProfilePoints(
  d: TwoStrokeDims,
): readonly (readonly [number, number])[] {
  const boreR = d.boreMm / 2;
  const outer = boreR + d.linerWallMm;
  const points: (readonly [number, number])[] = [
    [boreR, d.linerBaseYMm],
    [boreR, d.deckYMm],
    [outer, d.deckYMm],
  ];
  for (let i = d.finCount - 1; i >= 0; i -= 1) {
    const root = d.finBaseYMm + i * d.finPitchMm;
    points.push(
      [outer, root + d.finThickMm],
      [d.finRadiusMm, root + d.finThickMm],
      [d.finRadiusMm, root],
      [outer, root],
    );
  }
  points.push([outer, d.linerBaseYMm], [boreR, d.linerBaseYMm]);
  return points;
}

/**
 * The engine model: `dims` drives every number; the authored
 * `<Parameter>` records carry the same values into the document so a
 * `parameter.set` re-drives every feature prop that references them.
 */
export function TwoStrokeEngine(props: {
  readonly dims?: TwoStrokeDims;
}): React.JSX.Element {
  const d = props.dims ?? TWO_STROKE;
  const L = twoStrokeLayout(d);
  const linerOuter = d.boreMm / 2 + d.linerWallMm;
  const profile = linerProfilePoints(d);
  const grooveY1 = d.pistonPinToCrownMm - 8;
  const grooveY2 = d.pistonPinToCrownMm - 4.5;
  const pistonSkirtY = d.pistonPinToCrownMm - d.pistonLengthMm;
  const spigotOpenYMm = L.crankRadiusMm + 16;
  return (
    <>
      <Parameter id="param_bore" name="bore" value={d.boreMm} />
      <Parameter id="param_stroke" name="stroke" value={d.strokeMm} />
      <Parameter
        id="param_crankRadius"
        name="crankRadius"
        value={L.crankRadiusMm}
      />
      <Parameter id="param_rodLength" name="rodLength" value={d.rodLengthMm} />
      <Parameter
        id="param_compressionRatio"
        name="compressionRatio"
        value={d.compressionRatio}
      />
      <Parameter
        id="param_wristPinRadius"
        name="wristPinRadius"
        value={d.wristPinRadiusMm}
      />
      <Parameter
        id="param_crankPinRadius"
        name="crankPinRadius"
        value={d.crankPinRadiusMm}
      />
      <Parameter
        id="param_mainJournalRadius"
        name="mainJournalRadius"
        value={d.mainJournalRadiusMm}
      />
      <Parameter id="param_webRadius" name="webRadius" value={d.webRadiusMm} />
      <Parameter
        id="param_cavityRadius"
        name="cavityRadius"
        value={d.cavityRadiusMm}
      />
      <Parameter id="param_linerWall" name="linerWall" value={d.linerWallMm} />
      <Parameter id="param_port" name="exhaustPort" value={d.portMm} />
      <Parameter
        id="param_flywheelRadius"
        name="flywheelRadius"
        value={d.flywheelRadiusMm}
      />
      {/* -- sketches ------------------------------------------------- */}
      {/* The crankcase top opening: the liner spigot's pass-through. */}
      <Sketch
        id="skd_case-top"
        name="cylinder spigot opening"
        origin={{ x: 0, y: spigotOpenYMm, z: 0 }}
        normal={{ x: 0, y: 1, z: 0 }}
        xAxis={{ x: 1, y: 0, z: 0 }}
      >
        <Circle cx={0} cy={0} radius={linerOuter + 1} />
      </Sketch>
      {/* The intake neck's pad and its bore (on the -x case wall). */}
      <Sketch
        id="skd_intake"
        name="intake neck pad"
        origin={{ x: -d.caseHalfXMm - 22, y: d.intakeYMm, z: 0 }}
        normal={{ x: 1, y: 0, z: 0 }}
        xAxis={{ x: 0, y: 0, z: 1 }}
      >
        <Circle cx={0} cy={0} radius={d.intakeNeckMm} />
      </Sketch>
      <Sketch
        id="skd_intake-bore"
        name="intake bore"
        origin={{ x: -d.caseHalfXMm - 24, y: d.intakeYMm, z: 0 }}
        normal={{ x: 1, y: 0, z: 0 }}
        xAxis={{ x: 0, y: 0, z: 1 }}
      >
        <Circle cx={0} cy={0} radius={d.intakeBoreMm} />
      </Sketch>
      {/* The cylinder's stepped meridian: bore wall, deck, fin teeth. */}
      <Sketch id="skd_liner" name="cylinder meridian">
        {profile.slice(1).map((point, index) => {
          const previous = profile[index];
          if (previous === undefined) return null;
          return (
            <Line
              key={index}
              x1={previous[0]}
              y1={previous[1]}
              x2={point[0]}
              y2={point[1]}
            />
          );
        })}
      </Sketch>
      {/* The exhaust port cut: through the liner wall and the stub bore. */}
      <Sketch
        id="skd_port"
        name="exhaust port"
        origin={{ x: d.boreMm / 2 - 5, y: d.portYMm, z: 0 }}
        normal={{ x: 1, y: 0, z: 0 }}
        xAxis={{ x: 0, y: 0, z: 1 }}
      >
        <Circle cx={0} cy={0} radius={d.portMm / 2} />
      </Sketch>
      {/* The exhaust stub pipe and its flange (on +x). */}
      <Sketch
        id="skd_stub"
        name="exhaust stub"
        origin={{ x: d.boreMm / 2 - 2, y: d.portYMm, z: 0 }}
        normal={{ x: 1, y: 0, z: 0 }}
        xAxis={{ x: 0, y: 0, z: 1 }}
      >
        <Circle cx={0} cy={0} radius={d.stubRadiusMm} />
      </Sketch>
      <Sketch
        id="skd_flange"
        name="exhaust flange"
        origin={{ x: d.boreMm / 2 + 25, y: d.portYMm, z: 0 }}
        normal={{ x: 1, y: 0, z: 0 }}
        xAxis={{ x: 0, y: 0, z: 1 }}
      >
        <Circle cx={0} cy={0} radius={d.flangeRadiusMm} />
      </Sketch>
      {/* The head dome's outer meridian and the combustion bowl tool. */}
      <Sketch id="skd_head" name="head dome meridian">
        <Line x1={0} y1={d.deckYMm} x2={d.headRadiusMm} y2={d.deckYMm} />
        <Line
          x1={d.headRadiusMm}
          y1={d.deckYMm}
          x2={d.headRadiusMm}
          y2={d.deckYMm + 7}
        />
        <Line
          x1={d.headRadiusMm}
          y1={d.deckYMm + 7}
          x2={26}
          y2={d.deckYMm + 15}
        />
        <Line x1={26} y1={d.deckYMm + 15} x2={20} y2={d.deckYMm + 22} />
        <Line x1={20} y1={d.deckYMm + 22} x2={13} y2={d.deckYMm + 26} />
        <Line x1={13} y1={d.deckYMm + 26} x2={0} y2={d.deckYMm + 26} />
        <Line x1={0} y1={d.deckYMm + 26} x2={0} y2={d.deckYMm} />
      </Sketch>
      <Sketch id="skd_bowl" name="combustion bowl">
        <Line
          x1={0}
          y1={d.deckYMm - 0.5}
          x2={d.bowlRadiusMm}
          y2={d.deckYMm - 0.5}
        />
        <Line
          x1={d.bowlRadiusMm}
          y1={d.deckYMm - 0.5}
          x2={d.bowlRadiusMm}
          y2={d.deckYMm + 4}
        />
        <Line
          x1={d.bowlRadiusMm}
          y1={d.deckYMm + 4}
          x2={12}
          y2={d.deckYMm + 7}
        />
        <Line x1={12} y1={d.deckYMm + 7} x2={0} y2={d.deckYMm + 7.5} />
        <Line x1={0} y1={d.deckYMm + 7.5} x2={0} y2={d.deckYMm - 0.5} />
      </Sketch>
      {/* The spark plug's bore and boss through the dome (along y). */}
      <Sketch
        id="skd_plug-bore"
        name="spark plug bore"
        origin={{ x: 0, y: d.deckYMm + 5, z: 0 }}
        normal={{ x: 0, y: 1, z: 0 }}
        xAxis={{ x: 1, y: 0, z: 0 }}
      >
        <Circle cx={0} cy={0} radius={d.plugMm + 0.5} />
      </Sketch>
      <Sketch
        id="skd_plug-boss"
        name="spark plug boss"
        origin={{ x: 0, y: d.deckYMm + 20, z: 0 }}
        normal={{ x: 0, y: 1, z: 0 }}
        xAxis={{ x: 1, y: 0, z: 0 }}
      >
        <Circle cx={0} cy={0} radius={9} />
      </Sketch>
      {/* The spark plug itself: body and terminal. */}
      <Sketch
        id="skd_plug"
        name="spark plug body"
        origin={{ x: 0, y: d.deckYMm + 11, z: 0 }}
        normal={{ x: 0, y: 1, z: 0 }}
        xAxis={{ x: 1, y: 0, z: 0 }}
      >
        <Circle cx={0} cy={0} radius={d.plugMm} />
      </Sketch>
      <Sketch
        id="skd_plug-top"
        name="spark plug terminal"
        origin={{ x: 0, y: d.deckYMm + 36, z: 0 }}
        normal={{ x: 0, y: 1, z: 0 }}
        xAxis={{ x: 1, y: 0, z: 0 }}
      >
        <Circle cx={0} cy={0} radius={3} />
      </Sketch>
      {/* The rod's three profiles, authored PIN-LOCAL on the piston's
          convention (the joint-anchor stance the header states): the
          crank pin is the body's local origin — the big end centred on
          it, the beam and the small end reaching local y = +rodLength —
          with only the z half-thickness shifting the workplane so the
          extrusions centre on z = 0. The occurrence placement carries
          the pin's TDC height the world-authored version baked in. */}
      <Sketch
        id="skd_rod-beam"
        name="rod beam"
        origin={{ x: 0, y: 0, z: -L.rodHalfZMm }}
      >
        <Rectangle
          x1={-d.rodBeamHalfXMm}
          y1={-d.rodBigEndMm * 0.6}
          x2={d.rodBeamHalfXMm}
          y2={d.rodLengthMm + d.rodSmallEndMm * 0.6}
        />
      </Sketch>
      <Sketch
        id="skd_rod-big"
        name="rod big end"
        origin={{ x: 0, y: 0, z: -L.rodHalfZMm }}
      >
        <Circle cx={0} cy={0} radius={d.rodBigEndMm} />
      </Sketch>
      <Sketch
        id="skd_rod-small"
        name="rod small end"
        origin={{ x: 0, y: 0, z: -L.rodHalfZMm }}
      >
        <Circle cx={0} cy={d.rodLengthMm} radius={d.rodSmallEndMm} />
      </Sketch>
      {/* The piston body meridian (axis-touching: a solid revolve),
          authored PIN-LOCAL on the default workplane: the wrist pin is
          local y = 0, the crown tops out at `pistonPinToCrownMm`, the
          skirt bottoms at `pistonPinToCrownMm − pistonLengthMm`. The
          revolve axis (the workplane y line) is the SAME line the
          pin-local profile needs — the occurrence placement carries
          the TDC height the world-authored version baked in. */}
      <Sketch id="skd_piston" name="piston meridian">
        <Line
          x1={0}
          y1={pistonSkirtY}
          x2={L.pistonRadiusMm}
          y2={pistonSkirtY}
        />
        <Line
          x1={L.pistonRadiusMm}
          y1={pistonSkirtY}
          x2={L.pistonRadiusMm}
          y2={d.pistonPinToCrownMm}
        />
        <Line
          x1={L.pistonRadiusMm}
          y1={d.pistonPinToCrownMm}
          x2={0}
          y2={d.pistonPinToCrownMm}
        />
        <Line x1={0} y1={d.pistonPinToCrownMm} x2={0} y2={pistonSkirtY} />
      </Sketch>
      {/* The two ring-groove ring tools (same pin-local workplane as
          the piston meridian). */}
      <Sketch id="skd_groove1" name="ring groove one">
        <Line
          x1={L.pistonRadiusMm - 2}
          y1={grooveY1}
          x2={L.pistonRadiusMm + 0.5}
          y2={grooveY1}
        />
        <Line
          x1={L.pistonRadiusMm + 0.5}
          y1={grooveY1}
          x2={L.pistonRadiusMm + 0.5}
          y2={grooveY1 + 2}
        />
        <Line
          x1={L.pistonRadiusMm + 0.5}
          y1={grooveY1 + 2}
          x2={L.pistonRadiusMm - 2}
          y2={grooveY1 + 2}
        />
        <Line
          x1={L.pistonRadiusMm - 2}
          y1={grooveY1 + 2}
          x2={L.pistonRadiusMm - 2}
          y2={grooveY1}
        />
      </Sketch>
      <Sketch id="skd_groove2" name="ring groove two">
        <Line
          x1={L.pistonRadiusMm - 2}
          y1={grooveY2}
          x2={L.pistonRadiusMm + 0.5}
          y2={grooveY2}
        />
        <Line
          x1={L.pistonRadiusMm + 0.5}
          y1={grooveY2}
          x2={L.pistonRadiusMm + 0.5}
          y2={grooveY2 + 2}
        />
        <Line
          x1={L.pistonRadiusMm + 0.5}
          y1={grooveY2 + 2}
          x2={L.pistonRadiusMm - 2}
          y2={grooveY2 + 2}
        />
        <Line
          x1={L.pistonRadiusMm - 2}
          y1={grooveY2 + 2}
          x2={L.pistonRadiusMm - 2}
          y2={grooveY2}
        />
      </Sketch>
      {/* -- the grounded parts ----------------------------------------- */}
      <Body id="body_crankcase" name="crankcase">
        <Subtract id="feat_case">
          <Union id="feat_case-raw">
            <Translate
              x={-d.caseHalfXMm}
              y={d.caseBottomYMm}
              z={-d.caseHalfZMm}
            >
              <Box
                id="feat_case-shell"
                width={d.caseHalfXMm * 2}
                depth={d.caseTopYMm - d.caseBottomYMm}
                height={d.caseHalfZMm * 2}
              />
            </Translate>
            <Translate z={d.cavityHalfZMm - 1}>
              <Cylinder
                id="feat_boss-front"
                radius={14}
                height={d.caseHalfZMm - d.cavityHalfZMm + 4}
              />
            </Translate>
            <Translate z={-d.caseHalfZMm - 4}>
              <Cylinder
                id="feat_boss-rear"
                radius={14}
                height={d.caseHalfZMm - d.cavityHalfZMm + 4}
              />
            </Translate>
            <Extrude id="feat_intake-neck" sketch="skd_intake" height={24} />
          </Union>
          <Translate z={-d.cavityHalfZMm}>
            <Cylinder
              id="feat_cavity"
              radius="param_cavityRadius"
              height={d.cavityHalfZMm * 2}
            />
          </Translate>
          <Translate z={d.cavityHalfZMm}>
            <Cylinder
              id="feat_bore-front"
              radius={d.mainJournalRadiusMm + 1}
              height={d.caseHalfZMm - d.cavityHalfZMm + 5}
            />
          </Translate>
          <Translate z={-d.caseHalfZMm - 5}>
            <Cylinder
              id="feat_bore-rear"
              radius={d.mainJournalRadiusMm + 1}
              height={d.caseHalfZMm - d.cavityHalfZMm + 5}
            />
          </Translate>
          <Extrude
            id="feat_case-top-open"
            sketch="skd_case-top"
            height={d.caseTopYMm - spigotOpenYMm + 2}
          />
          <Extrude id="feat_intake-bore" sketch="skd_intake-bore" height={38} />
        </Subtract>
      </Body>
      <Body id="body_cylinder" name="cylinder">
        <Subtract id="feat_cylinder">
          <Union id="feat_cylinder-raw">
            <Revolve
              id="feat_liner"
              sketch="skd_liner"
              angle={Math.PI * 2}
              axis={Math.PI / 2}
            />
            <Extrude id="feat_stub" sketch="skd_stub" height={28} />
            <Extrude id="feat_flange" sketch="skd_flange" height={4} />
          </Union>
          <Extrude
            id="feat_port"
            sketch="skd_port"
            height={d.boreMm / 2 + 32}
          />
        </Subtract>
      </Body>
      <Body id="body_head" name="cylinder head">
        <Subtract id="feat_head">
          <Subtract id="feat_head-bowled">
            <Union id="feat_head-raw">
              <Revolve
                id="feat_dome"
                sketch="skd_head"
                angle={Math.PI * 2}
                axis={Math.PI / 2}
              />
              <Extrude id="feat_plug-boss" sketch="skd_plug-boss" height={11} />
            </Union>
            <Revolve
              id="feat_bowl"
              sketch="skd_bowl"
              angle={Math.PI * 2}
              axis={Math.PI / 2}
            />
          </Subtract>
          <Extrude id="feat_plug-bore" sketch="skd_plug-bore" height={28} />
        </Subtract>
      </Body>
      <Body id="body_plug" name="spark plug">
        <Union id="feat_plug">
          <Extrude id="feat_plug-body" sketch="skd_plug" height={25} />
          <Extrude id="feat_plug-top" sketch="skd_plug-top" height={6} />
        </Union>
      </Body>
      {/* -- the moving parts ------------------------------------------- */}
      <Body id="body_crankshaft" name="crankshaft">
        <Union id="feat_crankshaft">
          <Translate z={d.webGapMm / 2}>
            <Cylinder
              id="feat_web-front"
              radius="param_webRadius"
              height={d.webThicknessMm}
            />
          </Translate>
          <Translate z={-L.webOuterZMm}>
            <Cylinder
              id="feat_web-rear"
              radius="param_webRadius"
              height={d.webThicknessMm}
            />
          </Translate>
          <Translate y="param_crankRadius" z={-d.webGapMm / 2}>
            <Cylinder
              id="feat_crank-pin"
              radius="param_crankPinRadius"
              height={d.webGapMm}
            />
          </Translate>
          <Translate z={L.webOuterZMm}>
            <Cylinder
              id="feat_journal-front"
              radius="param_mainJournalRadius"
              height={L.journalTipZMm - L.webOuterZMm}
            />
          </Translate>
          <Translate z={-L.journalTipZMm}>
            <Cylinder
              id="feat_journal-rear"
              radius="param_mainJournalRadius"
              height={L.journalTipZMm - L.webOuterZMm}
            />
          </Translate>
          <Translate z={-L.journalTipZMm - 10}>
            <Cylinder id="feat_nose" radius={d.noseMm} height={10} />
          </Translate>
          <Translate z={-L.journalTipZMm - 10 - d.flywheelWidthMm}>
            <Cylinder
              id="feat_flywheel"
              radius="param_flywheelRadius"
              height={d.flywheelWidthMm}
            />
          </Translate>
        </Union>
      </Body>
      <Body id="body_rod" name="connecting rod">
        <Subtract id="feat_rod">
          <Union id="feat_rod-raw">
            <Extrude
              id="feat_rod-beam"
              sketch="skd_rod-beam"
              height={d.rodThicknessMm}
            />
            <Extrude
              id="feat_rod-big"
              sketch="skd_rod-big"
              height={d.rodThicknessMm}
            />
            <Extrude
              id="feat_rod-small"
              sketch="skd_rod-small"
              height={d.rodThicknessMm}
            />
          </Union>
          {/* The crank-pin bore at the body's local origin; the
              wrist-pin bore at the small end, local y = +rodLength. */}
          <Translate z={-L.rodHalfZMm - 2}>
            <Cylinder
              id="feat_big-bore"
              radius={d.crankPinRadiusMm + 0.5}
              height={d.rodThicknessMm + 4}
            />
          </Translate>
          <Translate y="param_rodLength" z={-L.rodHalfZMm - 2}>
            <Cylinder
              id="feat_small-bore"
              radius={d.wristPinRadiusMm + 0.5}
              height={d.rodThicknessMm + 4}
            />
          </Translate>
        </Subtract>
      </Body>
      <Body id="body_piston" name="piston">
        <Subtract id="feat_piston">
          <Subtract id="feat_piston-grooved">
            <Revolve
              id="feat_piston-body"
              sketch="skd_piston"
              angle={Math.PI * 2}
              axis={Math.PI / 2}
            />
            <Revolve
              id="feat_groove1"
              sketch="skd_groove1"
              angle={Math.PI * 2}
              axis={Math.PI / 2}
            />
            <Revolve
              id="feat_groove2"
              sketch="skd_groove2"
              angle={Math.PI * 2}
              axis={Math.PI / 2}
            />
          </Subtract>
          {/* The wrist-pin bore at the pin — the body's local origin. */}
          <Translate z={-L.pistonRadiusMm - 2}>
            <Cylinder
              id="feat_wrist-bore"
              radius="param_wristPinRadius"
              height={(L.pistonRadiusMm + 2) * 2}
            />
          </Translate>
        </Subtract>
      </Body>
    </>
  );
}

/** The CLI renders this file's default export (a no-props element). */
export default <TwoStrokeEngine />;
