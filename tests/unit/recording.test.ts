import { describe, expect, it } from 'vitest';
import { analyzeAudio, autoMixMaster, createLongMix, planRecordingMics, recordingIsSafe, renderFileStems,
  type StemDescriptor, type StemTrackReport, type AudioData } from '@music-sync/core';
import { createRecordingStrip } from '@music-sync/dsp';
import { tone } from '../helpers/audio';
import { perceptualFixture } from '../fixtures/perceptual';

const sampleRate = 16000;
function track(role: StemDescriptor['role'], frequency: number, extra: Partial<StemDescriptor> = {}) {
  const audio = tone({ frequency, seconds: 1, sampleRate, amplitude: 0.2 });
  const descriptor: StemDescriptor = { id: role, name: role, role, frames: sampleRate, channels: 1, sampleRate,
    muted: false, pan: 0, gainDb: 0, ...extra };
  return { descriptor, audio, analysis: analyzeAudio(audio) };
}

describe('virtual recording', () => {
  it('selects seats and direct paths using active roles only', () => {
    const tracks = [track('vocal', 430), track('vocal', 220, { id: 'back', vocalRole: 'backing' }),
      track('bass', 77), track('drums', 100), track('guitar', 500), track('keys', 910),
      track('other', 510, { muted: true })];
    const [voice, choir, bass, kit, guitar, keys, muted] = planRecordingMics(tracks, 1);
    expect(voice!.strip.distanceM).toBeLessThan(choir!.strip.distanceM);
    expect(voice!.strip.bleed.length).toBe(4);
    expect(voice!.strip.bleed.reduce((n,t) => n + t.gain, 0)).toBeLessThanOrEqual(0.101);
    expect(bass!.strip.lineMix).toBeGreaterThan(0);
    expect(bass!.strip.bleed).toHaveLength(0);
    expect(kit!.strip.overhead).toBeGreaterThan(0);
    expect(guitar!.strip.bands).not.toEqual(keys!.strip.bands);
    expect(muted).toBeUndefined();
    expect(planRecordingMics([tracks[0], tracks[6]], 1)[0]!.strip.bleed).toEqual([]);
    const unsafe: StemTrackReport = { ...tracks[3], analysis: { ...tracks[3].analysis, stereoCorrelation: -0.2 } };
    expect(planRecordingMics([unsafe,tracks[1]], 1)[0]!.strip.overhead).toBeUndefined();
    expect(planRecordingMics([unsafe,tracks[1]], 1)[1]!.strip.bleed).toHaveLength(0);
  });

  it('delays the spill, never the direct path, and rejects invalid parameters', () => {
    const [mic] = planRecordingMics([track('vocal', 400), track('guitar', 600)], 1);
    const strip = { ...mic!.strip, bands: [], compressionDb: 0, warmth: 0, angle: 0 };
    const run = (bleed: typeof strip.bleed) => {
      const channels = [new Float32Array(2000), new Float32Array(2000)];
      channels.forEach(x => { x[0] = 0.3; });
      createRecordingStrip(sampleRate, 2, 2000, { ...strip, bleed })({ sampleRate, channels });
      return channels[0];
    };
    const direct = run([]), both = run(strip.bleed);
    const first = Math.round(strip.bleed[0].delayMs / 1000 * sampleRate);
    expect(direct[0]).toBeGreaterThan(0.29);
    expect(direct.subarray(0, first)).toEqual(both.subarray(0, first));
    expect(direct[first]).not.toBe(both[first]);
    expect(() => run([{ gain: Infinity, delayMs: 2, pan: 0 }])).toThrow();
    expect(() => planRecordingMics([], -1)).toThrow();
  });

  it('keeps sample alignment and peak protection across uneven stem chunks and excludes muted sources', async () => {
    const tracks = [track('vocal', 440), track('guitar', 260), track('drums', 780), track('bass', 101)];
    const original = tracks.map(t => t.audio.channels[0].slice());
    const mix = async (blockFrames: number, list = tracks) => {
      const channels = [new Float32Array(sampleRate), new Float32Array(sampleRate)];
      let at = 0;
      const result = await renderFileStems(list.map(({ descriptor, audio }) => ({
        descriptor, async *open() {
          for (let n = 0; n < sampleRate; n += blockFrames)
            yield { sampleRate, channels: [audio.channels[0].subarray(n, n + blockFrames)] };
        },
      })), { blockFrames, mode: 'stems', autoBalance: false, recording: 0.75,
        async write(chunk) {
          chunk.channels.forEach((c, i) => channels[i].set(c, at)); at += chunk.channels[0].length;
        } });
      expect(result.analysis.clippedSamples).toBe(0);
      expect(result.analysis.truePeakDbtp!).toBeLessThanOrEqual(-2.999);
      expect(result.report.tracks[0].microphone?.strip.bleed).toHaveLength(2);
      return channels;
    };
    const baseline = await mix(123);
    const muted = track('keys', 2600, { muted: true });
    expect(await mix(2048, [...tracks, muted])).toEqual(baseline);
    expect(tracks.map(t => t.audio.channels[0])).toEqual(original);
  });

  it('preserves A and evaluates a measured RECORD candidate', () => {
    const source = perceptualFixture('balanced', 3), snapshot = structuredClone(source);
    const r = autoMixMaster(source, 'RECORD');
    expect(r.status).toBe('accepted');
    expect(r.attempts.at(-1)?.mix.stages.map(s=>s.kind)).toContain('recording');
    expect(recordingIsSafe(r.before, r.finalAfter!)).toBe(true);
    expect(recordingIsSafe(r.before, { ...r.finalAfter!, clippedSamples: 1 })).toBe(false);
    expect(recordingIsSafe(r.before, { ...r.finalAfter!, stereoCorrelation: -1 })).toBe(false);
    expect(source).toEqual(snapshot);
  });

  it.each([[true,true], [true,false], [false,true], [false,false]])('switches room=%s and mic=%s independently in both renderers', (recordRoom, recordMic) => {
    const live = { venue: 'arena', intensity: 'standard', recordRoom, recordMic } as const;
    const input = perceptualFixture('balanced', 3);
    const result = autoMixMaster(input, 'RECORD', { live });
    expect(result.status).toBe('accepted');
    for (const { mix } of result.attempts) {
      expect(mix.stages.some(s => s.kind === 'live')).toBe(recordRoom);
      expect(mix.stages.some(s => s.kind === 'recording')).toBe(recordMic);
      expect(!!mix.liveSelection).toBe(recordRoom);
    }
    const stream = createLongMix(result.before, 'RECORD', live, 1);
    expect(!!stream.space).toBe(recordRoom);
    expect(stream.recorded).toBe(recordMic);
    expect(stream.toneChanged).toBe(recordRoom || recordMic);
    const output = structuredClone(input);
    stream.processOwned(output);
    expect(output.channels[0].some((x, i) => x !== input.channels[0][i])).toBe(recordRoom || recordMic);
  });

  it('renders mono and stereo streams without resets between blocks', () => {
    for (const stereo of [true, false]) {
      const input = tone({ seconds: 1, sampleRate, stereo });
      function render(size: number) {
        const mix = createLongMix(analyzeAudio(input), 'RECORD', { venue:'arena', intensity:'standard' }, 1);
        const output: AudioData = structuredClone(input);
        for (let i=0;i<sampleRate;i+=size)
          mix.processOwned({ sampleRate, channels: output.channels.map(c=>c.subarray(i,i+size)) });
        return output;
      }
      const a = render(235);
      expect(a).toEqual(render(sampleRate));
      expect(a).not.toEqual(input);
    }
  });
});
