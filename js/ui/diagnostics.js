/**
 * Diagnostics page: wires the BLE modules to the DOM.
 * No Bluetooth logic lives here; this file only listens to module events and calls
 * their public methods.
 */
import { log } from '../log.js';
import { STATE, errorText } from '../ble/ble-device.js';
import { FtmsBike, encodeResistanceLevel, resistanceLimits } from '../ble/ftms.js';
import { HeartRateMonitor } from '../ble/heart-rate.js';
import { INDOOR_BIKE_FIELD_ORDER, TARGET_FEATURE, hasTargetFeature } from '../ble/ftms-parse.js';
import { parseHex, toHex } from '../ble/byte-reader.js';
import { checkSupport } from '../support.js';
import { WakeLockController } from '../wake-lock.js';
import { ResistanceChart } from './resistance-chart.js';
import { decimalsFor, formatClock, formatNumber } from '../format.js';
import { loadResistanceEncoding, saveResistanceEncoding } from '../settings.js';

const APP_VERSION = '0.1.0';

const ONE_CONNECTION_HINT = 'Das Bike akzeptiert nur eine Verbindung gleichzeitig: Zwift, Kinomap und die Hammer-App schliessen (auch auf anderen Geräten) und erneut versuchen.';
const HR_HINT = 'Ist auf der Fenix «Herzfrequenz übertragen» aktiv?';

// ======================================================================================
// Small DOM helpers
// ======================================================================================

const $ = (id) => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Element #${id} fehlt`);
  return node;
};

/** Create an element. Text always goes through textContent (device names are untrusted). */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) if (child !== null && child !== undefined) node.append(child);
  return node;
}

/** Coalesce DOM updates to one per animation frame. */
const scheduled = new Set();
function schedule(fn) {
  if (scheduled.has(fn)) return;
  scheduled.add(fn);
  requestAnimationFrame(() => { scheduled.delete(fn); fn(); });
}

function showMessage(id, text) {
  const node = $(id);
  node.hidden = !text;
  node.textContent = text ?? '';
}

function fillKv(dl, pairs) {
  dl.replaceChildren(...pairs.filter(([, v]) => v !== undefined && v !== null && v !== '')
    .flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: String(v) })]));
}

const STATE_TEXT = {
  [STATE.DISCONNECTED]: 'getrennt',
  [STATE.CONNECTING]: 'verbinde …',
  [STATE.CONNECTED]: 'verbunden',
  [STATE.RECONNECTING]: 'neu verbinden …',
};

function renderPill(pill, prefix, detail) {
  pill.dataset.state = detail.state;
  pill.textContent = detail.state === STATE.RECONNECTING && detail.attempt
    ? `${prefix}: neu verbinden (Versuch ${detail.attempt})`
    : `${prefix}: ${STATE_TEXT[detail.state]}`;
}

// ======================================================================================
// Instances
// ======================================================================================

const bike = new FtmsBike({ log });
const hr = new HeartRateMonitor({ log });
const wakeLock = new WakeLockController();
const chart = new ResistanceChart($('res-chart'));
let bluetoothUsable = false;

// ======================================================================================
// Browser support
// ======================================================================================

async function initSupport() {
  const support = await checkSupport();
  bluetoothUsable = support.ok;
  const banner = $('support-banner');
  banner.hidden = support.problems.length === 0;
  banner.replaceChildren(...support.problems.map((p) => el('p', { class: p.level, text: p.text })));
  for (const p of support.problems) log.add({ level: p.level === 'error' ? 'error' : 'warn', device: 'app', text: p.text });
  $('bike-connect').disabled = !bluetoothUsable || bike.state !== STATE.DISCONNECTED;
  $('hr-connect').disabled = !bluetoothUsable || hr.state !== STATE.DISCONNECTED;
  if (!wakeLock.supported) $('wake-lock-toggle').disabled = true;
}

// ======================================================================================
// Connecting
// ======================================================================================

/** Handle requestDevice() errors. Cancelling the chooser is not an error. */
function handleRequestError(tag, messageId, error) {
  if (error.name === 'NotFoundError') {
    log.add({ device: tag, text: `Geräteauswahl abgebrochen oder kein Gerät gefunden (${error.message})` });
    return;
  }
  const text = error.name === 'SecurityError'
    ? 'Bluetooth-Zugriff verweigert. Die Auswahl muss direkt durch einen Fingertipp ausgelöst werden, und die Seite braucht HTTPS oder localhost.'
    : `Geräteauswahl fehlgeschlagen: ${errorText(error)}`;
  showMessage(messageId, text);
  log.add({ level: 'error', device: tag, text: `requestDevice: ${errorText(error)}` });
}

