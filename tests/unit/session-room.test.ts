import { describe, expect, it } from 'vitest';
import { analyzeAudio, autoMixMaster, createComparisonPlan, createLongMix, LIVE_SPACES, planMixCorrection,
  analyzeAdaptiveFeatures, analyzePerceptualFeatures, longMasterGain, type AudioData } from '@music-sync/core';
import { renderMix, type LiveParameters } from '@music-sync/dsp';
import { perceptualFixture } from '../fixtures/perceptual';
import { tone } from '../helpers/audio';

const session: LiveParameters = { venue: 'session-room', ...LIVE_SPACES['session-room'], highpassHz: 180 };
const render = (audio: AudioData, parameters = session) => renderMix(audio, [{ kind: 'live', parameters }]);
const energy = (samples: Float32Array) => samples.reduce((sum, x) => sum + x * x, 0);

describe('SESSION close room', () => {
  it('lets the direct attack through and opens the diffuse return after a phrase', () => {
    const sr = 24000;
    const input = tone({ sampleRate: sr, frequency: 730, amplitude: 0.15, seconds: 1, stereo: true });
    input.channels.forEach(c => c.fill(0, sr / 2));
    const classic = render(input).channels[0];
    expect(render(input, { ...session, motion: false }).channels[0]).toEqual(classic);
    const response = (amount: number, motion: boolean) => {
      const audio = { sampleRate: sr, channels: input.channels.map(c => c.map(x => amount * x)) };
      const wet = render(audio, { ...session, motion }).channels[0];
      return wet.map((x, i) => (x - audio.channels[0][i]) / amount);
    };
    // Both use the same room decay here, so differences measure envelope control.
    const dynamic = response(1, true), fixed = response(1, false);
    const band = (x: Float32Array, from: number, to: number) => energy(x.subarray(from * sr, to * sr));
    expect(band(dynamic, 0, 0.01)).toBe(0);
    expect(band(dynamic, 0.01, 0.035)).toBeLessThan(band(fixed, 0.01, 0.035) * 0.8);
    expect(band(dynamic, 0.56, 0.7)).toBeGreaterThan(band(fixed, 0.56, 0.7) * 1.4);
    expect(response(0.125, true)).toEqual(dynamic);
    expect(() => render(input, { ...session, motion: 'yes' as unknown as boolean })).toThrow();
  });

  it('keeps old projects on the original room and uses motion only in SESSION', () => {
    const audio = perceptualFixture('balanced', 1);
    const report = analyzeAudio(audio), features = analyzeAdaptiveFeatures(audio);
    const plan = (mode: 'SESSION' | 'LIVE', motion?: boolean) =>
      planMixCorrection(report, features, mode, 1, undefined, { venue: 'arena', intensity: 'vivid', motion })
        .stages.find(stage => stage.kind === 'live')!.parameters;
    expect(plan('SESSION').motion).toBe(true);
    expect(plan('SESSION', false).decaySeconds).toBe(0.52);
    expect(plan('SESSION').decaySeconds).toBeGreaterThan(plan('SESSION', false).decaySeconds);
    expect(plan('LIVE', false)).toEqual(plan('LIVE', true));
  });
  it.each([8000, 48000, 192000])('keeps dry timing and reflects a panned sound across the room at %i Hz', sampleRate => {
    const input = { sampleRate, channels: [new Float32Array(sampleRate), new Float32Array(sampleRate)] };
    input.channels[0][0] = 0.5;
    const output = render(input);
    const [left, right] = output.channels;
    expect(left[0]).toBe(0.5);
    expect(right.subarray(0, sampleRate * 0.01).every(x => x === 0)).toBe(true);
    expect(left.subarray(1, sampleRate * 0.01).every(x => x === 0)).toBe(true);
    expect(energy(right.subarray(0, sampleRate * 0.04))).toBeGreaterThan(1e-5);
    expect(energy(right.subarray(sampleRate * 0.05, sampleRate * 0.25))).toBeGreaterThan(1e-6);
    expect(energy(right.subarray(sampleRate * 0.65))).toBeLessThan(1e-7);
    expect(left.at(-1)).toBe(0);
    expect(output.channels.every(c => c.length === sampleRate && c.every(Number.isFinite))).toBe(true);
    expect(energy(input.channels[1])).toBe(0);
    expect(energy(input.channels[0])).toBe(0.25);
  });

  it('keeps bass out of the returns, supports mono and scales with level', () => {
    const roomRatio = (frequency: number, amplitude: number) => {
      const input = tone({ frequency, amplitude, seconds: 1, sampleRate: 24000, stereo: false });
      const output = render(input);
      expect(output.channels).toHaveLength(1);
      return energy(output.channels[0].map((x, i) => x - input.channels[0][i])) / energy(input.channels[0]);
    };
    expect(roomRatio(50, 0.15)).toBeLessThan(roomRatio(1200, 0.15) * 0.08);
    expect(roomRatio(1200, 0.15)).toBeCloseTo(roomRatio(1200, 0.3), 6);
    const mono = tone({ stereo: false, seconds: 0.2 });
    expect(render(mono, { ...session, wet: 0 })).toEqual(mono);
    expect(() => render(mono, { ...session, wet: NaN })).toThrow();
  });

  it('reduces the room for existing ambience, preserves the session choice on retry and honors intensity', () => {
    const input = perceptualFixture('balanced');
    const analysis = analyzeAudio(input), adaptive = analyzeAdaptiveFeatures(input), perceptual = analyzePerceptualFeatures(input);
    const plan = (wet: boolean, strength = 1, intensity: 'gentle' | 'vivid' = 'vivid') => {
      const mix = planMixCorrection(analysis, adaptive, 'SESSION', strength, {
        ...perceptual, ambienceClass: wet ? 'Wet' : 'Dry',
        features: { ...perceptual.features, ambience: { value: wet ? 0.95 : 0, confidence: 0.9 } },
      }, { venue: 'arena', intensity });
      const room = mix.stages.find(stage => stage.kind === 'live')!;
      expect(room.parameters.venue).toBe('session-room');
      return room.parameters;
    };
    const dry = plan(false);
    expect(plan(true).wet).toBeLessThan(dry.wet);
    expect(plan(true).decaySeconds).toBeLessThan(dry.decaySeconds);
    expect(plan(false, 0.5).wet).toBeCloseTo(dry.wet / 2);
    expect(plan(false, 1, 'gentle').wet).toBeLessThan(dry.wet);
  });

  it('keeps streaming output identical across block boundaries and fresh passes', () => {
    const audio = perceptualFixture('balanced', 1), report = analyzeAudio(audio);
    const stream = (size: number) => {
      const mix = createLongMix(report, 'SESSION', { venue: 'concert-hall', intensity: 'standard' }, 1);
      expect(mix.space?.venue).toBe('session-room');
      expect(mix.space?.motion).toBe(true);
      const channels = audio.channels.map(c => c.slice());
      for (let i = 0; i < report.frames; i += size) {
        mix.processOwned({ sampleRate: report.sampleRate, channels: channels.map(c => c.subarray(i, i + size)) });
      }
      return channels;
    };
    const whole = stream(report.frames);
    expect(stream(173)).toEqual(whole);
    expect(whole).not.toEqual(audio.channels);
  });

  it('delivers a measurable matched change, preserves A and cancels cleanly', () => {
    const input = perceptualFixture('balanced', 3);
    const snapshot = structuredClone(input);
    const result = autoMixMaster(input, 'SESSION');
    expect(result.status, result.reasons.join(' ')).toBe('accepted');
    const target = Math.max(-20, Math.min(-14, result.before.integratedLufs!));
    expect(result.attempts[0].master.desiredLufs).toBe(target);
    expect(longMasterGain(result.before, 'SESSION', 'auto').target).toBe(target);
    expect(longMasterGain(result.before, 'SESSION', 'youtube').target).toBe(-14);
    expect(result.attempts.at(-1)?.mix.liveSelection?.venue).toBe('session-room');
    expect(result.finalAfter!.truePeakDbtp!).toBeLessThanOrEqual(-1);
    expect(result.finalAfter!.clippedSamples).toBe(0);
    const match = createComparisonPlan(result.before, result.finalAfter!).match;
    expect(match.available).toBe(true);
    const dry = input.channels[0].map(x => x * 10 ** (match.gainsDb.a / 20));
    const difference = result.processed!.audio.channels[0].map((x, i) => x * 10 ** (match.gainsDb.b / 20) - dry[i]);
    expect(Math.sqrt(energy(difference) / energy(dry))).toBeGreaterThan(0.035);
    const cancel = new AbortController();
    expect(() => autoMixMaster(input, 'SESSION', { signal: cancel.signal, onProgress(p) {
      if (p.stage === 'Creating candidate') cancel.abort();
    } })).toThrow('cancelled');
    expect(input).toEqual(snapshot);
  });
});
