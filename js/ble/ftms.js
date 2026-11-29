/**
 * Fitness Machine Service client for an indoor bike (Hammer Speed Race X).
 *
 * Setup order after connecting:
 *   1. Device Information (optional)
 *   2. Discover all FTMS characteristics and log their properties
 *   3. Read Fitness Machine Feature (0x2ACC) and the Supported … Range characteristics
 *   4. Enable Control Point indications (0x2AD9) FIRST: the response to every command
 *      arrives as an indication, so they must be on before the first write
 *   5. Subscribe to Fitness Machine Status (0x2ADA), Training Status (0x2AD3) and
 *      Indoor Bike Data (0x2AD2)
 *   6. Request Control (0x00), optionally re-apply the last resistance after a reconnect
 *
 * Events (CustomEvent detail):
 *   characteristics  [{uuid, short, name, properties}]
 *   features         parseFeature() result
 *   ranges           {resistance?, power?, …} parseRange() results
 *   indoor-bike-data parseIndoorBikeData() result
 *   machine-status   parseMachineStatus() result
 *   training-status  parseTrainingStatus() result
 *   cp-response      parseControlPointResponse() result
 *   resistance-set   {level, raw, ok, response}
 *   resistance-change {from, to, commanded, msSinceCommand, setpoint}
 *   control          {granted}
 */
import { BleDevice, errorText } from './ble-device.js';
import { CHAR, CP_OPCODE, SERVICE, charName, describeProperties, normalizeUuid, shortUuid, uuid16 } from './uuids.js';
import {
  RANGE_DEFS, parseControlPointResponse, parseFeature, parseIndoorBikeData, parseMachineStatus,
  parseRange, parseTrainingStatus,
} from './ftms-parse.js';
import { sint16Bytes, toHex } from './byte-reader.js';
import { formatNumber } from '../format.js';

/** How long to wait for the Control Point indication after a write. */
const CP_RESPONSE_TIMEOUT_MS = 3000;
/** A reported resistance change within this time after a command counts as "commanded". */
const COMMAND_GRACE_MS = 3000;

/**
 * Encode "Set Target Resistance Level" (op code 0x04).
 *
 * FTMS v1.0 defines the parameter as UINT8, unitless, resolution 0.1, so level 12 is
 * sent as 120 (0x78). With UINT8 that limits the level to 25.5, which does not fit a
 * 32-level bike; many devices therefore expect SINT16 (like the range characteristic)
 * or ignore the resolution and take the level as is. Both axes are selectable:
 *   format: 'uint8' | 'sint16'  (SINT16 is little-endian)
 *   scale:  'x10' (resolution 0.1, spec) | 'raw' (level unchanged)
 *
 * @returns {{bytes: Uint8Array, raw: number}}
 * @throws Error with a German message when the value does not fit the chosen format.
 */
export function encodeResistanceLevel(level, { format = 'uint8', scale = 'x10' } = {}) {
  const raw = Math.round(scale === 'x10' ? level * 10 : level);
  if (format === 'uint8') {
    if (raw < 0 || raw > 255) {
      throw new Error(`Parameter ${raw} passt nicht in UINT8 (0–255). Format SINT16 oder Skalierung «Rohwert» wählen.`);
    }
    return { bytes: Uint8Array.of(CP_OPCODE.SET_TARGET_RESISTANCE_LEVEL, raw), raw };
  }
  if (raw < -32768 || raw > 32767) throw new Error(`Parameter ${raw} passt nicht in SINT16.`);
  return { bytes: Uint8Array.of(CP_OPCODE.SET_TARGET_RESISTANCE_LEVEL, ...sint16Bytes(raw)), raw };
}

/**
 * Usable resistance levels from the Supported Resistance Level Range (0x2AD6).
 * Spec: values × 0.1 (Speed Race X: raw 10–320, step 10 → levels 1–32, step 1).
 * If the factor gives an implausibly small range (max < 5), the device most likely
 * ignores the resolution, so the raw values are used instead.
 * @returns {{min, max, step, source: 'default'|'scaled'|'raw'}}
 */
export function resistanceLimits(range) {
  if (!range || range.max === undefined) return { min: 1, max: 32, step: 1, source: 'default' };
  if (range.max >= 5) return { min: range.min, max: range.max, step: range.step > 0 ? range.step : 1, source: 'scaled' };
  return { min: range.raw.min, max: range.raw.max, step: range.raw.step > 0 ? range.raw.step : 1, source: 'raw' };
}

