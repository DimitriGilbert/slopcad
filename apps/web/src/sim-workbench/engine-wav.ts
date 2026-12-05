/**
 * The engine-sound render (the deterministic-WAV stance, law S7): a
 * stored combustion run's own history series — `crank-angle` (deg) and
 * `pressure` (bar), plus `pressure-motored` when the run carries it —
 * become a 16-bit PCM mono `.wav` the results panel exports and plays.
 * Pure and bitwise-deterministic: the same result plus the same options
 * renders the identical bytes, pinned by test.
 *
 * The audible signal is the COMBUSTION PULSE: fired minus motored when
 * the motored twin is recorded (the trace the engine chart draws as the
 * dashed red line — the pure pressure-rise combustion adds), fired
 * minus the ambient reference otherwise. Crank angle maps to time at
 * the run's cadence — `opts.firingHz` is the pulse's repeat rate (the
 * 2-stroke's once-per-revolution rpm/60, the Otto 4-stroke's rpm/120)
 * and `opts.cycleDeg` the crank degrees one firing spans (360 and 720
 * respectively), so the angle-to-second rate is the TRUE crank speed
 * `firingHz · cycleDeg` either way.
 *
 * The recorded trace covers the CLOSED portion only. The render keeps
 * it verbatim up to `opts.epoAngleDeg` (exhaust opening — the port's
 * crown crossing on the 2-stroke, BDC on a generic Otto), then appends
 * a SYNTHESIZED exponential blowdown tail: nothing integrates past the
 * port opening in the stored run, so the tail is the stated stand-in —
 * the EPO overpressure decaying to ambient over five time constants by
 * the cycle's end. The pulse loops (one loop per firing) until
 * `opts.durationS`, an optional one-pole lowpass softens it, the result
 * peak-normalizes to `opts.normalizePeak`, and a hand-rolled RIFF
 * header wraps it — no dependencies, no runtime, no clocks.
 */

import type { SimResult } from "@slopcad/sim-core";

/** The render's default PCM sample rate, Hz (the CD rate). */
export const ENGINE_WAV_SAMPLE_RATE_HZ = 44100;

/** The render's default clip length, s. */
export const ENGINE_WAV_DURATION_S = 2;

/** The Otto 4-stroke's crank degrees per firing (two revolutions). */
export const ENGINE_WAV_OTTO_CYCLE_DEG = 720;

/** The 2-stroke's crank degrees per firing (one revolution). */
export const ENGINE_WAV_TWO_STROKE_CYCLE_DEG = 360;

/**
 * The generic Otto's exhaust opening, crank degrees ATDC in the stored
 * trace's own convention: the exhaust valve opens at BDC, the end of
 * the recorded closed portion.
 */
export const ENGINE_WAV_OTTO_EPO_DEG = 180;

/** The blowdown's synthesized time constants over the tail span. */
const BLOWDOWN_TIME_CONSTANTS = 5;

/** The normalize target (fraction of full scale — headroom kept). */
const ENGINE_WAV_NORMALIZE_PEAK = 0.9;

/** The WAV body: 16-bit PCM, mono. */
const PCM_BITS_PER_SAMPLE = 16;
const PCM_CHANNEL_COUNT = 1;
const PCM_FORMAT_TAG = 1;
const WAV_HEADER_BYTES = 44;