$('bike-connect').addEventListener('click', async () => {
  showMessage('bike-error', null);
  try {
    // No await before this call: requestDevice() needs the user gesture.
    await bike.request({ acceptAllDevices: $('bike-accept-all').checked });
  } catch (error) {
    handleRequestError('bike', 'bike-error', error);
    return;
  }
  try {
    await bike.connect();
  } catch (error) {
    showMessage('bike-error', `Verbindung fehlgeschlagen (${errorText(error)}). ${ONE_CONNECTION_HINT}`);
  }
});

$('bike-disconnect').addEventListener('click', () => bike.disconnect());

$('hr-connect').addEventListener('click', async () => {
  showMessage('hr-error', null);
  try {
    await hr.request({ acceptAllDevices: $('hr-accept-all').checked });
  } catch (error) {
    handleRequestError('hr', 'hr-error', error);
    return;
  }
  try {
    await hr.connect();
  } catch (error) {
    showMessage('hr-error', `Verbindung fehlgeschlagen (${errorText(error)}). ${HR_HINT}`);
  }
});

$('hr-disconnect').addEventListener('click', () => hr.disconnect());

function syncBikeOptions() {
  bike.options.autoRequestControl = $('opt-auto-control').checked;
  bike.options.restoreResistance = $('opt-restore').checked;
}
$('opt-auto-control').addEventListener('change', syncBikeOptions);
$('opt-restore').addEventListener('change', syncBikeOptions);
syncBikeOptions();

// ======================================================================================
// Bike: status, info, features, ranges
// ======================================================================================

let previousBikeState = STATE.DISCONNECTED;

bike.addEventListener('status', (e) => {
  const detail = e.detail;
  renderPill($('bike-pill'), 'Bike', detail);
  $('bike-connect').disabled = !bluetoothUsable || detail.state !== STATE.DISCONNECTED;
  $('bike-disconnect').disabled = detail.state === STATE.DISCONNECTED;
  updateBikeControls();
  renderBikeInfo();

  if (detail.state === STATE.RECONNECTING && previousBikeState === STATE.CONNECTED) chart.addMarker('getrennt', 'warn');
  if (detail.state === STATE.CONNECTED && previousBikeState === STATE.RECONNECTING) chart.addMarker('neu verbunden');
  if (detail.gaveUp) showMessage('bike-error', `Neuverbindung aufgegeben. Bitte «Bike verbinden» erneut tippen. ${ONE_CONNECTION_HINT}`);
  if (detail.state === STATE.RECONNECTING) showMessage('bike-error', `Verbindung verloren, neuer Versuch läuft … ${ONE_CONNECTION_HINT}`);
  if (detail.state === STATE.CONNECTED) showMessage('bike-error', null);
  previousBikeState = detail.state;
});

bike.addEventListener('control', () => renderBikeInfo());

function renderBikeInfo() {
  const info = bike.deviceInfo ?? {};
  fillKv($('bike-info'), [
    ['Name', bike.name ?? (bike.device ? '(ohne Name)' : null)],
    ['ID', bike.device?.id],
    ...Object.entries(info),
    ['Steuerung', bike.state === STATE.CONNECTED ? (bike.controlGranted ? 'erteilt' : 'nicht erteilt') : null],
  ]);
}

bike.addEventListener('characteristics', (e) => {
  $('bike-chars').replaceChildren(...e.detail.map((c) => el('li', {},
    el('code', { text: c.short }), ` ${c.name} `, el('span', { class: 'muted', text: `[${c.properties.join(', ')}]` }))));
});

bike.addEventListener('features', (e) => {
  const f = e.detail;
  $('features-raw').textContent = `Roh: ${f.hex} · Datenfelder ${f.machineHex} · Zielwerte ${f.targetHex}${f.errors.length ? ` · ${f.errors.join('; ')}` : ''}`;
  const item = (x) => el('li', { class: x.supported ? 'yes' : 'no', title: `Bit ${x.bit}` },
    el('span', { class: 'mark', text: x.supported ? '✓' : '✗' }), ` ${x.label} `, el('span', { class: 'muted', text: `Bit ${x.bit}` }));
  $('features-machine').replaceChildren(...f.machine.map(item));
  $('features-target').replaceChildren(...f.target.map(item));
  updateBikeControls();
});

