/**
 * Ride page: eight value tiles (some with toggles), resistance buttons and the heart-rate control.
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
/** Holding a − / + button (resistance, countdown): first repeat after the delay, then every REPEAT_MS. */
const REPEAT_DELAY_MS = 450;
const REPEAT_MS = 120;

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
  if (e.detail.values.instantaneousCadence > 0) lastActiveAt = lastPacketAt;
  // The bike has reached the requested level: from now on its own report counts,
  // and we know that the bike follows the app's commands.
  if (target !== null && values.resistanceLevel === target) {
    target = null;
    follows = true;
  }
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

const KJ_PER_KCAL = 4.184;
const clockFormat = new Intl.DateTimeFormat('de-CH', { hour: '2-digit', minute: '2-digit', hour12: false });

function render() {
  const live = bikeLive();
  document.querySelector('.values').classList.toggle('stale', !live);

  renderTimer();

  show('v-distance', has(values.totalDistance) ? formatNumber(values.totalDistance / 1000, 2) : '–');
  const current = (key, decimals = 0) => (has(values[key]) ? formatNumber(live ? values[key] : 0, decimals) : '–');
  showStat('v-cadence', view.cadence, current('instantaneousCadence'), stats.cadence);
  showStat('v-speed', view.speed, current('instantaneousSpeed', 1), stats.speed, 1);
  showStat('v-power', view.power, current('instantaneousPower'), stats.power);
  const kj = view.energy === 'kj';
  show('v-energy', has(values.totalEnergy) ? formatNumber(kj ? values.totalEnergy * KJ_PER_KCAL : values.totalEnergy) : '–');
  show('energy-unit', kj ? 'kJ' : 'kcal');
  show('v-clock', clockFormat.format(new Date()));

  const heart = currentHeartRate();
  const hrNow = view.hr === 'now';
  showStat('v-hr', view.hr, heart ? String(heart.bpm) : '–', stats.hr);
  show('hr-source', hrNow ? heart?.source ?? '' : '');
  const hrTile = $('hr-tile');
  if (hrNow && heart && control.zone) {
    hrTile.dataset.zone = heart.bpm < control.zone.low ? 'below' : heart.bpm > control.zone.high ? 'above' : 'in';
  } else {
    delete hrTile.dataset.zone;
  }

  renderResistance();
  renderControl();
  $('end-session').hidden = !sessionOpen();
}

// ======================================================================================
// Timer (stopwatch / countdown), averages, maxima and tile views
// ======================================================================================
//
// The bike's own elapsed time keeps running; the app shows it relative to an offset.
// Pause freezes the shown time, resume moves the offset by the paused duration, reset
// sets the offset to the bike's current time. The countdown runs on the same stopwatch
// (same pause / reset), counting down from the chosen duration; after zero it counts
// the overtime up in green ("+0:12"), and the phone vibrates once where supported.
// Averages and maxima belong to the same period: sampled once per second while the
// stopwatch runs, reset with it. Speed, cadence and power count while pedalling only
// (like a bike computer's moving average), the heart rate whenever the bike is live.

const stopwatch = { offset: 0, paused: false, frozen: 0 };
const newStat = () => ({ sum: 0, n: 0, max: null });
const newStats = () => ({ speed: newStat(), cadence: newStat(), power: newStat(), hr: newStat() });
let stats = newStats();

/**
 * Running countdown in minutes; 0 = plain timer counting up. Not remembered: the app
 * always starts with the timer. The last chosen length is remembered (view.countdownMinutes).
 */
let countdownMinutes = 0;
/** Stopwatch time when the countdown was started; it runs from there. */
let countdownStart = 0;
let countdownAlerted = false;

