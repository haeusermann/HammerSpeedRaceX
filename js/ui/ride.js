/**
 * Ride page: six large values, two resistance buttons and the heart-rate control.
 * No Bluetooth logic lives here; this file only listens to module events and calls
 * their public methods (same split as diagnostics.js). The control logic itself is in
 * hr-control.js.
 */
import { log } from '../log.js';
import { STATE, errorText } from '../ble/ble-device.js';
import { FtmsBike, encodeResistanceLevel, resistanceLimits } from '../ble/ftms.js';
import { HeartRateMonitor } from '../ble/heart-rate.js';
import { checkSupport } from '../support.js';
import { WakeLockController } from '../wake-lock.js';
import { formatDuration, formatNumber } from '../format.js';
import { loadResistanceEncoding } from '../settings.js';
import { HR_ZONES, HeartRateController } from '../hr-control.js';

/** Without a new Indoor Bike Data packet for this long, the values are shown as stale. */
const STALE_AFTER_MS = 3000;
/** A heart-rate value older than this is not shown and not used for control. */
const HR_MAX_AGE_MS = 5000;

const ONE_CONNECTION_HINT = 'Zwift, Kinomap und die Hammer-App schliessen (auch auf anderen Geräten), denn das Bike akzeptiert nur eine Verbindung.';

const $ = (id) => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Element #${id} fehlt`);
  return node;
};

const bike = new FtmsBike({ log });
const hr = new HeartRateMonitor({ log });
const wakeLock = new WakeLockController();
const control = new HeartRateController();
let bluetoothUsable = false;

const nowS = () => performance.now() / 1000;

// ======================================================================================
// Messages
// ======================================================================================

function showMessage(text, level = 'warn') {
  const node = $('message');
  node.hidden = !text;
  node.textContent = text ?? '';
  node.className = `message ${level}`;
}

// ======================================================================================
// Connecting
// ======================================================================================

const BUTTON_TEXT = {
  bike: { [STATE.DISCONNECTED]: 'Bike verbinden', [STATE.CONNECTING]: 'Bike: verbinde …', [STATE.CONNECTED]: 'Bike ✓', [STATE.RECONNECTING]: 'Bike: neu verbinden …' },
  hr: { [STATE.DISCONNECTED]: 'Puls verbinden', [STATE.CONNECTING]: 'Puls: verbinde …', [STATE.CONNECTED]: 'Puls ✓', [STATE.RECONNECTING]: 'Puls: neu verbinden …' },
};

/** One button per device: connect when disconnected, otherwise disconnect. */
function wireConnectButton(device, tag, buttonId, errorHint) {
  const button = $(buttonId);
  button.addEventListener('click', async () => {
    if (device.state !== STATE.DISCONNECTED) {
      // Guard against an accidental tap while riding.
      if (confirm(`${tag === 'bike' ? 'Bike' : 'Pulsmesser'} trennen?`)) await device.disconnect();
      return;
    }
    showMessage(null);
    try {
      // No await before this call: requestDevice() needs the user gesture.
      await device.request();
    } catch (error) {
      if (error.name !== 'NotFoundError') showMessage(`Geräteauswahl fehlgeschlagen: ${errorText(error)}`, 'error');
      return;
    }
    // Keep the display on while riding; needs a visible page, which a tap guarantees.
    if (wakeLock.supported && !wakeLock.wanted) wakeLock.enable().catch(() => {});
    try {
      await device.connect();
    } catch (error) {
      showMessage(`Verbindung fehlgeschlagen (${errorText(error)}). ${errorHint}`, 'error');
    }
  });

  device.addEventListener('status', (e) => {
    const { state, gaveUp } = e.detail;
    button.dataset.state = state;
    button.textContent = BUTTON_TEXT[tag][state];
    button.title = state === STATE.DISCONNECTED ? '' : 'Tippen zum Trennen';
    button.disabled = !bluetoothUsable;
    if (gaveUp) showMessage(`${tag === 'bike' ? 'Bike' : 'Pulsmesser'}: Neuverbindung aufgegeben. Bitte erneut verbinden. ${errorHint}`, 'error');
    if (state === STATE.CONNECTED) showMessage(null);
  });
}

wireConnectButton(bike, 'bike', 'bike-connect', ONE_CONNECTION_HINT);
wireConnectButton(hr, 'hr', 'hr-connect', 'Ist auf der Fenix «Herzfrequenz übertragen» aktiv?');

// ======================================================================================
// Live values
// ======================================================================================

/** Latest value per field. Split ("More Data") packets only carry some fields. */
const values = {};
let lastPacketAt = 0;
let hrValue = null;
let hrAt = 0;