bike.addEventListener('ranges', (e) => {
  const ranges = Object.values(e.detail);
  const tbody = $('ranges-table').tBodies[0];
  tbody.replaceChildren(...(ranges.length ? ranges.map((r) => el('tr', {},
    el('td', { text: r.label }),
    el('td', {}, el('code', { text: r.hex })),
    ...r.fields.map((f) => el('td', { text: `${f.text} (${f.raw})` })),
  )) : [el('tr', {}, el('td', { colspan: 5, class: 'muted', text: 'Keine Bereichs-Charakteristiken gefunden.' }))]));
  configureSlider(e.detail.resistance);
});

// ======================================================================================
// Resistance control
// ======================================================================================

const slider = $('res-slider');
let level = null;

function getEncoding() {
  return {
    format: document.querySelector('input[name="res-format"]:checked').value,
    scale: document.querySelector('input[name="res-scale"]:checked').value,
  };
}

/**
 * Configure the slider from the Supported Resistance Level Range.
 * Spec: values × 0.1. If that gives an implausibly small range (max < 5), the device
 * most likely ignores the resolution, so the raw values are used instead.
 */
function configureSlider(range) {
  const limits = resistanceLimits(range);
  const { min, max, step } = limits;
  let source = 'Standard, Bereich nicht verfügbar';
  if (limits.source === 'scaled') source = `aus 0x2AD6 mit Faktor 0.1 (roh ${range.raw.min}–${range.raw.max}, Schritt ${range.raw.step})`;
  if (limits.source === 'raw') source = `aus 0x2AD6 als Rohwerte, weil Faktor 0.1 nur ${range.min}–${range.max} ergäbe`;
  slider.min = min;
  slider.max = max;
  slider.step = step;
  $('res-range-hint').textContent = `Reglerbereich: ${formatNumber(min, decimalsFor(step))}–${formatNumber(max, decimalsFor(step))}, Schritt ${formatNumber(step, decimalsFor(step))} (${source})`;
  level = level === null ? min : snap(level);
  renderLevel();
}

function snap(value) {
  const min = Number(slider.min);
  const max = Number(slider.max);
  const step = Number(slider.step) || 1;
  const snapped = Math.round((value - min) / step) * step + min;
  return Math.round(Math.min(max, Math.max(min, snapped)) * 10) / 10;
}

function renderLevel() {
  $('res-output').textContent = level === null ? '–' : formatNumber(level, decimalsFor(Number(slider.step) || 1));
  if (level !== null) slider.value = level;
  updatePreview();
}

function updatePreview() {
  const preview = $('res-preview');
  if (level === null) { preview.textContent = '–'; return; }
  try {
    const { bytes, raw } = encodeResistanceLevel(level, getEncoding());
    preview.textContent = `${toHex(bytes)} (Opcode 04, Parameter ${raw})`;
    preview.classList.remove('error');
  } catch (error) {
    preview.textContent = error.message;
    preview.classList.add('error');
  }
}

/**
 * Send resistance commands one at a time and drop intermediate values when the user
 * taps faster than the bike answers: only the latest requested level is sent next.
 */
let resistanceBusy = false;
let resistanceNext = null;
async function requestResistance(value) {
  resistanceNext = value;
  if (resistanceBusy) return;
  resistanceBusy = true;
  while (resistanceNext !== null) {
    const target = resistanceNext;
    resistanceNext = null;
    try {
      await bike.setResistanceLevel(target, getEncoding());
    } catch (error) {
      renderCpError(error);
    }
  }
  resistanceBusy = false;
}

function changeLevel(newLevel) {
  level = snap(newLevel);
  renderLevel();
  requestResistance(level);
}

$('res-minus').addEventListener('click', () => changeLevel((level ?? Number(slider.min)) - (Number(slider.step) || 1)));
$('res-plus').addEventListener('click', () => changeLevel((level ?? Number(slider.min)) + (Number(slider.step) || 1)));
slider.addEventListener('input', () => { level = Number(slider.value); renderLevel(); });
slider.addEventListener('change', () => changeLevel(Number(slider.value)));
// The chosen encoding is stored and used by the ride page (index.html).
{
  const saved = loadResistanceEncoding();
  document.querySelector(`input[name="res-format"][value="${saved.format}"]`).checked = true;
  document.querySelector(`input[name="res-scale"][value="${saved.scale}"]`).checked = true;
}
document.querySelectorAll('input[name="res-format"], input[name="res-scale"]').forEach((r) => r.addEventListener('change', () => {
  saveResistanceEncoding(getEncoding());
  updatePreview();
}));