function renderTimer() {
  const elapsed = stopwatchSeconds();
  const minutes = countdownMinutes;
  const tile = $('time-tile');
  let text = has(elapsed) ? formatDuration(elapsed) : '–';
  let done = false;
  if (minutes > 0) {
    const left = minutes * 60 - Math.max(0, (elapsed ?? countdownStart) - countdownStart);
    done = left <= 0;
    // Round up while counting down, so "0:00" appears exactly when the time is over.
    text = done ? `+${formatDuration(-left)}` : formatDuration(Math.ceil(left));
    if (done && !countdownAlerted) {
      countdownAlerted = true;
      log.add({ device: 'app', text: `Countdown ${minutes} min abgelaufen` });
      navigator.vibrate?.([300, 150, 300]);
    }
  }
  show('v-time', text);
  $('v-time').toggleAttribute('data-long', text.split(':').length > 2);
  show('time-label', minutes > 0 ? `Countdown ${minutes} min` : 'Timer');
  tile.toggleAttribute('data-countdown', minutes > 0);
  tile.toggleAttribute('data-done', done);
  tile.toggleAttribute('data-paused', stopwatch.paused);
  const pauseButton = $('time-pause');
  pauseButton.title = stopwatch.paused ? 'Zeit weiterlaufen lassen' : 'Zeit anhalten';
  pauseButton.setAttribute('aria-label', pauseButton.title);
}

function stopwatchSeconds() {
  if (stopwatch.paused) return stopwatch.frozen;
  if (!has(values.elapsedTime)) return null;
  // The bike restarted its timer (e.g. a new Quick-Start): follow it from zero.
  if (values.elapsedTime < stopwatch.offset) stopwatch.offset = 0;
  return values.elapsedTime - stopwatch.offset;
}

function resetStopwatch() {
  stopwatch.offset = values.elapsedTime ?? 0;
  stopwatch.frozen = 0;
  stats = newStats();
  countdownStart = 0;
  countdownAlerted = false;
}

// ----- Countdown settings (hourglass → panel with − / +) -----

const CD_MIN = 1;
const CD_MAX = 180;
const panel = $('countdown-panel');
let panelMinutes = 20;

function renderPanel() {
  show('cd-value', `${panelMinutes} min`);
  $('cd-minus').disabled = panelMinutes <= CD_MIN;
  $('cd-plus').disabled = panelMinutes >= CD_MAX;
  $('cd-stop').hidden = countdownMinutes === 0;
  show('cd-start', countdownMinutes > 0 ? 'Countdown neu starten' : 'Countdown starten');
}

function openPanel() {
  panelMinutes = countdownMinutes || Number(view.countdownMinutes) || 20;
  renderPanel();
  panel.hidden = false;
  $('cd-start').focus();
}

function closePanel() {
  panel.hidden = true;
  $('countdown-open').focus();
}

function setCountdown(minutes) {
  countdownMinutes = minutes;
  // A countdown starts at its full length; time, averages and maxima are kept.
  countdownStart = stopwatchSeconds() ?? 0;
  countdownAlerted = false;
  log.add({ device: 'app', text: minutes > 0 ? `Countdown ${minutes} min gestartet` : 'Countdown beendet, Timer aufwärts' });
  if (minutes > 0) setView('countdownMinutes', minutes);
  scheduleRender();
}

/** − / +: a tap changes one minute; holding repeats, after a short delay quickly. */
function wireMinuteButton(button, direction) {
  let delay = null;
  let repeat = null;
  const step = () => {
    const next = Math.min(CD_MAX, Math.max(CD_MIN, panelMinutes + direction));
    if (next === panelMinutes) { stop(); return; }
    panelMinutes = next;
    renderPanel();
  };
  const stop = () => {
    clearTimeout(delay);
    clearInterval(repeat);
    delay = repeat = null;
  };
  button.addEventListener('pointerdown', (e) => {
    if (button.disabled || e.button !== 0) return;
    e.preventDefault();
    button.setPointerCapture?.(e.pointerId);
    stop();
    step();
    delay = setTimeout(() => { repeat = setInterval(step, REPEAT_MS); }, REPEAT_DELAY_MS);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, stop);
  button.addEventListener('click', (e) => { if (e.detail === 0) step(); });
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

wireMinuteButton($('cd-minus'), -1);
wireMinuteButton($('cd-plus'), +1);

$('countdown-open').addEventListener('click', openPanel);
$('cd-start').addEventListener('click', () => { setCountdown(panelMinutes); closePanel(); });
$('cd-stop').addEventListener('click', () => { setCountdown(0); closePanel(); });
$('cd-close').addEventListener('click', closePanel);
// Tap on the dimmed background or Escape closes without changes.
panel.addEventListener('click', (e) => { if (e.target === panel) closePanel(); });
panel.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePanel();
  e.stopPropagation(); // keep + / − / arrows away from the resistance shortcuts
});