export class FtmsBike extends BleDevice {
  #chars = new Map();
  #pendingResponse = null;

  constructor({ log }) {
    super({ tag: 'bike', log });
    this.options = { autoRequestControl: true, restoreResistance: true };
    this.features = null;
    this.ranges = {};
    this.characteristicList = [];
    this.controlGranted = false;
    this.ibdCount = 0;
    /** Last successfully applied resistance: {level, encoding}. Survives reconnects. */
    this.lastResistance = null;
    this.lastCommandAt = 0;
    this.lastReportedResistance = null;
  }

  requestOptions({ acceptAllDevices = false } = {}) {
    const optionalServices = [uuid16(SERVICE.FITNESS_MACHINE), uuid16(SERVICE.DEVICE_INFORMATION)];
    if (acceptAllDevices) return { acceptAllDevices: true, optionalServices };
    return { filters: [{ services: [uuid16(SERVICE.FITNESS_MACHINE)] }], optionalServices };
  }

  async setup(server, { reconnect }) {
    this.deviceInfo = await this.readDeviceInformation(server);

    const service = await this.q('Fitness Machine (0x1826) suchen', () => server.getPrimaryService(uuid16(SERVICE.FITNESS_MACHINE)));
    let chars = [];
    try {
      chars = await this.q('Charakteristiken auflisten', () => service.getCharacteristics());
    } catch (error) {
      this.logEvent('warn', `Charakteristiken auflisten fehlgeschlagen: ${errorText(error)}`);
    }
    // Key by the canonical form: Bluefy (iOS) reports "2AD2" instead of the 128-bit string.
    this.#chars = new Map(chars.map((c) => [normalizeUuid(c.uuid), c]));

    // Fallback: ask for each needed characteristic directly if the list lacks it.
    const needed = [CHAR.FEATURE, CHAR.INDOOR_BIKE_DATA, CHAR.CONTROL_POINT, CHAR.MACHINE_STATUS,
      CHAR.TRAINING_STATUS, ...Object.values(RANGE_DEFS).map((d) => d.uuid)];
    for (const short of needed) {
      if (this.#chars.has(uuid16(short))) continue;
      try {
        const c = await this.q(`${charName(uuid16(short))} einzeln suchen`, () => service.getCharacteristic(uuid16(short)));
        this.#chars.set(uuid16(short), c);
        chars.push(c);
      } catch {
        // Not offered by this device.
      }
    }

    this.characteristicList = chars.map((c) => ({
      uuid: normalizeUuid(c.uuid), reported: c.uuid, short: shortUuid(c.uuid), name: charName(c.uuid), properties: describeProperties(c.properties),
    }));
    this.logEvent('info', `Gefundene Charakteristiken: ${this.characteristicList.map((c) => `${c.short} ${c.name} [${c.properties.join(', ')}]`).join('; ')}`,
      { data: this.characteristicList });
    this.emit('characteristics', this.characteristicList);

    await this.#readFeatures();
    await this.#readRanges();

    // Control Point: indications on before any write (step 4 above).
    const cp = this.#char(CHAR.CONTROL_POINT);
    if (cp) await this.subscribe(cp, this.#onControlPoint, 'Control Point (0x2AD9)');
    else this.logEvent('warn', 'Kein Control Point (0x2AD9): Widerstand kann nicht gesteuert werden');

    const status = this.#char(CHAR.MACHINE_STATUS);
    if (status) await this.subscribe(status, this.#onMachineStatus, 'Fitness Machine Status (0x2ADA)');

    const training = this.#char(CHAR.TRAINING_STATUS);
    if (training) {
      if (training.properties.read) {
        try {
          const value = await this.q('Training Status lesen', () => training.readValue());
          this.#handleTrainingStatus(value, 'read');
        } catch (error) {
          this.logEvent('warn', `Training Status lesen fehlgeschlagen: ${errorText(error)}`);
        }
      }
      if (training.properties.notify) await this.subscribe(training, this.#onTrainingStatus, 'Training Status (0x2AD3)');
    }

    const ibd = this.#char(CHAR.INDOOR_BIKE_DATA);
    if (!ibd) throw new Error('Indoor Bike Data (0x2AD2) nicht gefunden: Ist das Gerät ein Indoor-Bike?');
    await this.subscribe(ibd, this.#onIndoorBikeData, 'Indoor Bike Data (0x2AD2)');

    if (cp && this.options.autoRequestControl) {
      try {
        await this.requestControl();
      } catch (error) {
        this.logEvent('warn', `Steuerung anfordern fehlgeschlagen: ${errorText(error)}`);
      }
    }
    if (cp && reconnect && this.options.restoreResistance && this.lastResistance) {
      const { level, encoding } = this.lastResistance;
      this.logEvent('info', `Stelle letzten Widerstand wieder her: ${formatNumber(level, 1)}`);
      try {
        await this.setResistanceLevel(level, encoding);
      } catch (error) {
        this.logEvent('warn', `Widerstand wiederherstellen fehlgeschlagen: ${errorText(error)}`);
      }
    }
  }

  teardown() {
    this.#chars = new Map();
    this.controlGranted = false;
    this.lastReportedResistance = null;
    const pending = this.#pendingResponse;
    if (pending) {
      clearTimeout(pending.timer);
      this.#pendingResponse = null;
      pending.reject(new Error('Verbindung getrennt, bevor der Control Point geantwortet hat'));
    }
  }

  // ----- Control Point commands -------------------------------------------------------

  requestControl() {
    return this.sendCommand([CP_OPCODE.REQUEST_CONTROL], 'Request Control (0x00)');
  }

  reset() {
    return this.sendCommand([CP_OPCODE.RESET], 'Reset (0x01)');
  }

  startOrResume() {
    return this.sendCommand([CP_OPCODE.START_OR_RESUME], 'Start or Resume (0x07)');
  }

  /** Stop or Pause (0x08): parameter UINT8 0x01 = stop, 0x02 = pause. */
  stopOrPause(pause = false) {
    return this.sendCommand([CP_OPCODE.STOP_OR_PAUSE, pause ? 0x02 : 0x01], pause ? 'Pause (0x08 02)' : 'Stop (0x08 01)');
  }

  async setResistanceLevel(level, encoding) {
    const { bytes, raw } = encodeResistanceLevel(level, encoding);
    const label = `Set Target Resistance Level ${formatNumber(level, 1)} → Parameter ${raw} (${encoding.format.toUpperCase()}, ${encoding.scale === 'x10' ? '× 10' : 'Rohwert'})`;
    this.lastCommandAt = performance.now();
    let response;
    try {
      response = await this.sendCommand(bytes, label);
    } catch (error) {
      this.emit('resistance-set', { level, raw, ok: false, error });
      throw error;
    }
    this.lastCommandAt = performance.now();
    if (response.ok) this.lastResistance = { level, encoding: { ...encoding } };
    this.emit('resistance-set', { level, raw, ok: response.ok, response });
    return response;
  }

  /** Set Target Power (0x05): SINT16, resolution 1 W. */
  setTargetPower(watts) {
    const w = Math.round(watts);
    return this.sendCommand([CP_OPCODE.SET_TARGET_POWER, ...sint16Bytes(w)], `Set Target Power ${w} W (0x05)`);
  }

  /**
   * Set Indoor Bike Simulation Parameters (0x11):
   *   SINT16 wind speed  × 0.001 m/s
   *   SINT16 grade       × 0.01 %
   *   UINT8  Crr         × 0.0001
   *   UINT8  Cw          × 0.01 kg/m
   */
  setSimulation({ windSpeed = 0, grade = 0, crr = 0.004, cw = 0.51 }) {
    const bytes = [
      CP_OPCODE.SET_INDOOR_BIKE_SIMULATION,
      ...sint16Bytes(Math.round(windSpeed * 1000)),
      ...sint16Bytes(Math.round(grade * 100)),
      clampByte(Math.round(crr * 10000)),
      clampByte(Math.round(cw * 100)),
    ];
    return this.sendCommand(bytes, `Indoor Bike Simulation: Steigung ${grade} %, Wind ${windSpeed} m/s, Crr ${crr}, Cw ${cw} (0x11)`);
  }

  /** Send arbitrary bytes for experiments. */
  sendRaw(bytes) {
    return this.sendCommand(bytes, `Rohbefehl ${toHex(bytes)}`);
  }

  /**
   * Write a command and wait for its indication (0x80, op code, result).
   * Runs as one task in the GATT queue, so commands never overlap.
   * @returns {Promise<object>} parseControlPointResponse() result
   */
  async sendCommand(bytes, label) {
    const cp = this.#char(CHAR.CONTROL_POINT);
    if (!cp || !this.device?.gatt.connected) throw new Error('Control Point nicht verfügbar (nicht verbunden?)');
    const data = Uint8Array.from(bytes);
    const opcode = data[0];
    try {
      return await this.q(`Control Point: ${label}`, async () => {
        // Register the waiter before writing: the indication can arrive before
        // writeValueWithResponse() resolves.
        let pending;
        const response = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (this.#pendingResponse === pending) this.#pendingResponse = null;
            reject(new Error(`Keine Antwort vom Control Point innerhalb von ${CP_RESPONSE_TIMEOUT_MS / 1000} s («${label}»)`));
          }, CP_RESPONSE_TIMEOUT_MS);
          pending = { opcode, resolve, reject, timer };
          this.#pendingResponse = pending;
        });
        this.logTx('cp-write', data, `Befehl: ${label}`);
        try {
          await (cp.writeValueWithResponse ? cp.writeValueWithResponse(data) : cp.writeValue(data));
        } catch (error) {
          clearTimeout(pending.timer);
          if (this.#pendingResponse === pending) this.#pendingResponse = null;
          throw error;
        }
        return response;
      }, { timeoutMs: CP_RESPONSE_TIMEOUT_MS + 2000 });
    } catch (error) {
      this.logEvent('error', `Befehl fehlgeschlagen («${label}»): ${errorText(error)}`);
      throw error;
    }
  }

  /** Serializable summary for the JSON export. */
  snapshot() {
    return {
      name: this.name,
      id: this.device?.id ?? null,
      state: this.state,
      deviceInfo: this.deviceInfo,
      characteristics: this.characteristicList,
      features: this.features && {
        hex: this.features.hex,
        machineBits: this.features.machineHex,
        targetBits: this.features.targetHex,
        machineSupported: this.features.machine.filter((f) => f.supported).map((f) => `${f.bit}: ${f.label}`),
        targetSupported: this.features.target.filter((f) => f.supported).map((f) => `${f.bit}: ${f.label}`),
      },
      ranges: Object.fromEntries(Object.entries(this.ranges).map(([k, r]) => [k, { hex: r.hex, raw: r.raw, min: r.min, max: r.max, step: r.step }])),
      controlGranted: this.controlGranted,
      lastResistance: this.lastResistance,
      indoorBikeDataPackets: this.ibdCount,
    };
  }

  // ----- Reading static information ---------------------------------------------------

  async #readFeatures() {
    const c = this.#char(CHAR.FEATURE);
    if (!c) {
      this.features = null;
      this.logEvent('warn', 'Fitness Machine Feature (0x2ACC) fehlt');
      return;
    }
    const value = await this.q('Fitness Machine Feature lesen', () => c.readValue());
    this.features = parseFeature(value);
    const on = (list) => list.filter((f) => f.supported).map((f) => f.label).join(', ') || 'keine';
    this.logRx('feature', value, `Features: Datenfelder ${this.features.machineHex} (${on(this.features.machine)}); Zielwerte ${this.features.targetHex} (${on(this.features.target)})`,
      { data: { machineBits: this.features.machineHex, targetBits: this.features.targetHex }, level: this.features.errors.length ? 'warn' : 'info' });
    this.emit('features', this.features);
  }

  async #readRanges() {
    this.ranges = {};
    for (const [kind, def] of Object.entries(RANGE_DEFS)) {
      const c = this.#char(def.uuid);
      if (!c) continue;
      try {
        const value = await this.q(`${def.label}-Bereich lesen`, () => c.readValue());
        const range = parseRange(kind, value);
        this.ranges[kind] = range;
        this.logRx('range', value, `Bereich ${def.label}: ${range.fields.map((f) => `${f.label} ${f.text} (roh ${f.raw})`).join(', ')}`,
          { data: { kind, raw: range.raw, min: range.min, max: range.max, step: range.step } });
      } catch (error) {
        this.logEvent('warn', `${def.label}-Bereich lesen fehlgeschlagen: ${errorText(error)}`);
      }
    }
    if (!this.ranges.resistance) this.logEvent('warn', 'Supported Resistance Level Range (0x2AD6) fehlt oder ist nicht lesbar');
    this.emit('ranges', this.ranges);
  }

  // ----- Notification handlers --------------------------------------------------------

  #onControlPoint = (event) => {
    const value = event.target.value;
    const response = parseControlPointResponse(value);
    const text = response.isResponse
      ? `Antwort: ${response.requestName} → ${response.resultText}${response.paramsHex ? ` (Parameter ${response.paramsHex})` : ''}`
      : `Unerwartete Indication: ${response.errors.join('; ')}`;
    this.logRx('cp-response', value, text, { level: response.ok ? 'info' : 'warn', data: response });

    if (response.isResponse && response.requestOpcode === CP_OPCODE.REQUEST_CONTROL) {
      this.controlGranted = response.ok;
      this.emit('control', { granted: this.controlGranted });
    }
    const pending = this.#pendingResponse;
    if (pending && response.isResponse && response.requestOpcode === pending.opcode) {
      clearTimeout(pending.timer);
      this.#pendingResponse = null;
      pending.resolve(response);
    }
    this.emit('cp-response', response);
  };

