import { describe, expect, it } from 'vitest';
import { mixStems, renderFileStems, type StemDescriptor, type StemMode } from '@music-sync/core';
import { createStemStage } from '@music-sync/dsp';

const rate = 16000;
function track(role: StemDescriptor['role'], samples: Float32Array, extra: Partial<StemDescriptor> = {}) {
  const descriptor: StemDescriptor = {
    id: role, name: role, role, frames: samples.length, channels: 1, sampleRate: rate,
    muted: false, pan: 0, gainDb: 0, ...extra,
  };
  return { descriptor, audio: { sampleRate: rate, channels: [samples] } };
}
function tone(frequency: number, frames = rate, level = 0.18) {
  return Float32Array.from({ length: frames }, (_, n) => level * Math.sin(2 * Math.PI * n * frequency / rate));
}
function energy(samples: Float32Array) {
  return samples.reduce((sum, value) => sum + value * value, 0);
}
async function render(tracks: ReturnType<typeof track>[], stage: boolean | undefined, blockFrames = 257,
  mode: StemMode = 'stems', doubleAmount = 0) {
  const inputs = tracks.map(({ descriptor, audio }) => ({
    descriptor,
    async *open() {
      for (let i = 0; i < descriptor.frames; i += blockFrames)
        yield { sampleRate: rate, channels: audio.channels.map(c => c.subarray(i, i + blockFrames)) };
    },
  }));
  const frames = Math.max(...tracks.map(t => t.descriptor.frames));
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  let offset = 0;
  const result = await renderFileStems(inputs, {
    mode, blockFrames, autoBalance: false, audition: true,
    studio: { restore: false, repair: {}, doubleMs: 30, doubleAmount, stage },
    async write(chunk) {
      chunk.channels.forEach((channel, c) => channels[c].set(channel, offset));
      offset += chunk.channels[0].length;
    },
  });
  expect(offset).toBe(frames);
  return { ...result, channels };
}

describe('生演奏の空間配置', () => {
  it('keeps the original pair exact by default and offers a dry matched audition when enabled', async () => {
    const tracks = [track('vocal', tone(493)), track('instrumental', tone(839))];
    const untouched = structuredClone(tracks);
    const dry = mixStems(tracks, 'vocal-instrumental').audio;
    for (const disabled of [undefined, false]) {
      const result = await render(tracks, disabled, 257, 'vocal-instrumental');
      expect(result.channels).toEqual(dry.channels);
      expect(result.audition).toBeUndefined();
      expect(result.report.warnings).toEqual([]);
    }
    const placed = await render(tracks, true, 257, 'vocal-instrumental');
    expect(placed.report.warnings.join('')).toContain('空間配置を2素材');
    expect(placed.audition?.dry.channels).toEqual(dry.channels);
    expect(placed.audition?.studio.channels).toEqual(placed.channels);
    expect(placed.channels[0]).not.toEqual(placed.channels[1]);
    expect(tracks).toEqual(untouched);
  });

  it('gives the lead a later, quieter return than backing voices and preserves the first sample', async () => {
    const pulse = new Float32Array(rate);
    pulse[0] = 0.5;
    const vocal = (vocalRole: 'lead' | 'backing') =>
      render([track('vocal', pulse, { vocalRole }), track('bass', new Float32Array(rate))], true);
    const lead = (await vocal('lead')).channels[0], backing = (await vocal('backing')).channels[0];
    expect(lead[0]).toBe(0.5);
    expect(backing[0]).toBe(0.5);
    expect(lead.subarray(1, rate * 0.018).every(v => v === 0)).toBe(true);
    expect(energy(backing.subarray(1, rate * 0.018))).toBeGreaterThan(0);
    expect(energy(backing.subarray(1))).toBeGreaterThan(5 * energy(lead.subarray(1)));
  });

  it('places guitar and keys on opposite sides while respecting protected tracks and mute', async () => {
    const signal = tone(1127);
    const bass = track('bass', new Float32Array(rate));
    const guitar = await render([track('guitar', signal), bass], true);
    const keys = await render([track('keys', signal), bass], true);
    expect(energy(guitar.channels[0])).toBeGreaterThan(energy(guitar.channels[1]));
    expect(energy(keys.channels[0])).toBeLessThan(energy(keys.channels[1]));
    const wide = track('other', signal, { channels: 2 });
    wide.audio.channels.push(signal.map(x => -x));
    const protectedTracks = [
      track('bass', tone(70)), track('keys', signal, { pan: 1 }), track('drums', signal, { muted: true }), wide,
    ];
    const result = await render(protectedTracks, true);
    expect(result.channels).toEqual(mixStems(protectedTracks).audio.channels);
    expect(result.audition).toBeUndefined();
    expect(result.report.warnings.join('')).toContain('元の定位');
  });

  it('uses the same stream for peak checks and rendering, including a short doubled guitar ending mid-block', async () => {
    const short = 9317;
    const tracks = [track('guitar', tone(1371, short, 0.85)), track('drums', tone(811, short, 0.7)),
      track('bass', new Float32Array(rate))];
    const a = await render(tracks, true, 193, 'stems', 65);
    const b = await render(tracks, true, 65536, 'stems', 65);
    expect(a.channels).toEqual(b.channels);
    expect(a.channels.every(channel => channel.subarray(short).every(x => x === 0))).toBe(true);
    expect(a.analysis.truePeakDbtp!).toBeLessThanOrEqual(-3);
    expect(a.analysis.truePeakDbtp!).toBeCloseTo(-3, 3);
    expect(a.analysis.clippedSamples).toBe(0);
  });

  it('keeps low frequencies out of the reflections and rejects unsafe parameters', () => {
    const settings = { amount: 0.2, firstMs: 9, direction: 0 };
    const returnEnergy = (frequency: number) => {
      const signal = tone(frequency), channels = [signal.slice(), signal.slice()];
      createStemStage(rate, rate, settings)({ sampleRate: rate, channels });
      return energy(channels[0].map((x, i) => x - signal[i]));
    };
    expect(returnEnergy(50)).toBeLessThan(returnEnergy(1200) * 0.1);
    expect(() => createStemStage(rate, rate, { ...settings, amount: NaN })).toThrow();
    expect(() => createStemStage(rate, rate, { ...settings, firstMs: -5 })).toThrow();
    expect(() => createStemStage(rate, rate, { ...settings, direction: 2 })).toThrow();
  });
});
