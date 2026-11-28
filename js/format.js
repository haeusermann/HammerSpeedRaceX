/**
 * Display formatting with Swiss conventions (de-CH): decimal point, apostrophe
 * as thousands separator, 24-hour clock.
 */

const numberFormats = new Map();

/** Format a number with a fixed number of decimals, e.g. 1234.5 → "1’234.5". */
export function formatNumber(value, decimals = 0) {
  let fmt = numberFormats.get(decimals);
  if (!fmt) {
    fmt = new Intl.NumberFormat('de-CH', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    numberFormats.set(decimals, fmt);
  }
  return fmt.format(value);
}

/** Wall-clock time with milliseconds, e.g. "14:03:27.512". */
export function formatClock(dateLike) {
  const d = new Date(dateLike);
  const hms = d.toLocaleTimeString('de-CH', { hour12: false });
  return `${hms}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

/** Seconds as "m:ss" or "h:mm:ss". */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Number of decimals needed to show a step value like 0.1 or 1. */
export function decimalsFor(step) {
  const text = String(step);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}
