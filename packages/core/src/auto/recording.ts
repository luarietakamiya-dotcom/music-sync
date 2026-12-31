import type { AnalysisResult } from '@music-sync/shared';
import type { RecordingStrip } from '@music-sync/dsp';
import type { StemTrackReport } from '../stems.js';
import type { AudioProblems } from './problem-detector.js';

// Original voicings, deliberately gentler than the response of a physical
// microphone on an untreated instrument. Coordinates are in metres.
const profiles = {
  vocal:        { name: '近接ボーカル', x: 0, y: 0, distance: 0.08, angle: 15, bands: [[115, -1.2], [340, -0.65], [3100, 1.9], [7600, -0.6]] },
  backing:      { name: 'コーラス用の遠めのマイク', x: 1, y: 1.4, distance: 0.55, angle: 35, bands: [[160, -1.4], [2900, -0.7], [6500, 0.5]] },
  guitar:       { name: 'アンプ近接', x: -1.8, y: 1.3, distance: 0.09, angle: 27, bands: [[130, -0.7], [730, 0.7], [3600, 1.6], [7800, -1.1]] },
  bass:         { name: 'ベースのライン＋アンプ', x: -1, y: 2.3, distance: 0.22, angle: 12, bands: [[85, 0.9], [280, -0.95], [950, 1.3]] },
  drums:        { name: 'ドラムの近接＋頭上マイク', x: 0, y: 3.2, distance: 0.3, angle: 10, bands: [[75, 1.1], [320, -1.2], [4000, 1.25], [9200, 0.45]] },
  keys:         { name: '鍵盤のステレオ収録', x: 2, y: 1.8, distance: 0.6, angle: 20, bands: [[220, -0.8], [2150, 0.75], [6800, 0.8]] },
  instrumental: { name: '伴奏のステレオ収録', x: -0.2, y: 2, distance: 1.2, angle: 25, bands: [[290, -0.75], [2450, -0.5], [5200, 0.65]] },
  other:        { name: '室内マイク', x: 0.5, y: 1.7, distance: 1, angle: 25, bands: [[300, -0.55], [3900, 0.65]] },
};

function bands(sr: number, values: number[][], strength: number) {
  return values.filter(([hz]) => hz <= sr * 0.44).map(([hz, db]) => ({ hz, gainDb: db * strength, q: 0.85 }));
}

export function planRecordingBus(input: AnalysisResult, strength: number, problems?: AudioProblems): RecordingStrip {
  if (!Number.isFinite(strength) || strength <= 0 || strength > 1) throw new Error('仮想収録の強さが範囲外です。');
  const low = problems?.bassExcess ? -0.85 : 0.75;
  const presence = problems?.harsh ? -0.8 : problems?.presenceDeficit ? 1.6 : 1.05;
  return {
    bands: bands(input.sampleRate, [[72, low], [315, problems?.muddy ? -1.45 : -0.8], [2250, 0.55], [5000, presence]], strength),
    rms: Math.max(1e-8, 10 ** ((input.rmsDbfs ?? -90) / 20)),
    compressionDb: (input.crestFactorDb ?? 0) < 8 || problems?.dense ? 0 : 1.35 * strength,
    warmth: 0.17 * strength, distanceM: 0.65, angle: 18, bleed: [],
  };
}

export function planRecordingMics(tracks: StemTrackReport[], strength: number) {
  if (!Number.isFinite(strength) || strength <= 0 || strength > 1) throw new Error('仮想収録の強さが範囲外です。');
  const seats = tracks.map(({ descriptor: d, analysis: a }) => {
    if (d.muted || a.rmsDbfs === null || a.rmsDbfs < -85) return;
    const role = d.role === 'vocal' && d.vocalRole === 'backing' ? 'backing' : d.role;
    const profile = profiles[role];
    const pan = d.pan || profile.x / 4;
    return { ...profile, pan, role, x: d.pan ? 2.4 * d.pan : profile.x,
      safe: (a.stereoCorrelation ?? 1) >= 0.2 && (a.sideEnergyPercent ?? 0) < 38 && Math.abs(d.pan) < 0.6 };
  });
  return seats.map((seat, i) => {
    if (!seat) return;
    const { analysis: a, descriptor: d } = tracks[i];
    const strip: RecordingStrip = {
      bands: bands(a.sampleRate, seat.bands, strength),
      rms: Math.max(1e-8, 10 ** ((a.rmsDbfs! + d.gainDb) / 20)),
      compressionDb: (a.crestFactorDb ?? 0) > 9 ? strength * (seat.role === 'vocal' ? 1.5 : 0.75) : 0,
      warmth: (seat.role === 'bass' || seat.role === 'guitar' ? 0.24 : 0.11) * strength,
      distanceM: seat.distance, angle: seat.angle, bleed: [],
    };
    if (seat.role === 'bass') strip.lineMix = 0.48;
    if (seat.safe && seat.role === 'drums') strip.overhead = 0.11 * strength;
    if (seat.safe && seat.role !== 'bass') {
      const neighbors = seats.flatMap((mic, j) => {
        if (!mic?.safe || i === j || mic.role === 'bass') return [];
        const distance = Math.max(0.55, Math.hypot(seat.x - mic.x, seat.y - mic.y));
        const pickup = 0.5 + 0.5 * Math.cos(mic.angle * Math.PI / 180);
        return [{ delayMs: distance * 1000 / 343, gain: 0.078 * pickup / (1 + distance * 0.65), pan: mic.pan }];
      }).sort((a, b) => a.delayMs - b.delayMs).slice(0, 4);
      const scale = strength * Math.min(1, 0.10 / Math.max(1e-8, neighbors.reduce((n, t) => n + t.gain, 0)));
      strip.bleed = neighbors.map(t => ({ ...t, gain: t.gain * scale }));
    }
    return { name: seat.role === 'drums' && !strip.overhead ? 'ドラム近接' : seat.name, strip };
  });
}

/** Check the whole chain against the actual listening reference, including
 * stem re-rendering and all post-master options. */
export function recordingIsSafe(a: AnalysisResult, b: AnalysisResult) {
  return a.frames === b.frames && a.sampleRate === b.sampleRate && a.channels === b.channels &&
    b.clippedSamples === 0 && (b.truePeakDbtp ?? Infinity) <= -0.9999 &&
    a.rmsDbfs !== null && b.rmsDbfs !== null && b.rmsDbfs - a.rmsDbfs <= 6.5 && b.rmsDbfs - a.rmsDbfs >= -12.5 &&
    a.integratedLufs !== null && b.integratedLufs !== null && b.integratedLufs - a.integratedLufs <= 6.5 &&
    b.integratedLufs - a.integratedLufs >= -12.5 &&
    a.crestFactorDb !== null && b.crestFactorDb !== null && b.crestFactorDb >= a.crestFactorDb - 1.5 &&
    Math.abs((b.sideEnergyPercent ?? 0) - (a.sideEnergyPercent ?? 0)) <= 6 &&
    (a.stereoCorrelation === null || (b.stereoCorrelation ?? -2) >= a.stereoCorrelation - 0.1) &&
    b.dcOffset.every((v, c) => Math.abs(v) <= Math.max(0.003, Math.abs(a.dcOffset[c]) + 0.001));
}