$('time-pause').addEventListener('click', () => {
  if (stopwatch.paused) {
    stopwatch.offset = (values.elapsedTime ?? 0) - stopwatch.frozen;
    stopwatch.paused = false;
  } else {
    stopwatch.frozen = stopwatchSeconds() ?? 0;
    stopwatch.paused = true;
  }
  log.add({ device: 'app', text: stopwatch.paused ? 'Zeit angehalten' : 'Zeit läuft weiter' });
  scheduleRender();
});

$('time-reset').addEventListener('click', () => {
  resetStopwatch();
  log.add({ device: 'app', text: 'Zeit und Durchschnittswerte zurückgesetzt' });
  scheduleRender();
});

function addSample(stat, value) {
  stat.sum += value;
  stat.n += 1;
  if (stat.max === null || value > stat.max) stat.max = value;
}

/** Called once per second from controlTick. */
function sampleStats(heart) {
  if (stopwatch.paused || !bikeLive()) return;
  if (heart) addSample(stats.hr, heart.bpm);
  if (values.instantaneousCadence > 0) {
    addSample(stats.cadence, values.instantaneousCadence);
    if (has(values.instantaneousSpeed)) addSample(stats.speed, values.instantaneousSpeed);
    if (has(values.instantaneousPower)) addSample(stats.power, values.instantaneousPower);
  }
}

/** Small mark in front of the value (CSS ::before); none for the current value. */
const MODE_MARK = { avg: 'Ø', max: 'MAX' };

function showStat(id, mode, currentText, stat, decimals = 0) {
  const node = $(id);
  let text = currentText;
  if (mode === 'avg') text = stat.n > 0 ? formatNumber(stat.sum / stat.n, decimals) : '–';
  if (mode === 'max') text = stat.max !== null ? formatNumber(stat.max, decimals) : '–';
  node.textContent = text;
  if (MODE_MARK[mode]) node.dataset.mark = MODE_MARK[mode];
  else delete node.dataset.mark;
}

/** What each tile shows (and the countdown length); remembered on this device. */
const VIEW_KEY = 'bike-view-v1';
const view = { cadence: 'now', hr: 'now', speed: 'now', power: 'now', energy: 'kcal', countdownMinutes: 20 };
try {
  Object.assign(view, JSON.parse(localStorage.getItem(VIEW_KEY)) ?? {});
} catch {
  // no storage (private mode): defaults
}

function setView(tile, mode) {
  view[tile] = mode;
  try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* not stored */ }
  scheduleRender();
}

/** Tapping a tile shows its next view. */
const CYCLES = {
  cadence: ['now', 'avg', 'max'],
  hr: ['now', 'avg', 'max'],
  speed: ['now', 'avg', 'max'],
  power: ['now', 'avg', 'max'],
  energy: ['kcal', 'kj'],
};

for (const tile of document.querySelectorAll('.metric[data-cycle]')) {
  const key = tile.dataset.cycle;
  const next = () => {
    const modes = CYCLES[key];
    setView(key, modes[(modes.indexOf(view[key]) + 1) % modes.length]);
  };
  tile.addEventListener('click', next);
  tile.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    next();
  });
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

/**
 * Does the bike follow the app? true once it reported a level we sent, false when a
 * sent level was not reported within FOLLOW_TIMEOUT_MS, null when unknown.
 * Observed on the Speed Race X: in training status "idle" the bike acknowledges the
 * command but ignores it; after "Quick-Start" on the console (training status
 * "manual mode") it follows.
 */
let follows = null;
let trainingStatus = null;
const TRAINING_IDLE = 0x01;
const FOLLOW_TIMEOUT_MS = 5000;

bike.addEventListener('training-status', (e) => {
  trainingStatus = e.detail.status;
  follows = null; // new mode: judge again
  // A level the bike ignored (e.g. while idle) is sent again in the new mode.
  const pendingLevel = target;
  target = null;
  if (pendingLevel !== null && trainingStatus !== TRAINING_IDLE) setLevel(pendingLevel);
  scheduleRender();
});
bike.addEventListener('control', () => scheduleRender());

function controlReady() {
  if (bike.state !== STATE.CONNECTED || !bike.controlGranted || follows === false) return false;
  return follows === true || (has(trainingStatus) && trainingStatus !== TRAINING_IDLE);
}