/** Enable/disable controls by connection state and Target Setting feature bits. */
function updateBikeControls() {
  const connected = bike.state === STATE.CONNECTED;
  for (const node of document.querySelectorAll('[data-needs-bike]')) {
    const bit = node.dataset.featureBit;
    const gated = bit !== undefined && bike.features && !hasTargetFeature(bike.features, Number(bit));
    node.disabled = !connected || gated;
    node.title = gated ? `Feature-Bit ${bit} ist nicht gesetzt` : '';
  }
  const warn = bike.features && !hasTargetFeature(bike.features, TARGET_FEATURE.RESISTANCE);
  showMessage('res-feature-warning', warn
    ? 'Das Feature-Bit «Zielwiderstand» (Bit 2) ist nicht gesetzt. Die Befehle werden zu Testzwecken trotzdem gesendet.'
    : null);
}

async function runCommand(fn) {
  try {
    await fn();
  } catch (error) {
    renderCpError(error);
  }
}

$('cp-request-control').addEventListener('click', () => runCommand(() => bike.requestControl()));
$('cp-reset').addEventListener('click', () => runCommand(() => bike.reset()));
$('cp-start').addEventListener('click', () => runCommand(() => bike.startOrResume()));
$('cp-pause').addEventListener('click', () => runCommand(() => bike.stopOrPause(true)));
$('cp-stop').addEventListener('click', () => runCommand(() => bike.stopOrPause(false)));
$('cp-power').addEventListener('click', () => runCommand(() => bike.setTargetPower(Number($('power-input').value))));
$('cp-sim').addEventListener('click', () => runCommand(() => bike.setSimulation({
  grade: Number($('sim-grade').value),
  windSpeed: Number($('sim-wind').value),
  crr: Number($('sim-crr').value),
  cw: Number($('sim-cw').value),
})));
$('cp-raw').addEventListener('click', () => runCommand(() => bike.sendRaw(parseHex($('raw-input').value))));

function renderCpError(error) {
  const node = $('cp-last');
  node.className = 'cp-response fail';
  node.textContent = `${formatClock(Date.now())} · Fehler: ${errorText(error)}`;
}

bike.addEventListener('cp-response', (e) => {
  const r = e.detail;
  const node = $('cp-last');
  node.className = `cp-response ${r.ok ? 'ok' : 'fail'}`;
  node.textContent = r.isResponse
    ? `${formatClock(Date.now())} · ${r.requestName}: ${r.resultText} · Roh ${r.hex}${r.paramsHex ? ` · Parameter ${r.paramsHex}` : ''}`
    : `${formatClock(Date.now())} · Unerwartete Indication ${r.hex}`;
});

bike.addEventListener('resistance-set', (e) => chart.addSetpoint(e.detail.level, e.detail.ok));
bike.addEventListener('resistance-change', (e) => {
  if (!e.detail.commanded) chart.addMarker(`ohne Befehl ${e.detail.from}→${e.detail.to}`, 'warn');
});
$('chart-scale').addEventListener('change', (e) => chart.setReportedScale(Number(e.target.value)));

// ======================================================================================
// Indoor Bike Data
// ======================================================================================

/** Latest value per field; split ("More Data") packets would otherwise flicker. */
const ibdFields = new Map();
let ibdLast = null;

bike.addEventListener('indoor-bike-data', (e) => {
  ibdLast = e.detail;
  for (const field of e.detail.fields) ibdFields.set(field.key, field);
  if (e.detail.values.resistanceLevel !== undefined) chart.addReported(e.detail.values.resistanceLevel);
  schedule(renderIbd);
});

