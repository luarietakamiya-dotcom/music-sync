import type { AudioData } from '@music-sync/shared';
import type { VenueParameters } from './live-venue.js';
import { createRoomDynamics } from './room-dynamics.js';

// Arrival times in ms after the direct-to-room gap, for two listening positions.
// Alternate near-wall and cross-room paths so a panned source excites both ears.
const arrivals = [
  [0, 3.7, 7.3, 12.7, 18.1, 25.3, 32.1],
  [1.6, 2.9, 9.1, 11.3, 20.7, 22.9, 34.7],
];
const gains = [0.34, 0.28, 0.23, 0.19, 0.15, 0.12, 0.09];

function roomSend(sr: number, cutoff: number) {
  const hp = 1 - Math.exp(-2 * Math.PI * cutoff / sr);
  const lp = 1 - Math.exp(-2 * Math.PI * Math.min(7600, sr * 0.4) / sr);
  let low = 0, secondLow = 0, air = 0;
  return (sample: number) => {
    low += hp * (sample - low);
    const upper = sample - low;
    secondLow += hp * (upper - secondLow);
    air += lp * (upper - secondLow - air);
    return air;
  };
}

/** A direct pair plus two virtual room microphones. Only the room signal is
 * filtered, delayed and ducked. No detection of individual instruments is assumed.
 */
export function createSessionRoom(sr: number, totalFrames: number, levels: number[], p: VenueParameters,
  tails: ((input: number) => number)[]): (chunk: AudioData) => void {
  const delay = Math.round(sr * p.preDelayMs / 1000);
  const size = delay + Math.ceil(sr * 0.035) + 1;
  const left = new Float32Array(size), right = new Float32Array(size);
  const sendL = roomSend(sr, p.highpassHz), sendR = roomSend(sr, p.highpassHz);
  const rms = Math.max(1e-8, Math.sqrt(levels.reduce((sum, v) => sum + v * v, 0) / levels.length));
  const dynamics = p.motion ? createRoomDynamics(sr, rms) : undefined;
  const attack = 1 - Math.exp(-1 / (sr * 0.0025));
  const release = 1 - Math.exp(-1 / (sr * 0.062));
  const body = 1 - Math.exp(-1 / (sr * 0.038));
  let position = 0, frame = 0, fast = 0, slow = 0, center = 0, sides = 0;
  const microphones = tails.map((tail, c) => {
    const near = c ? right : left, far = c ? left : right;
    const offsets = arrivals[c].map(ms => size - delay - Math.round(ms * sr / 1000));
    return (earlyGain: number, tailGain: number) => {
      let early = 0;
      for (let j = 0; j < offsets.length; j++) {
        const ring = j % 2 ? far : near;
        early += gains[j] * ring[(position + offsets[j]) % size];
      }
      const start = (position + size - delay) % size;
      const field = tail(0.78 * near[start] + 0.22 * far[start]);
      return earlyGain * early + tailGain * field;
    };
  });
  return chunk => {
    const [l, r] = chunk.channels;
    for (let i = 0; i < l.length; i++) {
      const dl = l[i], dr = r ? r[i] : dl;
      const level = Math.max(Math.abs(dl), Math.abs(dr));
      fast += (level > fast ? attack : release) * (level - fast);
      slow += body * (level - slow);
      const a = sendL(dl), b = sendR(dr);
      center += body * (Math.abs(a + b) - center);
      sides += body * (Math.abs(a - b) - sides);
      // Keep centered phrases close. Off-center energy can reach the opposite
      // wall, while an onset suppresses both returns with the same envelope.
      const focus = center / (center + sides + rms * 0.05);
      dynamics?.follow(a, b, focus);
      const mid = (a + b) * 0.5 * (1 - 0.22 * focus);
      const side = (a - b) * 0.5;
      left[position] = mid + side;
      right[position] = mid - side;
      const onset = Math.max(0, fast - slow * 1.65);
      const duck = 1 / (1 + 0.22 * slow / rms + 0.5 * onset / (slow + rms));
      const fade = Math.min(1, (totalFrames - 1 - frame) / (sr * 0.08));
      const amount = p.wet * duck * fade;
      const earlyGain = dynamics?.reflections ?? 1;
      const tailGain = 0.56 * (dynamics?.tail ?? 1);
      l[i] = dl + amount * microphones[0](earlyGain, tailGain);
      if (r) r[i] = dr + amount * microphones[1](earlyGain, tailGain);
      position = (position + 1) % size;
      frame++;
    }
  };
}
