/**
 * Common base for a Web Bluetooth peripheral: device selection, connection state,
 * serialised GATT access, notification bookkeeping and automatic reconnect.
 *
 * Subclasses implement:
 *   requestOptions(opts)          → options for navigator.bluetooth.requestDevice()
 *   async setup(server, context)  → discover services, read values, subscribe
 *   teardown()                    → drop references to characteristics, reject pending work
 *
 * Events (CustomEvent):
 *   status  ({state, attempt?, delayMs?, error?, gaveUp?})
 *   plus subclass-specific data events.
 */
import { GattQueue } from './gatt-queue.js';
import { ReconnectController } from './reconnect.js';
import { CHAR, SERVICE, uuid16 } from './uuids.js';
import { toHex } from './byte-reader.js';

export const STATE = Object.freeze({
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  RECONNECTING: 'reconnecting',
});

export class BleDevice extends EventTarget {
  /** True while the user wants the device connected (set after the first successful connect). */
  #wantConnected = false;
  /** Active notification listeners, removed on every disconnect. */
  #subscriptions = [];

  constructor({ tag, log }) {
    super();
    this.tag = tag;
    this.log = log;
    this.device = null;
    this.server = null;
    this.state = STATE.DISCONNECTED;
    this.deviceInfo = null;
    this.queue = new GattQueue({ timeoutMs: 5000 });

    this.reconnect = new ReconnectController({
      attempt: async () => {
        await this.#connectAndSetup({ reconnect: true });
        // The user pressed "Trennen" while this attempt was running: undo it.
        if (!this.#wantConnected && this.device.gatt.connected) this.device.gatt.disconnect();
      },
    });
    this.reconnect.addEventListener('attempt', (e) => {
      const { attempt, delayMs, maxAttempts } = e.detail;
      this.#setState(STATE.RECONNECTING, e.detail);
      this.logEvent('info', `Neuverbindung: Versuch ${attempt}/${maxAttempts} in ${delayMs / 1000} s`);
    });
    this.reconnect.addEventListener('failure', (e) => {
      this.logEvent('warn', `Neuverbindung Versuch ${e.detail.attempt} fehlgeschlagen: ${errorText(e.detail.error)}`);
    });
    this.reconnect.addEventListener('success', (e) => {
      this.logEvent('info', `Neu verbunden (Versuch ${e.detail.attempt})`);
      this.#setState(STATE.CONNECTED);
    });
    this.reconnect.addEventListener('giveup', (e) => {
      this.#wantConnected = false;
      this.logEvent('error', `Neuverbindung nach ${e.detail.attempts} Versuchen aufgegeben`);
      this.#setState(STATE.DISCONNECTED, { gaveUp: true });
    });
  }

  get name() {
    return this.device?.name ?? null;
  }

  // ----- To be implemented by subclasses ---------------------------------------------

  requestOptions() {
    throw new Error('requestOptions() not implemented');
  }

  async setup() {
    throw new Error('setup() not implemented');
  }

  teardown() {}

  // ----- Public API -------------------------------------------------------------------

  /**
   * Open the browser's device chooser. Must run directly inside a click/tap handler,
   * before any other await: Chrome requires a user gesture for requestDevice().
   */
  async request(options = {}) {
    const device = await navigator.bluetooth.requestDevice(this.requestOptions(options));
    if (this.device !== device) {
      if (this.device) {
        this.device.removeEventListener('gattserverdisconnected', this.#onDisconnected);
        this.#wantConnected = false;
        this.reconnect.stop();
        if (this.device.gatt.connected) this.device.gatt.disconnect();
      }
      device.addEventListener('gattserverdisconnected', this.#onDisconnected);
      this.device = device;
    }
    this.logEvent('info', `Gerät ausgewählt: ${device.name ?? '(ohne Name)'} (ID ${device.id})`);
    return device;
  }

  /** Connect to the selected device and run the subclass setup. */
  async connect() {
    if (!this.device) throw new Error('Kein Gerät ausgewählt');
    this.reconnect.stop();
    this.#setState(STATE.CONNECTING);
    try {
      await this.#connectAndSetup({ reconnect: false });
      this.#wantConnected = true;
      this.logEvent('info', 'Verbunden und eingerichtet');
      this.#setState(STATE.CONNECTED);
    } catch (error) {
      this.#wantConnected = false;
      this.#cleanup();
      if (this.device.gatt.connected) this.device.gatt.disconnect();
      this.logEvent('error', `Verbindung fehlgeschlagen: ${errorText(error)}`);
      this.#setState(STATE.DISCONNECTED, { error });
      throw error;
    }
  }

  /** Disconnect on purpose: no automatic reconnect. */
  async disconnect() {
    this.#wantConnected = false;
    this.reconnect.stop();
    this.logEvent('info', 'Manuell getrennt');
    if (this.device?.gatt.connected) {
      this.device.gatt.disconnect(); // fires gattserverdisconnected → #onDisconnected
    } else {
      this.#cleanup();
      this.#setState(STATE.DISCONNECTED);
    }
  }

  // ----- Helpers for subclasses -------------------------------------------------------

  /** Run a GATT operation through the serialising queue. */
  q(label, fn, options) {
    return this.queue.enqueue(label, fn, options);
  }

  /**
   * Register a value listener and enable notifications/indications.
   * The listener is attached *before* startNotifications() so the first value is not missed.
   * For characteristics with the "indicate" property, Chrome writes 0x0002 to the CCCD
   * (indications) instead of 0x0001 (notifications) automatically.
   */
  async subscribe(characteristic, handler, label) {
    characteristic.addEventListener('characteristicvaluechanged', handler);
    this.#subscriptions.push({ characteristic, handler });
    await this.q(`${label}: Benachrichtigungen aktivieren`, () => characteristic.startNotifications());
    const kind = characteristic.properties.indicate && !characteristic.properties.notify ? 'Indications' : 'Notifications';
    this.logEvent('info', `${label}: ${kind} aktiv`);
  }

  /** Read the optional Device Information Service (manufacturer, model, firmware …). */
  async readDeviceInformation(server) {
    const fields = [
      [CHAR.MANUFACTURER_NAME, 'Hersteller'],
      [CHAR.MODEL_NUMBER, 'Modell'],
      [CHAR.HARDWARE_REVISION, 'Hardware'],
      [CHAR.FIRMWARE_REVISION, 'Firmware'],
      [CHAR.SOFTWARE_REVISION, 'Software'],
    ];
    let service;
    try {
      service = await this.q('Device Information (0x180A) suchen', () => server.getPrimaryService(uuid16(SERVICE.DEVICE_INFORMATION)));
    } catch {
      this.logEvent('info', 'Kein Device-Information-Dienst (0x180A) verfügbar');
      return null;
    }
    const info = {};
    for (const [uuid, label] of fields) {
      try {
        const c = await this.q(`${label} suchen`, () => service.getCharacteristic(uuid16(uuid)));
        const value = await this.q(`${label} lesen`, () => c.readValue());
        // Strings are UTF-8; some devices pad with NUL bytes.
        info[label] = new TextDecoder().decode(value).replace(/\0+$/, '').trim();
      } catch {
        // Optional characteristic, absent on many devices.
      }
    }
    this.logEvent('info', `Geräteinfo: ${Object.entries(info).map(([k, v]) => `${k} «${v}»`).join(', ') || 'keine Angaben'}`, { data: info });
    return info;
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  logEvent(level, text, extra = {}) {
    this.log.add({ level, device: this.tag, type: 'event', text, ...extra });
  }

  /** Log received bytes (notification, indication or read). */
  logRx(type, data, text, extra = {}) {
    this.log.add({ level: 'info', device: this.tag, dir: 'rx', type, hex: toHex(data), text, ...extra });
  }

  /** Log bytes written to the device. */
  logTx(type, data, text, extra = {}) {
    this.log.add({ level: 'info', device: this.tag, dir: 'tx', type, hex: toHex(data), text, ...extra });
  }

  // ----- Internals --------------------------------------------------------------------

  async #connectAndSetup(context) {
    this.#cleanup();
    this.server = await this.q('GATT verbinden', () => this.device.gatt.connect(), { timeoutMs: 20000 });
    try {
      await this.setup(this.server, context);
    } catch (error) {
      if (this.device.gatt.connected) this.device.gatt.disconnect();
      throw error;
    }
  }

  #onDisconnected = () => {
    this.logEvent('warn', 'Verbindung getrennt (gattserverdisconnected)');
    this.queue.clear('Verbindung getrennt');
    this.#cleanup();
    // A reconnect attempt that failed half-way disconnects itself; the loop continues.
    if (this.reconnect.running) return;
    if (this.#wantConnected) {
      this.reconnect.start();
    } else if (this.state !== STATE.CONNECTING) {
      this.#setState(STATE.DISCONNECTED);
    }
  };

  #cleanup() {
    for (const { characteristic, handler } of this.#subscriptions) {
      characteristic.removeEventListener('characteristicvaluechanged', handler);
    }
    this.#subscriptions = [];
    this.teardown();
  }

  #setState(state, detail = {}) {
    this.state = state;
    this.emit('status', { state, ...detail });
  }
}

/** Compact "Name: message" text for errors (DOMException names are informative). */
export function errorText(error) {
  if (error === undefined || error === null) return 'unbekannter Fehler';
  // Some Web Bluetooth browsers for iOS (Bluefy) reject with a bare value such as 2
  // instead of a DOMException.
  if (typeof error !== 'object') return `Rohfehler ${JSON.stringify(error)} (${typeof error}, kein Standardfehler)`;
  return error.name && error.name !== 'Error' ? `${error.name}: ${error.message}` : error.message ?? String(error);
}
