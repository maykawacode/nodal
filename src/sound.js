// Subtle zero-dependency Web Audio tiny bell synthesizer for Nodal's Spotlight tour.
// Maps item connectedness onto a warm D-major pentatonic scale (larger hubs sound
// slightly lower and warmer; smaller peripheral items sound lighter and higher).

export const BELL_PENTATONIC_HZ = [
  293.66, // D4  (largest hub — warmest, lowest)
  329.63, // E4
  369.99, // F#4
  440.00, // A4
  493.88, // B4
  587.33, // D5
  659.25, // E5
  739.99, // F#5
  880.00, // A5  (smallest peripheral item — lightest, highest)
];

/**
 * Map a node's importance metric within [minMetric, maxMetric] to a gentle
 * pentatonic bell pitch (higher connectedness -> lower, warmer bell).
 */
export function importanceToBellFreq(importance, minMetric, maxMetric) {
  const span = Math.max((maxMetric ?? 1) - (minMetric ?? 0), 1e-6);
  const rawT = ((importance ?? 0) - (minMetric ?? 0)) / span;
  const t = Math.max(0, Math.min(1, Number.isFinite(rawT) ? rawT : 0.5));
  const idx = Math.round((1 - t) * (BELL_PENTATONIC_HZ.length - 1));
  return BELL_PENTATONIC_HZ[idx];
}

export class SpotlightBell {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    return this.muted;
  }

  toggleMuted() {
    this.muted = !this.muted;
    return this.muted;
  }

  _ensureContext() {
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      this.ctx = new AudioCtx();
    } catch {
      this.ctx = null;
    }
    return this.ctx;
  }

  /**
   * Unlock / resume AudioContext inside a user gesture (click or keypress).
   */
  unlock() {
    const ctx = this._ensureContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  /**
   * Play a very subtle, soft bell chime for the currently spotlighted node.
   */
  ring(node, doc) {
    if (this.muted || !node || !doc) return;
    const ctx = this._ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const freq = importanceToBellFreq(node.importance, doc.minMetric, doc.maxMetric);

    // Gentle low-pass filter keeps the chime soft and warm (never sharp or metallic)
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.connect(ctx.destination);

    // Soft master envelope (peak gain ~0.042 — subtle studio whisper)
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.linearRampToValueAtTime(0.042, now + 0.012);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 0.68);
    master.connect(filter);

    // Fundamental pure sine tone
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, now);
    osc1.connect(master);

    // Quiet octave shimmer (short decay, celesta-like tiny bell overtone)
    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(0.0001, now);
    overtoneGain.gain.linearRampToValueAtTime(0.0085, now + 0.008);
    overtoneGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    overtoneGain.connect(filter);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2.0, now);
    osc2.connect(overtoneGain);

    osc1.onended = () => {
      try {
        osc1.disconnect();
        osc2.disconnect();
        master.disconnect();
        overtoneGain.disconnect();
        filter.disconnect();
      } catch {
        // Ignore already-disconnected nodes
      }
    };

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.72);
    osc2.stop(now + 0.28);
  }
}