/** Everything {@link engineWavOf} needs beyond the stored run itself. */
export interface EngineWavOptions {
  /** The clip's duration, s (> 0). */
  readonly durationS: number;
  /** The PCM sample rate, Hz (> 0). */
  readonly sampleRateHz: number;
  /**
   * The firing rate, Hz (> 0): rpm/60 for a 2-stroke (one firing per
   * revolution), rpm/120 for an Otto 4-stroke (one per two).
   */
  readonly firingHz: number;
  /**
   * The exhaust-port-open angle in the trace's own degrees: the
   * recorded closed portion ends here and the SYNTHESIZED blowdown
   * tail begins (the 2-stroke's port crossing ≈92° ATDC, a generic
   * Otto's BDC +180°).
   */
  readonly epoAngleDeg: number;
  /**
   * The crank degrees one firing cycle spans: 360 for a 2-stroke, 720
   * for an Otto 4-stroke (default 360 — the once-per-rev convention
   * this feature targets; four-stroke callers pass 720 explicitly).
   */
  readonly cycleDeg?: number;
  /**
   * The ambient pressure the no-motored path references and the
   * blowdown decays to, bar (default: the trace's first sample — the
   * recorded intake-valve-closing pressure, the honest baseline).
   */
  readonly ambientBar?: number;
  /**
   * The optional one-pole lowpass cutoff, Hz (absent or ≤ 0 = the
   * waveform passes unfiltered).
   */
  readonly lowpassHz?: number;
  /** The normalize target, fraction of full scale (default 0.9). */
  readonly normalizePeak?: number;
}

/** The extracted pulse source: the run's own angle and pressure series. */
export interface EngineWavSource {
  readonly crankAngleDeg: readonly number[];
  readonly pressureBar: readonly number[];
  readonly motoredBar: readonly number[] | undefined;
}

/** One history series by exact name, or undefined (the chart's precedent). */
function historySamplesOf(
  result: SimResult,
  name: string,
): readonly number[] | undefined {
  return result.histories.find((series) => series.name === name)?.samples;
}

/**
 * Extracts the WAV's pulse source from a stored run: the `crank-angle`
 * and `pressure` series, plus `pressure-motored` when present — the
 * same series {@link engineChartOf} draws. Any result without the
 * pair declines to `null` (a stove run, a flow run — never a
 * fabricated trace).
 */
export function engineWavSourceOf(result: SimResult): EngineWavSource | null {
  const crankAngleDeg = historySamplesOf(result, "crank-angle");
  const pressureBar = historySamplesOf(result, "pressure");
  if (crankAngleDeg === undefined || pressureBar === undefined) {
    return null;
  }
  const count = Math.min(crankAngleDeg.length, pressureBar.length);
  if (count < 2) return null;
  const motored = historySamplesOf(result, "pressure-motored");
  return {
    crankAngleDeg: crankAngleDeg.slice(0, count),
    pressureBar: pressureBar.slice(0, count),
    motoredBar: motored?.slice(0, count),
  };
}

/**
 * Reads the crank's actual speed off a dynamics run's own joint
 * histories, rpm: the joint's `dof0` RATE series (mean |ω|·60/2π —
 * honest under a reversing crank), or its POSITION series differenced
 * over the run's own `time` series when the rate was never sampled.
 * `undefined` when the run carries neither — never a guessed speed.
 */
export function crankSpeedRpmOf(
  result: SimResult,
  jointId: string,
): number | undefined {
  const rate = historySamplesOf(result, `joint:${jointId}:dof0:rate`);
  if (rate !== undefined && rate.length > 0) {
    let sum = 0;
    for (const sample of rate) sum += Math.abs(sample);
    return ((sum / rate.length) * 60) / (2 * Math.PI);
  }
  const position = historySamplesOf(result, `joint:${jointId}:dof0:position`);
  const time = historySamplesOf(result, "time");
  if (position !== undefined && position.length > 1 && time !== undefined) {
    const firstT = time[0];
    const lastT = time[Math.min(time.length, position.length) - 1];
    const firstP = position[0];
    const lastP = position[position.length - 1];
    if (
      firstT !== undefined &&
      lastT !== undefined &&
      firstP !== undefined &&
      lastP !== undefined &&
      lastT > firstT
    ) {
      return (Math.abs(lastP - firstP) * 60) / (2 * Math.PI * (lastT - firstT));
    }
  }
  return undefined;
}

/**
 * Builds the render options from a run stance: the engine speed in rpm
 * and the firing cycle's crank span resolve the firing rate to the
 * single convention `firingHz = 6·rpm/cycleDeg` (rpm/60 at 360°, the
 * 2-stroke's once-per-rev; rpm/120 at 720°, the Otto's two-rev
 * bookkeeping), the exhaust opening stays in the trace's own degrees,
 * and the audio budget takes the module defaults unless overridden.
 */
