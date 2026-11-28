/**
 * Ride page: six large values and two resistance buttons.
 * No Bluetooth logic lives here; this file only listens to module events and calls
 * their public methods (same split as diagnostics.js).
 */
import { log } from '../log.js';
import { STATE, errorText } from '../ble/ble-device.js';
import { FtmsBike, resistanceLimits } from '../ble/ftms.js';
import { HeartRateMonitor } from '../ble/heart-rate.js';
import { checkSupport } from '../support.js';
import { WakeLockController } from '../wake-lock.js';
import { formatDuration, formatNumber } from '../format.js';
import { loadResistanceEncoding } from '../settings.js';

/** Without a new Indoor Bike Data packet for this long, the values are shown as stale. */
const STALE_AFTER_MS = 3000;

const ONE_CONNECTION_HINT = 'Zwift, Kinomap und die Hammer-App schliessen (auch auf anderen Geräten), denn das Bike akzeptiert nur eine Verbindung.';

const $ = (id) => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Element #${id} fehlt`);
  return node;
};

const bike = new FtmsBike({ log });
const hr = new HeartRateMonitor({ log });
const wakeLock = new WakeLockController();
let bluetoothUsable = false;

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

bike.addEventListener('indoor-bike-data', (e) => {
  Object.assign(values, e.detail.values);
  lastPacketAt = performance.now();
  scheduleRender();
});

hr.addEventListener('heart-rate', (e) => {
  hrValue = e.detail.heartRate;
  scheduleRender();
});
hr.addEventListener('status', () => scheduleRender());
bike.addEventListener('status', () => scheduleRender());

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

const show = (id, text) => { $(id).textContent = text; };
const has = (v) => v !== undefined && v !== null;

function render() {
  const bikeLive = bike.state === STATE.CONNECTED && performance.now() - lastPacketAt < STALE_AFTER_MS;
  document.querySelector('.tiles').classList.toggle('stale', !bikeLive);

  show('v-time', has(values.elapsedTime) ? formatDuration(values.elapsedTime) : '–');
  show('v-distance', has(values.totalDistance) ? formatNumber(values.totalDistance / 1000, 2) : '–');
  show('v-cadence', has(values.instantaneousCadence) ? formatNumber(bikeLive ? values.instantaneousCadence : 0) : '–');
  show('v-power', has(values.instantaneousPower) ? formatNumber(bikeLive ? values.instantaneousPower : 0) : '–');

  // Heart rate: the chest strap / watch first; the bike reports 0 without a hand sensor.
  if (hr.state === STATE.CONNECTED && has(hrValue)) {
    show('v-hr', String(hrValue));
    show('hr-source', '');
  } else if (bikeLive && values.heartRate > 0) {
    show('v-hr', String(values.heartRate));
    show('hr-source', 'vom Bike');
  } else {
    show('v-hr', '–');
    show('hr-source', '');
  }

  renderResistance();
}

// Re-render once a second so stale data is noticed even when no packets arrive.
setInterval(scheduleRender, 1000);

// ======================================================================================
// Resistance
// ======================================================================================

let limits = resistanceLimits(null);
/** Level we asked for; null until the first tap. The display shows what the bike reports. */
let target = null;
let sending = false;
let nextLevel = null;

bike.addEventListener('ranges', (e) => {
  limits = resistanceLimits(e.detail.resistance);
  scheduleRender();
});

function reportedLevel() {
  return has(values.resistanceLevel) ? values.resistanceLevel : null;
}

function renderResistance() {
  const connected = bike.state === STATE.CONNECTED;
  const reported = reportedLevel();
  const current = target ?? reported;
  show('v-resistance', has(reported) ? formatNumber(reported) : (has(target) ? formatNumber(target) : '–'));

  const pending = has(target) && has(reported) && target !== reported;
  const tile = document.querySelector('.resistance');
  tile.toggleAttribute('data-pending', pending);
  show('res-target', pending ? `Ziel ${formatNumber(target)}` : `${formatNumber(limits.min)}–${formatNumber(limits.max)}`);

  $('res-minus').disabled = !connected || (has(current) && current <= limits.min);
  $('res-plus').disabled = !connected || (has(current) && current >= limits.max);
}

function stepResistance(direction) {
  if (bike.state !== STATE.CONNECTED) return;
  // Start from the bike's own level (it may have been set on the console),
  // not from the bottom of the range.
  const base = target ?? reportedLevel() ?? limits.min;
  const level = Math.min(limits.max, Math.max(limits.min, Math.round((base + direction * limits.step) * 10) / 10));
  if (level === target) return;
  target = level;
  scheduleRender();
  sendResistance(level);
}

/** One command at a time; taps during a running command only keep the latest level. */
async function sendResistance(level) {
  nextLevel = level;
  if (sending) return;
  sending = true;
  while (nextLevel !== null) {
    const value = nextLevel;
    nextLevel = null;
    try {
      if (!bike.controlGranted) await bike.requestControl();
      const response = await bike.setResistanceLevel(value, loadResistanceEncoding());
      if (!response.ok) showMessage(`Bike hat Widerstand ${formatNumber(value)} abgelehnt: ${response.resultText}. Format auf der Diagnoseseite prüfen.`);
      else showMessage(null);
    } catch (error) {
      showMessage(`Widerstand ${formatNumber(value)} nicht gesetzt: ${errorText(error)}`, 'error');
    }
  }
  sending = false;
}

$('res-minus').addEventListener('click', () => stepResistance(-1));
$('res-plus').addEventListener('click', () => stepResistance(+1));

document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === '+' || e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); stepResistance(+1); }
  if (e.key === '-' || e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); stepResistance(-1); }
});

// After a new connection the bike may report a different level again.
bike.addEventListener('status', (e) => {
  if (e.detail.state === STATE.DISCONNECTED) target = null;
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
