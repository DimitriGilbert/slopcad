/**
 * The workbench engine's per-verb authoring counters: the id-minting state
 * behind every engine-convention id the create actions commit (the n-th
 * extrude commits as `feat_extrude{n}`, the n-th datum as `dtm_datum{n}`,
 * the n-th curve as `crv_curve{n}`, …). One hook over the 22 per-verb
 * `useState` cells, exposing the live counts, a `bump` for the action
 * handlers (the caller computes the next occurrence and bumps after its
 * transaction commits), and the whole-document adoption door's
 * {@link useWorkbenchAuthoringCounters.reseed | reseed}. The verb names are
 * the shared {@link AuthoringCounterName} vocabulary — the same stems the
 * reseed scan (`maxAuthoringOccurrencesOf`) and the persistence round-trip
 * speak. `../workbench-engine.tsx` composes this hook.
 */

import { useCallback, useState } from "react";
import type { CadStore } from "@slopcad/cad-react";

import {
  maxAuthoringOccurrencesOf,
  type AuthoringCounterMaxima,
  type AuthoringCounterName,
} from "../authoring-counters";

/** The live per-verb counts, keyed by the shared counter vocabulary. */
export type WorkbenchAuthoringCounts = AuthoringCounterMaxima;

export interface WorkbenchAuthoringCounters {
  /** The live counts — read `counters.extrude` to mint `feat_extrude{n}`. */
  readonly counters: WorkbenchAuthoringCounts;
  /**
   * Advances one verb's counter to `next`. The caller computes
   * `counters.<verb> + 1` BEFORE its transaction and bumps only after the
   * commit succeeds — a refusal keeps the counter (and every later id)
   * unchanged.
   */
  readonly bump: (kind: AuthoringCounterName, next: number) => void;
  /**
   * The whole-document adoption door's reseed: scans the adopted document
   * for each verb's id stems and advances every counter past the maximum
   * in use. Takes the STORE — its LIVE `getDocument()` getter — because
   * the React document snapshot is one commit stale inside the very event
   * that swapped the session.
   */
  readonly reseed: (store: CadStore) => void;
}

/**
 * The engine's 22 per-verb authoring counters. Invoked at the exact barrel
 * position the individual `useState` cluster occupied (see the hook-order
 * pinning note in `../workbench-engine.tsx`).
 */
export function useWorkbenchAuthoringCounters(): WorkbenchAuthoringCounters {
  const [extrudeCount, setExtrudeCount] = useState(0);
  const [revolveCount, setRevolveCount] = useState(0);
  const [holeCount, setHoleCount] = useState(0);
  const [sketchCount, setSketchCount] = useState(0);
  const [sweepCount, setSweepCount] = useState(0);
  const [loftCount, setLoftCount] = useState(0);
  const [surfaceCount, setSurfaceCount] = useState(0);
  const [helixCount, setHelixCount] = useState(0);
  const [threadCount, setThreadCount] = useState(0);
  const [ribCount, setRibCount] = useState(0);
  const [scaleCount, setScaleCount] = useState(0);
  const [thickenCount, setThickenCount] = useState(0);
  const [splitCount, setSplitCount] = useState(0);
  const [patternCount, setPatternCount] = useState(0);
  const [patternPathCount, setPatternPathCount] = useState(0);
  const [mirrorCount, setMirrorCount] = useState(0);
  const [booleanCount, setBooleanCount] = useState(0);
  const [moveBodyCount, setMoveBodyCount] = useState(0);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [datumCount, setDatumCount] = useState(0);
  // The Phase 47 curve record creations: the id-minting counter (the datum
  // count's discipline — the n-th curve commits as `crv_curve{n}`).
  const [curveCount, setCurveCount] = useState(0);
  const [structuredHoleCount, setStructuredHoleCount] = useState(0);

  const counters: WorkbenchAuthoringCounts = {
    extrude: extrudeCount,
    revolve: revolveCount,
    hole: holeCount,
    sketch: sketchCount,
    sweep: sweepCount,
    loft: loftCount,
    surface: surfaceCount,
    helix: helixCount,
    thread: threadCount,
    rib: ribCount,
    scale: scaleCount,
    thicken: thickenCount,
    split: splitCount,
    pattern: patternCount,
    patternPath: patternPathCount,
    mirror: mirrorCount,
    boolean: booleanCount,
    moveBody: moveBodyCount,
    duplicate: duplicateCount,
    datum: datumCount,
    curve: curveCount,
    structuredHole: structuredHoleCount,
  };

  const bump = useCallback((kind: AuthoringCounterName, next: number): void => {
    switch (kind) {
      case "extrude":
        setExtrudeCount(next);
        return;
      case "revolve":
        setRevolveCount(next);
        return;
      case "hole":
        setHoleCount(next);
        return;
      case "sketch":
        setSketchCount(next);
        return;
      case "sweep":
        setSweepCount(next);
        return;
      case "loft":
        setLoftCount(next);
        return;
      case "surface":
        setSurfaceCount(next);
        return;
      case "helix":
        setHelixCount(next);
        return;
      case "thread":
        setThreadCount(next);
        return;
      case "rib":
        setRibCount(next);
        return;
      case "scale":
        setScaleCount(next);
        return;
      case "thicken":
        setThickenCount(next);
        return;
      case "split":
        setSplitCount(next);
        return;
      case "pattern":
        setPatternCount(next);
        return;
      case "patternPath":
        setPatternPathCount(next);
        return;
      case "mirror":
        setMirrorCount(next);
        return;
      case "boolean":
        setBooleanCount(next);
        return;
      case "moveBody":
        setMoveBodyCount(next);
        return;
      case "duplicate":
        setDuplicateCount(next);
        return;
      case "datum":
        setDatumCount(next);
        return;
      case "curve":
        setCurveCount(next);
        return;
      case "structuredHole":
        setStructuredHoleCount(next);
        return;
    }
  }, []);

  const reseed = useCallback((store: CadStore): void => {
    const maxima = maxAuthoringOccurrencesOf(store.getDocument());
    setExtrudeCount(maxima.extrude);
    setRevolveCount(maxima.revolve);
    setHoleCount(maxima.hole);
    setStructuredHoleCount(maxima.structuredHole);
    setSketchCount(maxima.sketch);
    setSweepCount(maxima.sweep);
    setLoftCount(maxima.loft);
    setSurfaceCount(maxima.surface);
    setHelixCount(maxima.helix);
    setThreadCount(maxima.thread);
    setRibCount(maxima.rib);
    setScaleCount(maxima.scale);
    setThickenCount(maxima.thicken);
    setSplitCount(maxima.split);
    setPatternCount(maxima.pattern);
    setPatternPathCount(maxima.patternPath);
    setMirrorCount(maxima.mirror);
    setBooleanCount(maxima.boolean);
    setMoveBodyCount(maxima.moveBody);
    setDuplicateCount(maxima.duplicate);
    setDatumCount(maxima.datum);
    setCurveCount(maxima.curve);
  }, []);

  return { counters, bump, reseed };
}