function controlHint() {
  if (bike.state !== STATE.CONNECTED) return '';
  if (trainingStatus === TRAINING_IDLE) return 'am Bike Quick-Start drücken';
  if (follows === false) return 'Bike folgt nicht';
  if (!bike.controlGranted) return 'keine Steuerung';
  return '';
}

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
  const preview = sliderDragging ? Number(slider.value) : null;
  show('res-target', has(preview) ? `→ ${formatNumber(preview)}`
    : pending ? `Ziel ${formatNumber(target)}` : `${formatNumber(limits.min)}–${formatNumber(max)}`);

  const ready = controlReady();
  const hint = ready ? '' : controlHint();
  $('res-ready').hidden = !ready;
  $('res-hint').hidden = !hint;
  show('res-hint', hint);

  $('res-minus').disabled = !connected || (has(current) && current <= limits.min);
  $('res-plus').disabled = !connected || (has(current) && current >= max);

  slider.disabled = !connected;
  slider.min = String(limits.min);
  slider.max = String(max);
  slider.step = String(limits.step);
  if (!sliderDragging) slider.value = String(current ?? limits.min);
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

/**
 * − / +: a tap changes one level; holding the button repeats quickly after a short
 * delay (same rhythm as the countdown's − / +). Commands are sent latest-wins, so
 * fast repetition does not pile up commands. Pointer events instead of click, so the
 * first step happens on touch-down and the repetition stops when the finger lifts
 * or slides off.
 */
function wireStepButton(button, direction) {
  let delay = null;
  let timer = null;
  const stop = () => {
    clearTimeout(delay);
    clearInterval(timer);
    delay = timer = null;
    button.removeAttribute('data-repeating');
  };
  button.addEventListener('pointerdown', (e) => {
    if (button.disabled || e.button !== 0) return;
    e.preventDefault();
    button.setPointerCapture?.(e.pointerId);
    stop();
    stepResistance(direction);
    delay = setTimeout(() => {
      timer = setInterval(() => {
        if (button.disabled) { stop(); return; }
        button.setAttribute('data-repeating', '');
        stepResistance(direction);
      }, REPEAT_MS);
    }, REPEAT_DELAY_MS);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, stop);
  // Keyboard (Enter / Space) produces a click without a pointer (detail 0).
  button.addEventListener('click', (e) => { if (e.detail === 0) stepResistance(direction); });
  // Long press must not open the context menu.
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

wireStepButton($('res-minus'), -1);
wireStepButton($('res-plus'), +1);

/** Slider: shows the target while dragging, sends it when released. */
const slider = $('res-slider');
let sliderDragging = false;
slider.addEventListener('input', () => {
  sliderDragging = true;
  scheduleRender();
});
slider.addEventListener('change', () => {
  sliderDragging = false;
  setLevel(Number(slider.value));
  control.manualChange(nowS());
  scheduleRender();
});

document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (e.key === '+' || e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); stepResistance(+1); }
  if (e.key === '-' || e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); stepResistance(-1); }
});

