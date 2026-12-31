import type { StemStageParameters } from '@music-sync/dsp';
import type { StemTrackReport } from './stems.js';

// Shorter first reflections and a stronger return move a source further back.
// Bass stays at its original position. The listener faces the band.
const positions = {
  vocal: { firstMs: 19, amount: 0.055, direction: 0 },
  backing: { firstMs: 8, amount: 0.25, direction: 0 },
  guitar: { firstMs: 12, amount: 0.18, direction: -0.12 },
  keys: { firstMs: 10, amount: 0.20, direction: 0.12 },
  drums: { firstMs: 7, amount: 0.22, direction: 0 },
  instrumental: { firstMs: 10, amount: 0.21, direction: 0 },
  other: { firstMs: 13, amount: 0.16, direction: 0 },
};

export function planStemStage({ descriptor, analysis }: StemTrackReport, doubled: boolean): StemStageParameters | undefined {
  const { role, vocalRole, muted, pan } = descriptor;
  const side = analysis.sideEnergyPercent ?? 0;
  if (muted || role === 'bass' || analysis.rmsDbfs === null || Math.abs(pan) >= 0.6 ||
      (analysis.stereoCorrelation ?? 1) < 0.2 || side >= 38) return;

  const seat = positions[role === 'vocal' && vocalRole === 'backing' ? 'backing' : role];
  // Explicit panning takes precedence over the automatic seating. Avoid
  // doubling the width of a guitar that already has a simulated second player.
  const scale = (1 - side / 45) * (1 - Math.abs(pan)) * (doubled ? 0.6 : 1);
  return {
    firstMs: seat.firstMs,
    amount: seat.amount * scale,
    direction: pan === 0 ? seat.direction * scale : 0,
  };
}