bike.addEventListener('indoor-bike-data', (e) => {
  Object.assign(values, e.detail.values);
  lastPacketAt = performance.now();
  // The bike has reached the requested level: from now on its own report counts.
  if (target !== null && values.resistanceLevel === target) target = null;
  scheduleRender();
});

hr.addEventListener('heart-rate', (e) => {
  hrValue = e.detail.heartRate;
  hrAt = performance.now();
  scheduleRender();
});
hr.addEventListener('status', () => scheduleRender());
bike.addEventListener('status', () => scheduleRender());

const has = (v) => v !== undefined && v !== null;

function bikeLive() {
  return bike.state === STATE.CONNECTED && performance.now() - lastPacketAt < STALE_AFTER_MS;
}

/** Current heart rate: watch / chest strap first; the bike reports 0 without a hand sensor. */
function currentHeartRate() {
  if (hr.state === STATE.CONNECTED && has(hrValue) && hrValue > 0 && performance.now() - hrAt < HR_MAX_AGE_MS) {
    return { bpm: hrValue, source: '' };
  }
  if (bikeLive() && values.heartRate > 0) return { bpm: values.heartRate, source: 'vom Bike' };
  return null;
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

const show = (id, text) => { $(id).textContent = text; };

function render() {
  const live = bikeLive();
  document.querySelector('.tiles').classList.toggle('stale', !live);

  show('v-time', has(values.elapsedTime) ? formatDuration(values.elapsedTime) : '–');
  $('v-time').toggleAttribute('data-long', values.elapsedTime >= 3600);
  show('v-distance', has(values.totalDistance) ? formatNumber(values.totalDistance / 1000, 2) : '–');
  show('v-cadence', has(values.instantaneousCadence) ? formatNumber(live ? values.instantaneousCadence : 0) : '–');
  show('v-power', has(values.instantaneousPower) ? formatNumber(live ? values.instantaneousPower : 0) : '–');

  const heart = currentHeartRate();
  show('v-hr', heart ? String(heart.bpm) : '–');
  show('hr-source', heart?.source ?? '');
  const hrTile = $('hr-tile');
  if (heart && control.zone) {
    hrTile.dataset.zone = heart.bpm < control.zone.low ? 'below' : heart.bpm > control.zone.high ? 'above' : 'in';
  } else {
    delete hrTile.dataset.zone;
  }

  renderResistance();
  renderControl();
}

// ======================================================================================
// Resistance
// ======================================================================================

let limits = resistanceLimits(null);
/** Level we asked for and the bike has not reported yet; null otherwise. */
let target = null;
let targetAt = 0;
let sending = false;
let nextLevel = null;

bike.addEventListener('ranges', (e) => {
  limits = resistanceLimits(e.detail.resistance);
  control.setLimits(limits.min, maxSendableLevel());
  scheduleRender();
});

function reportedLevel() {
  return has(values.resistanceLevel) ? values.resistanceLevel : null;
}

/** Highest level the chosen command format can carry (UINT8 × 10 stops at 25). */
function maxSendableLevel() {
  const encoding = loadResistanceEncoding();
  for (let level = limits.max; level > limits.min; level -= limits.step) {
    try {
      encodeResistanceLevel(level, encoding);
      return level;
    } catch {
      // does not fit, try one step lower
    }
  }
  return limits.min;
}

function renderResistance() {
  const connected = bike.state === STATE.CONNECTED;
  const reported = reportedLevel();
  const current = target ?? reported;
  const max = maxSendableLevel();
  show('v-resistance', has(current) ? formatNumber(reported ?? target) : '–');

  const pending = has(target) && has(reported);
  document.querySelector('.resistance').toggleAttribute('data-pending', pending);
  show('res-target', pending ? `Ziel ${formatNumber(target)}` : `${formatNumber(limits.min)}–${formatNumber(max)}`);

  $('res-minus').disabled = !connected || (has(current) && current <= limits.min);
  $('res-plus').disabled = !connected || (has(current) && current >= max);
}

/** Set a level (manual or automatic). Values outside the usable range are clamped. */
function setLevel(level) {
  if (bike.state !== STATE.CONNECTED) return;
  const clamped = Math.min(maxSendableLevel(), Math.max(limits.min, Math.round(level * 10) / 10));
  if (clamped === (target ?? reportedLevel())) return;
  target = clamped;
  targetAt = performance.now();
  scheduleRender();
  sendResistance(clamped);
}

function stepResistance(direction) {
  // Start from the bike's own level (it may have been set on the console),
  // not from the bottom of the range.
  const base = target ?? reportedLevel() ?? limits.min;
  setLevel(base + direction * limits.step);
  control.manualChange(nowS());
}

/** One command at a time; taps during a running command only keep the latest level. */
async function sendResistance(level) {
  nextLevel = level;
  if (sending) return;
  sending = true;
  while (nextLevel !== null) {
    const value = nextLevel;
    nextLevel = null;
    let failed = null;
    try {
      if (!bike.controlGranted) await bike.requestControl();
      const response = await bike.setResistanceLevel(value, loadResistanceEncoding());
      if (!response.ok) failed = `Bike hat Widerstand ${formatNumber(value)} abgelehnt: ${response.resultText}.`;
    } catch (error) {
      failed = `Widerstand ${formatNumber(value)} nicht gesetzt: ${errorText(error)}`;
    }
    if (failed) {
      showMessage(failed, 'error');
      // Fall back to what the bike reports, unless a newer request is waiting.
      if (nextLevel === null) target = null;
    } else {
      showMessage(null);
    }
    scheduleRender();
  }
  sending = false;
}

$('res-minus').addEventListener('click', () => stepResistance(-1));
$('res-plus').addEventListener('click', () => stepResistance(+1));

document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.key === '+' || e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); stepResistance(+1); }
  if (e.key === '-' || e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); stepResistance(-1); }
});

