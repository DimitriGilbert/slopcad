/**
 * The engine-sound render's tests (the deterministic-WAV stance): the
 * RIFF header's exact field layout, bitwise determinism (the same
 * stored run renders the identical bytes), the looped pulse's
 * fundamental landing on the firing rate, the amplitude scaling with
 * the recorded pressure, the SYNTHESIZED blowdown's decay, the
 * 2-stroke's computed port-opening angle, the crank-speed readback,
 * and the binary export branch's file shape.
 */

import type { SimResult } from "@slopcad/sim-core";
import { describe, expect, it } from "vitest";

import {
  crankSpeedRpmOf,
  engineWavOf,
  engineWavOptionsOf,
  engineWavSignalOf,
  engineWavSourceOf,
} from "./engine-wav";
import { exportSimResultCombustionWav } from "./sim-exports";
import { twoStrokeEpoAngleDeg } from "./two-stroke-demo";

/** A stored engine run: -180°..+180° at 1°, one broad combustion pulse. */
function engineResult(pulseScale = 1, withMotored = true): SimResult {
  const crankAngle: number[] = [];
  const pressure: number[] = [];
  const motored: number[] = [];
  for (let step = 0; step <= 360; step += 1) {
    const deg = -180 + step;
    crankAngle.push(deg);
    // A broad pulse centred +30° ATDC — nonzero through the port's
    // opening so the blowdown tail has an honest amplitude to decay.
    const pulse = 55 * Math.exp(-(((deg - 30) / 45) ** 2));
    pressure.push(1 + pulseScale * pulse);
    motored.push(1);
  }
  return {
    summary: {
      schemaVersion: 1,
      scenarioSnapshotHash: "0a1b2c3d",
      status: "completed",
      regime: { prandtl: 0.7, qualitative: [] },
      quantities: [{ name: "peak-pressure", value: 56, unit: "bar" }],
    },
    fields: [],
    histories: [
      { name: "crank-angle", unit: "deg", samples: crankAngle },
      { name: "pressure", unit: "bar", samples: pressure },
      ...(withMotored
        ? [{ name: "pressure-motored", unit: "bar", samples: motored }]
        : []),
    ],
  };
}

/** The 2-stroke's render stance: 6000 rpm, one firing per revolution. */
const TWO_STROKE_OPTS = {
  durationS: 0.5,
  sampleRateHz: 22050,
  firingHz: 100,
  epoAngleDeg: twoStrokeEpoAngleDeg(),
  cycleDeg: 360,
};

/** One ASCII field off the encoded header. */
function asciiOf(wav: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(wav[offset + index] ?? 0);
  }
  return text;
}