export function engineWavOptionsOf(stance: {
  /** The engine speed, rpm. */
  readonly speedRpm: number;
  /** The exhaust-port-open angle, trace degrees ATDC. */
  readonly epoAngleDeg: number;
  /** The crank degrees per firing (360 two-stroke, 720 four-stroke). */
  readonly cycleDeg: number;
  readonly durationS?: number;
  readonly sampleRateHz?: number;
  readonly lowpassHz?: number;
}): EngineWavOptions {
  return {
    durationS: stance.durationS ?? ENGINE_WAV_DURATION_S,
    sampleRateHz: stance.sampleRateHz ?? ENGINE_WAV_SAMPLE_RATE_HZ,
    firingHz: (6 * stance.speedRpm) / stance.cycleDeg,
    epoAngleDeg: stance.epoAngleDeg,
    cycleDeg: stance.cycleDeg,
    ...(stance.lowpassHz === undefined ? {} : { lowpassHz: stance.lowpassHz }),
  };
}

/** The pulse's interpolated value at an angle (linear, clamped at the ends). */
function pulseAtDeg(
  angleDeg: readonly number[],
  pulse: readonly number[],
  atDeg: number,
): number {
  const last = angleDeg.length - 1;
  const first = angleDeg[0] ?? 0;
  const end = angleDeg[last] ?? 0;
  if (atDeg <= first) return pulse[0] ?? 0;
  if (atDeg >= end) return pulse[last] ?? 0;
  // Binary search for the bracketing cell — the angle series marches
  // monotonically (the integrator's own grid).
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((angleDeg[mid] ?? end) <= atDeg) lo = mid;
    else hi = mid;
  }
  const a0 = angleDeg[lo] ?? 0;
  const a1 = angleDeg[hi] ?? a0;
  const p0 = pulse[lo] ?? 0;
  const p1 = pulse[hi] ?? p0;
  const span = a1 - a0;
  return span > 0 ? p0 + ((p1 - p0) * (atDeg - a0)) / span : p0;
}

/**
 * The raw PCM float signal (pre-normalization): the closed-portion
 * pulse verbatim up to the exhaust opening, the SYNTHESIZED exponential
 * blowdown from there to the cycle end (five time constants over the
 * tail span — the stated stand-in for the gas exchange nothing
 * integrates), the whole pulse looping once per firing for the clip's
 * duration, the optional one-pole lowpass applied. `null` on a result
 * without the source series or a malformed option — never a fabricated
 * waveform.
 */