function renderIbd() {
  const d = ibdLast;
  if (!d) return;
  const bits = d.flags === null ? '' : ` = 0b${d.flags.toString(2).padStart(16, '0')}`;
  $('ibd-flags').textContent = `${d.flagsHex}${bits}${d.moreData ? ' · More Data = 1: keine Momentangeschwindigkeit in diesem Paket' : ''}`;
  $('ibd-raw').textContent = d.hex;
  $('ibd-count').textContent = formatNumber(bike.ibdCount);
  showMessage('ibd-errors', d.errors.length ? d.errors.join(' · ') : null);
  if (d.values.resistanceLevel !== undefined) $('res-reported').textContent = String(d.values.resistanceLevel);

  const rows = [...ibdFields.values()].sort((a, b) => INDOOR_BIKE_FIELD_ORDER.indexOf(a.key) - INDOOR_BIKE_FIELD_ORDER.indexOf(b.key));
  $('ibd-table').tBodies[0].replaceChildren(...rows.map((f) => el('tr', { class: d.fields.includes(f) ? '' : 'stale' },
    el('td', { text: f.label }),
    el('td', {}, el('code', { text: f.hex }), el('span', { class: 'muted', text: ` (${f.raw})` })),
    el('td', { class: 'value', text: f.text }),
    el('td', { class: 'muted', text: f.scaleText }),
  )));
}

// ======================================================================================
// Machine status and training status
// ======================================================================================

const STATUS_MARKERS = {
  0x01: 'Reset', 0x02: 'Stopp/Pause', 0x03: 'Sicherheitsschlüssel', 0x04: 'Start',
  0x07: 'Ziel geändert', 0x08: 'Zielleistung', 0x12: 'Simulation', 0xff: 'Kontrolle verloren',
};

bike.addEventListener('machine-status', (e) => {
  const s = e.detail;
  $('fms-raw').textContent = s.hex;
  $('fms-text').textContent = s.text + (s.errors.length ? ` [${s.errors.join('; ')}]` : '');
  const history = $('fms-history');
  history.prepend(el('li', { class: s.opcode === 0xff ? 'warn' : '' },
    el('time', { text: formatClock(Date.now()) }), ` ${s.opcodeHex} ${s.text} `, el('code', { text: s.hex })));
  while (history.children.length > 50) history.lastElementChild.remove();

  if (STATUS_MARKERS[s.opcode]) {
    const p = s.params[0];
    const label = s.opcode === 0x07 && p ? `Ziel ${formatNumber(p.value, 1)}` : STATUS_MARKERS[s.opcode];
    chart.addMarker(label, s.opcode === 0xff ? 'warn' : 'info');
  }
});

bike.addEventListener('training-status', (e) => {
  $('ts-raw').textContent = e.detail.hex;
  $('ts-text').textContent = e.detail.text;
});

// ======================================================================================
// Heart rate
// ======================================================================================

let hrLast = null;

hr.addEventListener('status', (e) => {
  const detail = e.detail;
  renderPill($('hr-pill'), 'Puls', detail);
  $('hr-connect').disabled = !bluetoothUsable || detail.state !== STATE.DISCONNECTED;
  $('hr-disconnect').disabled = detail.state === STATE.DISCONNECTED;
  if (detail.state !== STATE.CONNECTED) $('hr-value').textContent = '–';
  if (detail.gaveUp) showMessage('hr-error', `Neuverbindung aufgegeben. ${HR_HINT}`);
  if (detail.state === STATE.CONNECTED) showMessage('hr-error', null);
  schedule(renderHr);
});

hr.addEventListener('heart-rate', (e) => {
  hrLast = e.detail;
  schedule(renderHr);
});
hr.addEventListener('sensor-info', () => schedule(renderHr));

function renderHr() {
  const m = hrLast;
  if (m && hr.state === STATE.CONNECTED) $('hr-value').textContent = String(m.heartRate);
  fillKv($('hr-info'), [
    ['Gerät', hr.name],
    ...Object.entries(hr.deviceInfo ?? {}),
    ['Sensorposition', hr.sensorInfo?.location],
    ['Akku', hr.sensorInfo?.battery !== undefined ? `${hr.sensorInfo.battery} %` : null],
    ['Flags', m ? `0x${m.flags.toString(16).toUpperCase().padStart(2, '0')} = 0b${m.flags.toString(2).padStart(8, '0')}` : null],
    ['Format', m?.format],
    ['Sensorkontakt', m?.contact],
    ['Energie', m && m.energyKJ !== null ? `${formatNumber(m.energyKJ)} kJ` : (m ? 'nicht übertragen' : null)],
    ['RR-Intervalle', m ? (m.rrMs.length ? `${m.rrMs.map((v) => formatNumber(v, 1)).join(', ')} ms` : 'nicht übertragen') : null],
    ['Roh', m?.hex],
    ['Pakete', hr.count ? formatNumber(hr.count) : null],
  ]);
}