describe("engineWavOf", () => {
  it("writes the canonical RIFF/WAVE 16-bit PCM mono header", () => {
    const wav = engineWavOf(engineResult(), TWO_STROKE_OPTS);
    expect(wav).not.toBeNull();
    if (wav === null) return;
    const sampleCount = Math.round(
      TWO_STROKE_OPTS.durationS * TWO_STROKE_OPTS.sampleRateHz,
    );
    const dataBytes = sampleCount * 2;
    expect(wav.length).toBe(44 + dataBytes);
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(asciiOf(wav, 0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + dataBytes);
    expect(asciiOf(wav, 8, 4)).toBe("WAVE");
    expect(asciiOf(wav, 12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16); // the fmt chunk's size
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(TWO_STROKE_OPTS.sampleRateHz);
    expect(view.getUint32(28, true)).toBe(TWO_STROKE_OPTS.sampleRateHz * 2);
    expect(view.getUint16(32, true)).toBe(2); // block align
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(asciiOf(wav, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(dataBytes);
  });

  it("is bitwise deterministic — the same run renders the same bytes", () => {
    const result = engineResult();
    const first = engineWavOf(result, TWO_STROKE_OPTS);
    const second = engineWavOf(result, TWO_STROKE_OPTS);
    expect(second).toEqual(first);
  });

  it("loops the pulse at the firing rate — the fundamental lands on firingHz", () => {
    const signal = engineWavSignalOf(engineResult(), TWO_STROKE_OPTS);
    expect(signal).not.toBeNull();
    if (signal === null) return;
    // The mid-level rising-edge count: one rising crossing per firing
    // cycle — the zero-crossing family applied to the pulse's own
    // threshold (the waveform stays non-negative by construction).
    let peak = 0;
    for (const sample of signal) {
      if (Math.abs(sample) > peak) peak = Math.abs(sample);
    }
    expect(peak).toBeGreaterThan(0);
    const mid = peak / 2;
    let rising = 0;
    for (let index = 1; index < signal.length; index += 1) {
      if ((signal[index - 1] ?? 0) < mid && (signal[index] ?? 0) >= mid) {
        rising += 1;
      }
    }
    const expected = TWO_STROKE_OPTS.firingHz * TWO_STROKE_OPTS.durationS;
    expect(rising).toBeGreaterThanOrEqual(expected - 2);
    expect(rising).toBeLessThanOrEqual(expected + 2);
  });

  it("scales the signal with the recorded pressure", () => {
    // Doubling the combustion pulse (the fired trace over a fixed
    // motored baseline) doubles every rendered sample — a bit-exact
    // statement: scaling by two is exact in IEEE arithmetic through
    // every linear step the render takes.
    const base = engineWavSignalOf(engineResult(1), TWO_STROKE_OPTS);
    const doubled = engineWavSignalOf(engineResult(2), TWO_STROKE_OPTS);
    expect(base).not.toBeNull();
    expect(doubled).not.toBeNull();
    if (base === null || doubled === null) return;
    expect(doubled.length).toBe(base.length);
    for (let index = 0; index < base.length; index += 1) {
      expect(doubled[index]).toBeCloseTo(2 * (base[index] ?? 0), 10);
    }
  });

  it("decays the SYNTHESIZED blowdown tail to ~zero by the cycle's end", () => {
    const signal = engineWavSignalOf(engineResult(), TWO_STROKE_OPTS);
    expect(signal).not.toBeNull();
    if (signal === null) return;
    // Inside the first cycle: the tail begins at EPO (≈92° ATDC of the
    // -180°..+180° trace) and must sit under 5% of its start by the
    // cycle's last sample — the five-time-constant stance.
    const degPerSecond = TWO_STROKE_OPTS.firingHz * 360;
    const tailStartIndex = Math.ceil(
      ((TWO_STROKE_OPTS.epoAngleDeg - -180 + 2) / degPerSecond) *
        TWO_STROKE_OPTS.sampleRateHz,
    );
    const cycleEndIndex =
      Math.floor((360 / degPerSecond) * TWO_STROKE_OPTS.sampleRateHz) - 1;
    const tailStart = Math.abs(signal[tailStartIndex] ?? 0);
    const tailEnd = Math.abs(signal[cycleEndIndex] ?? 0);
    expect(tailStart).toBeGreaterThan(0);
    expect(tailEnd).toBeLessThan(tailStart * 0.05);
  });

  it("declines a run without the pressure trace and malformed options", () => {
    const flow: SimResult = {
      ...engineResult(),
      histories: [
        { name: "drag", unit: "N/m", samples: [0.1, 0.2] },
        { name: "lift", unit: "N/m", samples: [0, 0] },
      ],
    };
    expect(engineWavSourceOf(flow)).toBeNull();
    expect(engineWavOf(flow, TWO_STROKE_OPTS)).toBeNull();
    expect(
      engineWavOf(engineResult(), { ...TWO_STROKE_OPTS, firingHz: 0 }),
    ).toBeNull();
    expect(
      engineWavOf(engineResult(), { ...TWO_STROKE_OPTS, durationS: 0 }),
    ).toBeNull();
  });
});

describe("twoStrokeEpoAngleDeg", () => {
  it("computes the crown's port-top crossing from the model's geometry", () => {
    // r = 20, l = 85, port top at 93 + 7 = 100 mm, pin-to-crown 18:
    // wrist height 82 mm → cosθ = (82² − 85² + 20²)/(2·82·20) → ≈92°.
    expect(twoStrokeEpoAngleDeg()).toBeGreaterThan(90);
    expect(twoStrokeEpoAngleDeg()).toBeLessThan(94);
    expect(twoStrokeEpoAngleDeg()).toBeCloseTo(91.76, 1);
  });
});

describe("engineWavOptionsOf", () => {
  it("resolves the firing convention from rpm and the cycle's span", () => {
    expect(
      engineWavOptionsOf({
        speedRpm: 6000,
        epoAngleDeg: 92,
        cycleDeg: 360,
      }).firingHz,
    ).toBeCloseTo(100, 6);
    expect(
      engineWavOptionsOf({
        speedRpm: 1500,
        epoAngleDeg: 180,
        cycleDeg: 720,
      }).firingHz,
    ).toBeCloseTo(12.5, 6);
  });
});

describe("crankSpeedRpmOf", () => {
  it("reads the crank's speed off its rate, then its position over time", () => {
    const revPerSecond = 100;
    const withRate: SimResult = {
      ...engineResult(),
      histories: [
        {
          name: "joint:jnt_engine-main:dof0:rate",
          unit: "rad/s",
          samples: [2 * Math.PI * revPerSecond, 2 * Math.PI * revPerSecond],
        },
      ],
    };
    expect(crankSpeedRpmOf(withRate, "jnt_engine-main")).toBeCloseTo(6000, 6);
    const withPosition: SimResult = {
      ...engineResult(),
      histories: [
        { name: "time", unit: "s", samples: [0, 0.02] },
        {
          name: "joint:jnt_engine-main:dof0:position",
          unit: "rad",
          samples: [0, 4 * Math.PI],
        },
      ],
    };
    expect(crankSpeedRpmOf(withPosition, "jnt_engine-main")).toBeCloseTo(
      6000,
      6,
    );
    expect(crankSpeedRpmOf(engineResult(), "jnt_engine-main")).toBeUndefined();
  });
});

describe("exportSimResultCombustionWav", () => {
  it("emits the binary .wav file beside the CSV family, deterministically", () => {
    const result = engineResult();
    const first = exportSimResultCombustionWav(result, TWO_STROKE_OPTS);
    const second = exportSimResultCombustionWav(result, TWO_STROKE_OPTS);
    expect(second).toEqual(first);
    expect(first).not.toBeNull();
    if (first === null) return;
    // The binary branch's shape: encoded bytes plus the declared MIME
    // type, never text.
    expect(first.filename).toBe("0a1b2c3d-engine.wav");
    expect(first.mimeType).toBe("audio/wav");
    expect(first.bytes).toEqual(engineWavOf(result, TWO_STROKE_OPTS));
    expect(first.bytes.slice(0, 4)).toEqual(
      Uint8Array.from([0x52, 0x49, 0x46, 0x46]), // "RIFF"
    );
  });

  it("declines a run without the pressure trace", () => {
    const flow: SimResult = {
      ...engineResult(),
      histories: [{ name: "drag", unit: "N/m", samples: [0.1, 0.2] }],
    };
    expect(exportSimResultCombustionWav(flow, TWO_STROKE_OPTS)).toBeNull();
  });
});
