import { LIMITS, type AudioData } from '@music-sync/shared';
import { createBiquad } from './index.js';
import { peakingCoefficients } from './processing.js';

export interface RecordingStrip {
  bands: { hz: number; gainDb: number; q: number }[];
  rms: number;
  compressionDb: number;
  warmth: number;
  distanceM: number;
  angle: number;
  lineMix?: number;
  overhead?: number;
  bleed: { delayMs: number; gain: number; pan: number }[];
}

const within = (n: number, lo: number, hi: number) => Number.isFinite(n) && n >= lo && n <= hi;

/** Stateful virtual microphone and bus strip. The owner supplies writable
 * blocks. Recreate once per render pass, never at a block boundary. */
export function createRecordingStrip(sr: number, channels: number, frames: number, p: RecordingStrip) {
  if (!Number.isInteger(sr) || !within(sr, LIMITS.minSampleRate, LIMITS.maxSampleRate) ||
      !Number.isSafeInteger(frames) || frames < 1 || (channels !== 1 && channels !== 2) ||
      !within(p.rms, 1e-8, 64) || !within(p.compressionDb, 0, 2) || !within(p.warmth, 0, 0.4) ||
      !within(p.distanceM, 0.01, 4) || !within(p.angle, 0, 90) ||
      !within(p.lineMix ?? 0, 0, 1) || !within(p.overhead ?? 0, 0, 0.15) ||
      !Array.isArray(p.bands) || p.bands.length > 5 || p.bands.some(b => !within(b.hz, 20, sr * 0.44) ||
        !within(b.q, 0.25, 4) || !within(b.gainDb, -3, 3)) ||
      !Array.isArray(p.bleed) || p.bleed.length > 4 || p.bleed.some(t => !within(t.delayMs, 1, 25) ||
        !within(t.gain, 0, 0.08) || !within(t.pan, -1, 1)) || p.bleed.reduce((n, t) => n + t.gain, 0) > 0.12)
    throw new Error('仮想マイクの設定が範囲外です。');
  const alpha = (hz: number) => 1 - Math.exp(-2 * Math.PI * hz / sr);
  const offAxis = Math.sin(p.angle * Math.PI / 180) ** 2;
  const darken = Math.min(0.38, 0.32 * offAxis + 0.05 * p.distanceM);
  const air = alpha(Math.min(6800, sr * 0.4));
  const inputs = Array.from({ length: channels }, () => {
    const filters = p.bands.map(b => createBiquad(peakingCoefficients(sr, b.hz, b.gainDb, b.q)));
    let low = 0;
    return (x: number) => {
      for (const f of filters) x = f(x);
      low += air * (x - low);
      return x + darken * (low - x);
    };
  });
  const taps = p.bleed.map(t => ({
    lag: Math.round(t.delayMs * sr / 1000), l: t.gain * Math.sqrt(1 - t.pan), r: t.gain * Math.sqrt(1 + t.pan),
  }));
  const ring = new Float32Array(1 + Math.max(0, ...taps.map(t => t.lag)));
  const hp = alpha(230), lp = alpha(Math.min(sr * 0.38, 4100));
  const lineMix = p.lineMix ?? 0;
  // An elevated pair adds a delayed, bass-light image of the whole kit.
  const overhead = p.overhead ? [1.16, 1.39].map(metres => {
    const history = new Float32Array(Math.round(metres * sr / 343));
    let at = 0, low = 0;
    return (x: number) => {
      low += hp * (x - low);
      const result = history[at];
      history[at] = x - low;
      at = (at + 1) % history.length;
      return result;
    };
  }) : undefined;
  const rate = (ms: number) => 1 - Math.exp(-1000 / (sr * ms));
  const average = rate(12), attack = rate(9), release = rate(115);
  const drive = Math.min(4, 0.41 / p.rms);
  // A parallel soft curve, kept small to preserve consonants and drum attacks.
  const color = (x: number) => x + p.warmth * (Math.tanh(x * drive) / drive - x);
  let position = 0, frame = 0, bass = 0, mid = 0, power = 0, gain = 1;
  return (block: AudioData) => {
    const [l, r] = block.channels;
    if (block.sampleRate !== sr || block.channels.length !== channels || (r && r.length !== l.length) ||
        frame + l.length > frames) throw new Error('仮想収録中に音声形式が変わりました。');
    for (let i = 0; i < l.length; i++, frame++) {
      const a = inputs[0](l[i]), b = r ? inputs[1](r[i]) : a;
      if (p.compressionDb) {
        power += average * ((a * a + b * b) * 0.5 - power);
        const over = 10 * Math.log10(Math.max(1e-12, power / (p.rms * p.rms))) - 2;
        const knee = over <= -3 ? 0 : over >= 3 ? over : (over + 3) ** 2 / 12;
        const target = 10 ** (-Math.min(p.compressionDb, 0.4 * knee) / 20);
        gain += (target < gain ? attack : release) * (target - gain);
      }
      let left = color(a * gain), right = color(b * gain);
      if (lineMix) {
        left += lineMix * (l[i] - left);
        right += lineMix * ((r ? r[i] : l[i]) - right);
      }
      if (overhead) {
        const send = p.overhead! * Math.min(1, (frames - frame - 1) / (sr * 0.012));
        left += send * overhead[0](a);
        right += send * overhead[1](b);
      }
      if (taps.length) {
        // A source reaches the other open microphones once. Never feed a
        // microphone's output back into another one.
        const direct = (a + b) / 2;
        bass += hp * (direct - bass);
        mid += lp * (direct - bass - mid);
        ring[position] = mid;
        const fade = Math.min(1, (frames - frame - 1) / (sr * 0.012));
        for (const t of taps) {
          const sample = ring[(position + ring.length - t.lag) % ring.length] * fade;
          left += t.l * sample;
          right += t.r * sample;
        }
        position = (position + 1) % ring.length;
      }
      l[i] = left;
      if (r) r[i] = right;
    }
  };
}
