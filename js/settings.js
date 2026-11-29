/**
 * Settings shared between the ride page and the diagnostics page (localStorage).
 *
 * resistanceEncoding: how "Set Target Resistance Level" (0x04) is encoded, see
 * encodeResistanceLevel() in ble/ftms.js. It is chosen and tested on the diagnostics
 * page and used by the ride page.
 */
const KEY = 'bike-settings-v1';

// Speed Race X: SINT16 × 10 works for all levels 1–32 (UINT8 × 10 only up to 25).
const DEFAULTS = Object.freeze({
  resistanceEncoding: { format: 'sint16', scale: 'x10' },
});

const FORMATS = ['uint8', 'sint16'];
const SCALES = ['x10', 'raw'];

function readAll() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function loadResistanceEncoding() {
  const stored = readAll().resistanceEncoding ?? {};
  return {
    format: FORMATS.includes(stored.format) ? stored.format : DEFAULTS.resistanceEncoding.format,
    scale: SCALES.includes(stored.scale) ? stored.scale : DEFAULTS.resistanceEncoding.scale,
  };
}

export function saveResistanceEncoding({ format, scale }) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), resistanceEncoding: { format, scale } }));
  } catch {
    // Storage blocked (private mode): the setting only lasts for this page view.
  }
}