bike.addEventListener('status', (e) => {
  if (e.detail.state !== STATE.CONNECTED) {
    target = null;
    follows = null;
    trainingStatus = null;
  }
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
  checkIdle();
  const t = nowS();
  // A sent level that the bike does not report after a while: it ignores the commands.
  if (target !== null && !sending && performance.now() - targetAt > FOLLOW_TIMEOUT_MS) follows = false;

  const heart = currentHeartRate();
  if (heart) control.addSample(t, heart.bpm);
  sampleStats(heart);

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
  // While a zone is chosen, the closed drop-down shows the zone; opened, the first
  // entry reads STOP and ends the control (the change handler sets the zone to null).
  const first = zoneSelect.options[0];
  const firstText = control.active ? 'STOP' : 'START';
  if (first.textContent !== firstText) first.textContent = firstText;
  const tile = $('control-tile');
  tile.dataset.state = controlResult.state;
  show('control-status', controlResult.status);
}

// Also re-renders once a second so stale data is noticed when no packets arrive.
setInterval(controlTick, 1000);

// ======================================================================================
// End of session: free the bike for the next person
// ======================================================================================
//
// The bike accepts only one connection. A phone left on the handlebar with the page
// open (wake lock keeps it awake) would block the bike for the next person, so:
//   1. "Beenden" in the top bar ends the session on purpose.
//   2. After IDLE_WARN_MS without pedalling a banner counts down IDLE_GRACE_MS;
//      "Weiterfahren" or pedalling cancels it, otherwise the session ends.
//   3. With the page in the background or the screen locked nobody can see the
//      banner, so the session ends right after IDLE_WARN_MS.
//   4. Closing the page disconnects explicitly (pagehide).
// Ending a session: heart-rate control off, resistance back to the lowest level (so the
// next person does not start at level 25), both devices disconnected without automatic
// reconnect, wake lock released, values cleared, start screen shown.

const IDLE_WARN_MS = 3 * 60_000;
const IDLE_GRACE_MS = 60_000;
const END_COMMAND_TIMEOUT_MS = 2500;

let lastActiveAt = performance.now();
let ending = false;

bike.addEventListener('status', (e) => {
  // A fresh connection gets the full idle time to start pedalling.
  if (e.detail.state === STATE.CONNECTED) lastActiveAt = performance.now();
});

function sessionOpen() {
  return bike.state !== STATE.DISCONNECTED || hr.state !== STATE.DISCONNECTED;
}

function checkIdle() {
  const banner = $('idle-banner');
  if (ending || (bike.state !== STATE.CONNECTED && bike.state !== STATE.RECONNECTING)) {
    banner.hidden = true;
    return;
  }
  const idleMs = performance.now() - lastActiveAt;
  if (idleMs >= IDLE_WARN_MS + IDLE_GRACE_MS || (document.hidden && idleMs >= IDLE_WARN_MS)) {
    banner.hidden = true;
    endSession(`Nach ${Math.round(idleMs / 60_000)} Minuten ohne Treten wurde das Bike automatisch getrennt. Es ist frei für die nächste Person.`);
    return;
  }
  banner.hidden = idleMs < IDLE_WARN_MS;
  if (!banner.hidden) {
    const left = Math.max(0, Math.ceil((IDLE_WARN_MS + IDLE_GRACE_MS - idleMs) / 1000));
    show('idle-text', `Seit ${Math.floor(idleMs / 60_000)} Minuten kein Treten. Das Bike wird in ${left} s getrennt.`);
  }
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Zeitüberschreitung')), ms))]);
}

async function endSession(note) {
  if (ending) return;
  ending = true;
  log.add({ device: 'app', text: `Training beendet: ${note}` });
  try {
    if (control.active) {
      control.setZone(null, nowS());
      zoneSelect.value = '';
    }
    // Best effort: leave the bike at an easy level. A failure must not keep it connected.
    const reported = reportedLevel();
    if (bike.state === STATE.CONNECTED && has(reported) && reported > limits.min) {
      try {
        await withTimeout(bike.setResistanceLevel(limits.min, loadResistanceEncoding()), END_COMMAND_TIMEOUT_MS);
      } catch (error) {
        log.add({ level: 'warn', device: 'app', text: `Widerstand beim Beenden nicht zurückgesetzt: ${errorText(error)}` });
      }
    }
    // disconnect() also stops a running automatic reconnect.
    await Promise.allSettled([
      bike.state !== STATE.DISCONNECTED ? bike.disconnect() : null,
      hr.state !== STATE.DISCONNECTED ? hr.disconnect() : null,
    ]);
    wakeLock.disable().catch(() => {});

    for (const key of Object.keys(values)) delete values[key];
    stopwatch.paused = false;
    resetStopwatch();
    countdownMinutes = 0;
    panel.hidden = true;
    target = null;
    hrValue = null;
    lastPacketAt = 0;
    showMessage(null);
    $('idle-banner').hidden = true;

    $('intro-note').textContent = note;
    $('intro-note').hidden = false;
    $('intro').hidden = false;
  } finally {
    ending = false;
    scheduleRender();
  }
}

$('end-session').addEventListener('click', () => {
  if (confirm('Training beenden und Bike sowie Pulsuhr trennen?')) {
    endSession('Training beendet. Das Bike ist frei für die nächste Person.');
  }
});

$('idle-keep').addEventListener('click', () => {
  lastActiveAt = performance.now();
  checkIdle();
});

// Timers are throttled in the background: check as soon as the visibility changes.
document.addEventListener('visibilitychange', checkIdle);

// Page closed or left: disconnect explicitly instead of relying on the browser.
window.addEventListener('pagehide', () => {
  if (bike.state !== STATE.DISCONNECTED) bike.disconnect();
  if (hr.state !== STATE.DISCONNECTED) hr.disconnect();
});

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
  $('intro-note').hidden = true;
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