bike.addEventListener('status', (e) => {
  if (e.detail.state !== STATE.CONNECTED) target = null;
});

// ======================================================================================
// Heart-rate control
// ======================================================================================

const zoneSelect = $('zone-select');
zoneSelect.append(...HR_ZONES.map((z, i) => {
  const option = document.createElement('option');
  option.value = String(i);
  option.textContent = `${z.low}–${z.high}`;
  return option;
}));

zoneSelect.addEventListener('change', () => {
  const zone = zoneSelect.value === '' ? null : HR_ZONES[Number(zoneSelect.value)];
  const startLevel = control.setZone(zone, nowS());
  log.add({ device: 'app', text: zone ? `Pulsregelung ${zone.low}–${zone.high}` : 'Pulsregelung aus' });
  if (startLevel !== null) setLevel(startLevel);
  controlTick();
});

let controlResult = control.tick({ nowS: nowS(), level: null, cadence: null, busy: false });

/** Once per second: feed the heart rate, let the controller decide, apply its level. */
function controlTick() {
  const t = nowS();
  const heart = currentHeartRate();
  if (heart) control.addSample(t, heart.bpm);

  const live = bikeLive();
  controlResult = control.tick({
    nowS: t,
    level: live ? (target ?? reportedLevel()) : null,
    cadence: live ? values.instantaneousCadence ?? null : null,
    // Wait until the bike reports the new level, but not forever if it never does.
    busy: sending || (target !== null && performance.now() - targetAt < STALE_AFTER_MS),
  });
  if (has(controlResult.level)) {
    log.add({ device: 'app', text: `Pulsregelung: ${controlResult.status} (Puls Ø ${formatNumber(control.smoothed(t) ?? 0)})` });
    setLevel(controlResult.level);
  }
  scheduleRender();
}

function renderControl() {
  zoneSelect.disabled = bike.state !== STATE.CONNECTED && !control.active;
  const tile = $('control-tile');
  tile.dataset.state = controlResult.state;
  show('control-status', controlResult.status);
}

// Also re-renders once a second so stale data is noticed when no packets arrive.
setInterval(controlTick, 1000);

// ======================================================================================
// Start screen and fullscreen
// ======================================================================================

/**
 * Browsers only allow fullscreen after a tap, so the start screen's button is the
 * moment to request it. Installed to the home screen, the manifest
 * ("display": "fullscreen") already starts the app without browser bars.
 */
function enterFullscreen() {
  const root = document.documentElement;
  if (document.fullscreenElement || !root.requestFullscreen) return;
  root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

$('intro-go').addEventListener('click', () => {
  enterFullscreen();
  $('intro').hidden = true;
  $('bike-connect').focus();
});

// ======================================================================================
// Start-up
// ======================================================================================

async function initSupport() {
  const support = await checkSupport();
  bluetoothUsable = support.ok;
  $('bike-connect').disabled = !bluetoothUsable;
  $('hr-connect').disabled = !bluetoothUsable;
  const blocking = support.problems.find((p) => p.level === 'error');
  if (blocking) showMessage(blocking.text, 'error');
}

window.addEventListener('unhandledrejection', (e) => {
  log.add({ level: 'error', device: 'app', text: `Unbehandelter Fehler: ${errorText(e.reason)}` });
});

render();
initSupport();
navigator.bluetooth?.addEventListener?.('availabilitychanged', initSupport);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