  #onMachineStatus = (event) => {
    const value = event.target.value;
    const status = parseMachineStatus(value);
    const warn = status.opcode === 0xff || status.errors.length > 0;
    this.logRx('machine-status', value, `Status ${status.opcodeHex}: ${status.text}${status.errors.length ? ` [${status.errors.join('; ')}]` : ''}`,
      { level: warn ? 'warn' : 'info', data: { opcode: status.opcode, params: status.params.map((p) => ({ key: p.key, raw: p.raw, value: p.value })) } });
    if (status.opcode === 0xff) {
      this.controlGranted = false;
      this.emit('control', { granted: false });
    }
    this.emit('machine-status', status);
  };

  #onTrainingStatus = (event) => this.#handleTrainingStatus(event.target.value, 'notify');

  #handleTrainingStatus(value, source) {
    const status = parseTrainingStatus(value);
    this.logRx('training-status', value, `Training Status (${source === 'read' ? 'gelesen' : 'gemeldet'}): ${status.text}`, { data: { status: status.status, string: status.string } });
    this.emit('training-status', status);
  }

  #onIndoorBikeData = (event) => {
    const value = event.target.value;
    const data = parseIndoorBikeData(value);
    this.ibdCount++;
    const summary = data.fields.map((f) => `${f.label} ${f.text}`).join(' · ') || 'keine Felder';
    this.logRx('ibd', value, `Flags ${data.flagsHex}${data.moreData ? ' (More Data)' : ''}: ${summary}${data.errors.length ? ` [${data.errors.join('; ')}]` : ''}`,
      { level: data.errors.length ? 'warn' : 'info', data: data.values });
    this.#trackResistance(data.values.resistanceLevel);
    this.emit('indoor-bike-data', data);
  };

  /**
   * Watch the resistance reported in Indoor Bike Data. A change shortly after our own
   * command is expected; a change without a recent command is logged as a warning
   * because that is the "resistance drops back" behaviour seen in Zwift.
   */
  #trackResistance(reported) {
    if (reported === undefined || reported === null) return;
    const previous = this.lastReportedResistance;
    this.lastReportedResistance = reported;
    if (previous === null || previous === reported) return;

    const hasCommand = this.lastCommandAt > 0;
    const msSinceCommand = hasCommand ? Math.round(performance.now() - this.lastCommandAt) : null;
    const commanded = hasCommand && msSinceCommand <= COMMAND_GRACE_MS;
    const setpoint = this.lastResistance?.level ?? null;
    const detail = { from: previous, to: reported, commanded, msSinceCommand, setpoint };

    if (commanded) {
      this.logEvent('info', `Gemeldeter Widerstand ${previous} → ${reported} (${msSinceCommand} ms nach Befehl)`, { type: 'resistance-change', data: detail });
    } else {
      const context = hasCommand
        ? `letzter Befehl vor ${formatNumber(msSinceCommand / 1000, 1)} s, Sollwert ${setpoint === null ? '–' : formatNumber(setpoint, 1)}`
        : 'noch kein Befehl gesendet';
      this.logEvent('warn', `Widerstand ohne Befehl geändert: ${previous} → ${reported} (${context})`, { type: 'resistance-drift', data: detail });
    }
    this.emit('resistance-change', detail);
  }

  #char(short) {
    return this.#chars.get(uuid16(short)) ?? null;
  }
}

function clampByte(n) {
  return Math.min(255, Math.max(0, n));
}