// ======================================================================================
// Wake lock
// ======================================================================================

$('wake-lock-toggle').addEventListener('change', async (e) => {
  try {
    if (e.target.checked) await wakeLock.enable();
    else await wakeLock.disable();
  } catch (error) {
    e.target.checked = false;
    log.add({ level: 'warn', device: 'app', text: `Wake Lock: ${errorText(error)}` });
  }
});

wakeLock.addEventListener('change', (e) => {
  const { active, wanted } = e.detail;
  $('wake-lock-label').textContent = active ? 'Bildschirm bleibt an' : wanted ? 'Bildschirm wach halten (wird erneuert)' : 'Bildschirm wach halten';
  log.add({ device: 'app', text: `Wake Lock ${active ? 'aktiv' : 'inaktiv'}` });
});

// ======================================================================================
// Log view
// ======================================================================================

const MAX_LOG_ROWS = 500;
const DEVICE_LABEL = { bike: 'Bike', hr: 'Puls', app: 'App' };
const DIR_SYMBOL = { tx: '→', rx: '←', '': '·' };
const logView = $('log-view');

function logFilter() {
  return {
    device: $('log-device').value,
    showIbd: $('log-show-ibd').checked,
    showHr: $('log-show-hr').checked,
    onlyWarn: $('log-only-warn').checked,
  };
}

function matches(entry, f) {
  if (f.device !== 'all' && entry.device !== f.device) return false;
  if (!f.showIbd && entry.type === 'ibd' && entry.level === 'info') return false;
  if (!f.showHr && entry.type === 'hr' && entry.level === 'info') return false;
  if (f.onlyWarn && entry.level === 'info') return false;
  return true;
}

function logRow(entry) {
  return el('div', { class: `log-row level-${entry.level} type-${entry.type}` },
    el('time', { text: formatClock(entry.time) }),
    el('span', { class: 'dev', text: DEVICE_LABEL[entry.device] ?? entry.device }),
    el('span', { class: 'dir', text: DIR_SYMBOL[entry.dir] ?? '·' }),
    el('span', { class: 'text', text: entry.text }),
    entry.hex ? el('code', { class: 'hex', text: entry.hex }) : null,
  );
}

function scrollLog() {
  if ($('log-autoscroll').checked) logView.scrollTop = logView.scrollHeight;
}

function renderLogFull() {
  const f = logFilter();
  const rows = [];
  const all = log.entries;
  for (let i = all.length - 1; i >= 0 && rows.length < MAX_LOG_ROWS; i--) {
    if (matches(all[i], f)) rows.push(all[i]);
  }
  logView.replaceChildren(...rows.reverse().map(logRow));
  scrollLog();
}

function updateLogCount() {
  $('log-count').textContent = `${formatNumber(log.entries.length)} Einträge`;
}

log.addEventListener('entry', (e) => {
  if (matches(e.detail, logFilter())) {
    logView.append(logRow(e.detail));
    while (logView.childElementCount > MAX_LOG_ROWS) logView.firstElementChild.remove();
    schedule(scrollLog);
  }
  schedule(updateLogCount);
});
log.addEventListener('clear', () => { renderLogFull(); updateLogCount(); });

for (const id of ['log-device', 'log-show-ibd', 'log-show-hr', 'log-only-warn']) $(id).addEventListener('change', renderLogFull);
$('log-clear').addEventListener('click', () => log.clear());
$('log-export').addEventListener('click', () => log.download({
  appVersion: APP_VERSION,
  bike: bike.snapshot(),
  heartRate: hr.snapshot(),
  settings: { resistanceEncoding: getEncoding(), autoRequestControl: bike.options.autoRequestControl, restoreResistance: bike.options.restoreResistance },
}));

// ======================================================================================
// Start-up
// ======================================================================================

window.addEventListener('unhandledrejection', (e) => {
  log.add({ level: 'error', device: 'app', text: `Unbehandelter Fehler: ${errorText(e.reason)}` });
});

log.add({ device: 'app', text: `Diagnoseseite ${APP_VERSION} gestartet · ${navigator.userAgent}` });
renderLogFull();
configureSlider(null);
updateBikeControls();
renderBikeInfo();
renderHr();
initSupport();
navigator.bluetooth?.addEventListener?.('availabilitychanged', initSupport);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((error) => {
    log.add({ level: 'warn', device: 'app', text: `Service Worker nicht registriert: ${errorText(error)}` });
  });
}
