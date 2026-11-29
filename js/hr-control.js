/**
 * Heart-rate control: adjusts the resistance level so the heart rate stays in a zone.
 *
 * Pure logic without DOM or Bluetooth. The page calls addSample() with the current heart
 * rate once per second and tick() to get a decision; it applies the level itself.
 *
 * Why it is slow on purpose: the heart rate follows a load change only after 30–90 s.
 * A fast controller would overshoot and oscillate. So it
 *   - starts at START_LEVEL and waits START_HOLD_S before the first adjustment,
 *   - changes only one level at a time and then waits (longer after raising: the heart
 *     rate rises more slowly than it falls),
 *   - uses the heart rate averaged over SMOOTH_S (the wrist sensor has outliers),
 *   - does not raise while the heart rate is already rising, and does not lower while
 *     it is already falling,
 *   - lowers by two levels at once when the heart rate is far above the zone.
 *
 * Speed Race X: the watts per level grow roughly proportionally (levels 1–6 about
 * 10–15 W per level, 7–10 about 15–20 W), so one level has a similar effect on the
 * heart rate at every load. Level 5 is about 100 W.
 */

export const HR_ZONES = Object.freeze([
  { low: 100, high: 110 },
  { low: 110, high: 120 },
  { low: 120, high: 130 },
  { low: 130, high: 140 },
  { low: 140, high: 150 },
  { low: 150, high: 160 },
  { low: 160, high: 170 },
]);

export const START_LEVEL = 5;
/** Upper limit for automatic control, well below the bike's 32 levels. */
export const MAX_AUTO_LEVEL = 20;

const START_HOLD_S = 90;
const HOLD_AFTER_RAISE_S = 60;
const HOLD_AFTER_LOWER_S = 40;
const HOLD_AFTER_MANUAL_S = 60;
const SMOOTH_S = 15;
/** bpm/min: a trend beyond this counts as rising or falling. */
const TREND_THRESHOLD = 3;
/** Above high + this margin the level drops by two at once. */
const FAR_ABOVE_BPM = 10;
const NO_DATA_S = 5;

export class HeartRateController {
  #samples = [];
  #holdUntil = 0;
  #lastCadenceAt = 0;

  constructor({ minLevel = 1, maxLevel = MAX_AUTO_LEVEL } = {}) {
    this.zone = null;
    this.minLevel = minLevel;
    this.maxLevel = maxLevel;
  }

  get active() {
    return this.zone !== null;
  }

  setLimits(minLevel, maxLevel) {
    this.minLevel = minLevel;
    this.maxLevel = Math.min(maxLevel, MAX_AUTO_LEVEL);
  }

  /**
   * Switch the zone. Turning control on from "off" starts at START_LEVEL; changing the
   * zone while active keeps the current level.
   * @returns {number|null} level to set now, or null
   */
  setZone(zone, nowS) {
    const wasActive = this.active;
    this.zone = zone;
    if (!zone) return null;
    if (wasActive) {
      this.#holdUntil = Math.max(this.#holdUntil, nowS + HOLD_AFTER_LOWER_S);
      return null;
    }
    this.#holdUntil = nowS + START_HOLD_S;
    return this.#clamp(START_LEVEL);
  }

  /** The rider changed the level by hand: respect it for a while. */
  manualChange(nowS) {
    if (this.active) this.#holdUntil = Math.max(this.#holdUntil, nowS + HOLD_AFTER_MANUAL_S);
  }

  /** Heart rate sample in bpm, about once per second. */
  addSample(nowS, bpm) {
    this.#samples.push({ t: nowS, bpm });
    while (this.#samples.length && this.#samples[0].t < nowS - 60) this.#samples.shift();
  }

  /** Smoothed heart rate or null without recent data. */
  smoothed(nowS) {
    return mean(this.#samples.filter((s) => s.t > nowS - SMOOTH_S));
  }

  /** bpm per minute, comparing the last 10 s with the 10 s before. */
  trend(nowS) {
    const recent = mean(this.#samples.filter((s) => s.t > nowS - 10));
    const before = mean(this.#samples.filter((s) => s.t > nowS - 20 && s.t <= nowS - 10));
    return recent === null || before === null ? 0 : (recent - before) * 6;
  }

  /**
   * Decide once per second.
   * @param {{nowS: number, level: number|null, cadence: number|null, busy: boolean}} input
   *   level: level reported by the bike; busy: a resistance command is still running
   * @returns {{status: string, state: string, level?: number, holdS?: number}}
   *   state: 'off' | 'paused' | 'hold' | 'in' | 'below' | 'above'; level set when a
   *   change is due
   */
  tick({ nowS, level, cadence, busy }) {
    if (!this.active) return { state: 'off', status: 'Pulsbereich wählen' };

    if (cadence > 0) this.#lastCadenceAt = nowS;
    const lastSample = this.#samples.at(-1);
    if (!lastSample || nowS - lastSample.t > NO_DATA_S) return { state: 'paused', status: 'Pausiert: kein Puls' };
    if (nowS - this.#lastCadenceAt > NO_DATA_S) return { state: 'paused', status: 'Pausiert: nicht am Treten' };
    if (level === null || busy) return { state: 'hold', status: 'Warte auf Bike …' };

    const hr = this.smoothed(nowS);
    const trend = this.trend(nowS);
    const { low, high } = this.zone;
    const position = hr < low ? 'below' : hr > high ? 'above' : 'in';

    // Safety first, even during the start phase.
    if (hr > high + FAR_ABOVE_BPM && level > this.minLevel) {
      return this.#change(nowS, level - 2, HOLD_AFTER_LOWER_S, 'above', 'Puls deutlich zu hoch');
    }

    const holdS = Math.ceil(this.#holdUntil - nowS);
    if (holdS > 0) {
      const text = { in: 'Puls im Bereich', below: 'Puls zu tief', above: 'Puls zu hoch' }[position];
      return { state: position, status: `${text} · Prüfung in ${holdS} s`, holdS };
    }

    if (position === 'below' && trend < TREND_THRESHOLD && level < this.maxLevel) {
      return this.#change(nowS, level + 1, HOLD_AFTER_RAISE_S, position, 'Puls zu tief');
    }
    if (position === 'above' && trend > -TREND_THRESHOLD && level > this.minLevel) {
      return this.#change(nowS, level - 1, HOLD_AFTER_LOWER_S, position, 'Puls zu hoch');
    }

    if (position === 'below') {
      return { state: position, status: level >= this.maxLevel ? `Puls zu tief · Höchststufe ${this.maxLevel} erreicht` : 'Puls zu tief · steigt bereits' };
    }
    if (position === 'above') {
      return { state: position, status: level <= this.minLevel ? 'Puls zu hoch · tiefste Stufe erreicht' : 'Puls zu hoch · sinkt bereits' };
    }
    return { state: 'in', status: 'Puls im Bereich' };
  }

  #change(nowS, target, holdS, state, text) {
    const level = this.#clamp(target);
    this.#holdUntil = nowS + holdS;
    return { state, level, status: `${text} → Stufe ${level}` };
  }

  #clamp(level) {
    return Math.min(this.maxLevel, Math.max(this.minLevel, level));
  }
}

function mean(samples) {
  if (!samples.length) return null;
  return samples.reduce((sum, s) => sum + s.bpm, 0) / samples.length;
}