export function engineWavSignalOf(
  result: SimResult,
  opts: EngineWavOptions,
): Float64Array | null {
  const source = engineWavSourceOf(result);
  if (source === null) return null;
  const cycleDeg = opts.cycleDeg ?? ENGINE_WAV_TWO_STROKE_CYCLE_DEG;
  if (
    !Number.isFinite(opts.durationS) ||
    opts.durationS <= 0 ||
    !Number.isFinite(opts.sampleRateHz) ||
    opts.sampleRateHz <= 0 ||
    !Number.isFinite(opts.firingHz) ||
    opts.firingHz <= 0 ||
    !Number.isFinite(opts.epoAngleDeg) ||
    !Number.isFinite(cycleDeg) ||
    cycleDeg <= 0
  ) {
    return null;
  }
  const sampleCount = Math.round(opts.durationS * opts.sampleRateHz);
  if (sampleCount <= 0) return null;

  // The pulse in bar: fired minus the motored twin when recorded (the
  // combustion overpressure), fired minus ambient otherwise — ambient
  // defaulting to the trace's own first (IVC) sample.
  const ambientBar = opts.ambientBar ?? source.pressureBar[0] ?? 0;
  const pulse: number[] = source.pressureBar.map(
    (fired, index) => fired - (source.motoredBar?.[index] ?? ambientBar),
  );

  const angle0 = source.crankAngleDeg[0] ?? 0;
  const cycleEndDeg = angle0 + cycleDeg;
  // The crank's true angular rate, deg/s: one firing cycle per firing
  // period either way (2-stroke 360°·rpm/60, Otto 720°·rpm/120).
  const degPerSecond = opts.firingHz * cycleDeg;
  // The exhaust opening, clamped inside the cycle the trace begins.
  const epoDeg = Math.min(Math.max(opts.epoAngleDeg, angle0), cycleEndDeg);
  const epoPulse = pulseAtDeg(source.crankAngleDeg, pulse, epoDeg);
  const tailSpanDeg = cycleEndDeg - epoDeg;
  const cyclePeriodS = 1 / opts.firingHz;

  const signal = new Float64Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const t = index / opts.sampleRateHz;
    // The loop: the sample's phase inside its OWN firing cycle.
    const phaseS = t - Math.floor(t / cyclePeriodS) * cyclePeriodS;
    const atDeg = angle0 + phaseS * degPerSecond;
    if (atDeg <= epoDeg) {
      signal[index] = pulseAtDeg(source.crankAngleDeg, pulse, atDeg);
    } else {
      // The SYNTHESIZED blowdown: the EPO overpressure decaying
      // exponentially to ambient over the tail span — five time
      // constants lands at ~0.7% by the cycle's end.
      signal[index] =
        epoPulse *
        Math.exp((-BLOWDOWN_TIME_CONSTANTS * (atDeg - epoDeg)) / tailSpanDeg);
    }
  }

  // The optional one-pole lowpass: y[i] = y[i−1] + α·(x[i] − y[i−1]),
  // α = 1 − e^(−2π·fc/fs) — the deterministic RC march.
  if (opts.lowpassHz !== undefined && opts.lowpassHz > 0) {
    const alpha =
      1 - Math.exp((-2 * Math.PI * opts.lowpassHz) / opts.sampleRateHz);
    let previous = 0;
    for (let index = 0; index < sampleCount; index += 1) {
      previous += alpha * ((signal[index] ?? 0) - previous);
      signal[index] = previous;
    }
  }
  return signal;
}

/**
 * Renders the stored run's combustion pulse as a deterministic 16-bit
 * PCM mono WAV: the {@link engineWavSignalOf} float signal
 * peak-normalized to `opts.normalizePeak` (an all-silent pulse encodes
 * as honest zeros), quantized to int16, and wrapped in the hand-rolled
 * RIFF header. `null` when the signal declines.
 */
export function engineWavOf(
  result: SimResult,
  opts: EngineWavOptions,
): Uint8Array<ArrayBuffer> | null {
  const signal = engineWavSignalOf(result, opts);
  if (signal === null) return null;
  const normalizePeak = opts.normalizePeak ?? ENGINE_WAV_NORMALIZE_PEAK;
  let peak = 0;
  for (const sample of signal) {
    const magnitude = Math.abs(sample);
    if (magnitude > peak) peak = magnitude;
  }
  const scale = peak > 0 ? normalizePeak / peak : 0;
  const dataBytes = signal.length * (PCM_BITS_PER_SAMPLE / 8);
  const bytes = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };
  // ---- The RIFF header: canonical PCM fmt chunk + the data chunk. ----
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // the fmt chunk's byte count
  view.setUint16(20, PCM_FORMAT_TAG, true); // PCM, no compression
  view.setUint16(22, PCM_CHANNEL_COUNT, true);
  view.setUint32(24, opts.sampleRateHz, true);
  view.setUint32(
    28,
    opts.sampleRateHz * PCM_CHANNEL_COUNT * (PCM_BITS_PER_SAMPLE / 8),
    true,
  );
  view.setUint16(32, PCM_CHANNEL_COUNT * (PCM_BITS_PER_SAMPLE / 8), true);
  view.setUint16(34, PCM_BITS_PER_SAMPLE, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let index = 0; index < signal.length; index += 1) {
    const scaled = Math.max(-1, Math.min(1, (signal[index] ?? 0) * scale));
    view.setInt16(
      WAV_HEADER_BYTES + index * 2,
      Math.round(scaled * 32767),
      true,
    );
  }
  return bytes;
}
