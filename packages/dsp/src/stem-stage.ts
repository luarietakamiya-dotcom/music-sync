import { LIMITS, type AudioData } from '@music-sync/shared';

export interface StemStageParameters {
  firstMs: number;
  amount: number;
  /** Negative to the listener's left, positive to the right. */
  direction: number;
}

/** One stream per source. Direct sound remains sample-aligned. Only a filtered
 * copy of the centre is sent to the side walls, back wall and ceiling.
 */
export function createStemStage(sampleRate: number, frames: number, settings: StemStageParameters) {
  const { firstMs, amount, direction } = settings;
  if (!Number.isInteger(sampleRate) || sampleRate < LIMITS.minSampleRate || sampleRate > LIMITS.maxSampleRate ||
      !Number.isSafeInteger(frames) || frames < 1 || !Number.isFinite(firstMs) || firstMs < 5 || firstMs > 25 ||
      !Number.isFinite(amount) || amount < 0 || amount > 0.3 || !Number.isFinite(direction) || Math.abs(direction) > 0.15)
    throw new Error('STEMの空間設定が範囲外です。');

  const delay = (extraMs: number) => Math.round((firstMs + extraMs) * sampleRate / 1000);
  const leftTaps = [delay(0), delay(7.3), delay(14.7), delay(24.1)];
  const rightTaps = [delay(1.4), delay(5.8), delay(17.9), delay(21.7)];
  const history = new Float32Array(leftTaps[3] + 1);
  const highpass = 1 - Math.exp(-2 * Math.PI * 210 / sampleRate);
  const lowpass = 1 - Math.exp(-2 * Math.PI * Math.min(5800, sampleRate * 0.4) / sampleRate);
  const fadeFrames = Math.round(sampleRate * 0.015);
  // On a sustained pitched note the two wall returns can otherwise pull a
  // deliberately seated player to the opposite side at certain frequencies.
  const returnWidth = direction === 0 ? 1 : 0.25;
  let position = 0, offset = 0, low = 0, secondLow = 0, filtered = 0;

  function tap(lag: number) {
    return history[position >= lag ? position - lag : position - lag + history.length];
  }
  function reflection(taps: number[]) {
    return 0.62 * tap(taps[0]) + 0.44 * tap(taps[1]) - 0.34 * tap(taps[2]) + 0.26 * tap(taps[3]);
  }
  return (audio: AudioData) => {
    const [left, right] = audio.channels;
    if (audio.sampleRate !== sampleRate || audio.channels.length !== 2 || left.length !== right.length ||
        left.length + offset > frames) throw new Error('STEMの空間処理中に音声形式が変わりました。');
    for (let i = 0; i < left.length; i++, offset++) {
      const mid = (left[i] + right[i]) * 0.5;
      low += highpass * (mid - low);
      const upper = mid - low;
      secondLow += highpass * (upper - secondLow);
      filtered += lowpass * (upper - secondLow - filtered);
      history[position] = filtered;
      // Pan only above the bass range. The direct placement cancels in mono.
      const fade = Math.min(1, (frames - 1 - offset) / fadeFrames);
      const wallL = amount * reflection(leftTaps);
      const wallR = amount * reflection(rightTaps);
      const common = (wallL + wallR) * 0.5;
      const side = direction * filtered + (wallR - wallL) * 0.5 * returnWidth;
      left[i] += fade * (common - side);
      right[i] += fade * (common + side);
      if (++position === history.length) position = 0;
    }
  };
}
