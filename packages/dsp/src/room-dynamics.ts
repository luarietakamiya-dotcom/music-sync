/** Linked, level-relative control for the two room microphones. The input
 * has already been filtered for the room send. No per-frame allocations. */
export function createRoomDynamics(sampleRate: number, rms: number) {
  const rate = (ms: number) => 1 - Math.exp(-1000 / (sampleRate * ms));
  const rise = rate(1.5), fall = rate(12), bodyRate = rate(38), phraseRate = rate(185);
  const close = rate(3), recover = rate(45), bloom = rate(28);
  const floor = Math.max(1e-9, rms * 0.10);
  let fast = 0, body = 0, phrase = 0, early = 1, late = 1;
  return {
    follow(left: number, right: number, focus: number) {
      const level = Math.max(Math.abs(left), Math.abs(right));
      fast += (level > fast ? rise : fall) * (level - fast);
      body += bodyRate * (level - body);
      phrase += phraseRate * (level - phrase);
      // A new note is loud relative to its immediate surroundings. A pause
      // requires recent energy, so silence alone never opens up the room.
      const onset = Math.min(1, Math.max(0, (fast - 1.85 * body) / (1.6 * body + floor)));
      const gap = Math.min(1, Math.max(0, (phrase - 1.1 * fast) / (phrase + floor)));
      const foreground = focus * body / (body + floor);
      const earlyTarget = (1 - 0.34 * foreground) * (1 - 0.57 * onset);
      const lateTarget = (1.5 - 0.50 * foreground + 1.05 * gap) * (1 - 0.78 * onset);
      early += (earlyTarget < early ? close : recover) * (earlyTarget - early);
      late += (lateTarget < late ? close : bloom) * (lateTarget - late);
    },
    get reflections() { return early; },
    get tail() { return late; },
  };
}
