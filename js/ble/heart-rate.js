/**
 * Heart Rate Service client (Garmin Fenix 7 in "Broadcast Heart Rate" mode, or any
 * standard chest strap).
 *
 * Events (CustomEvent detail):
 *   heart-rate  parseHeartRateMeasurement() result
 *   sensor-info {location?, battery?}
 */
import { BleDevice, errorText } from './ble-device.js';
import { CHAR, SERVICE, uuid16 } from './uuids.js';
import { ByteReader, PayloadTooShortError, toHex } from './byte-reader.js';

const BODY_SENSOR_LOCATION = ['Sonstige', 'Brust', 'Handgelenk', 'Finger', 'Hand', 'Ohrläppchen', 'Fuss'];

/**
 * Heart Rate Measurement (0x2A37, notify).
 *
 * Payload:
 *   UINT8 Flags
 *     bit 0     Heart Rate Value Format: 0 = UINT8, 1 = UINT16
 *     bits 1–2  Sensor Contact Status:
 *                 0b00 / 0b01  contact detection not supported
 *                 0b10         supported, no contact
 *                 0b11         supported, contact detected
 *     bit 3     Energy Expended present (UINT16, kJ, cumulative since last reset)
 *     bit 4     RR-Interval(s) present (one or more UINT16, unit 1/1024 s)
 *   UINT8 or UINT16 Heart Rate (bpm)
 *   [UINT16 Energy Expended]
 *   [UINT16 RR-Interval]*  (fills the rest of the packet)
 */
export function parseHeartRateMeasurement(data) {
  const reader = new ByteReader(data);
  const result = {
    hex: toHex(reader.bytes), flags: null, format: '', heartRate: null, contact: '',
    contactDetected: null, energyKJ: null, rrMs: [], errors: [],
  };
  try {
    const flags = reader.take('uint8').raw;
    result.flags = flags;
    const is16 = (flags & 0x01) === 1;
    result.format = is16 ? 'UINT16' : 'UINT8';
    result.heartRate = reader.take(is16 ? 'uint16' : 'uint8').raw;

    const contactBits = (flags >> 1) & 0b11;
    if (contactBits === 0b11) { result.contact = 'Kontakt erkannt'; result.contactDetected = true; }
    else if (contactBits === 0b10) { result.contact = 'kein Kontakt'; result.contactDetected = false; }
    else result.contact = 'nicht unterstützt';

    if (flags & 0x08) result.energyKJ = reader.take('uint16').raw;
    if (flags & 0x10) {
      while (reader.remaining >= 2) {
        // 1/1024 s → milliseconds, rounded to 0.1 ms
        result.rrMs.push(Math.round((reader.take('uint16').raw / 1024) * 10000) / 10);
      }
    }
    if (reader.remaining > 0) result.errors.push(`${reader.remaining} überzählige Byte: ${toHex(reader.rest())}`);
  } catch (error) {
    if (!(error instanceof PayloadTooShortError)) throw error;
    result.errors.push(`Paket zu kurz an Offset ${error.offset}`);
  }
  return result;
}

export class HeartRateMonitor extends BleDevice {
  constructor({ log }) {
    super({ tag: 'hr', log });
    this.count = 0;
    this.sensorInfo = {};
  }

  requestOptions({ acceptAllDevices = false } = {}) {
    const optionalServices = [uuid16(SERVICE.HEART_RATE), uuid16(SERVICE.DEVICE_INFORMATION), uuid16(SERVICE.BATTERY)];
    if (acceptAllDevices) return { acceptAllDevices: true, optionalServices };
    return { filters: [{ services: [uuid16(SERVICE.HEART_RATE)] }], optionalServices };
  }

  async setup(server) {
    this.deviceInfo = await this.readDeviceInformation(server);
    const service = await this.q('Heart Rate (0x180D) suchen', () => server.getPrimaryService(uuid16(SERVICE.HEART_RATE)));

    this.sensorInfo = {};
    try {
      const c = await this.q('Body Sensor Location suchen', () => service.getCharacteristic(uuid16(CHAR.BODY_SENSOR_LOCATION)));
      const value = await this.q('Body Sensor Location lesen', () => c.readValue());
      const code = value.getUint8(0);
      this.sensorInfo.location = BODY_SENSOR_LOCATION[code] ?? `unbekannt (${code})`;
      this.logRx('sensor-location', value, `Sensorposition: ${this.sensorInfo.location}`);
    } catch {
      // optional
    }
    try {
      const battery = await this.q('Battery (0x180F) suchen', () => server.getPrimaryService(uuid16(SERVICE.BATTERY)));
      const c = await this.q('Battery Level suchen', () => battery.getCharacteristic(uuid16(CHAR.BATTERY_LEVEL)));
      const value = await this.q('Battery Level lesen', () => c.readValue());
      this.sensorInfo.battery = value.getUint8(0);
      this.logRx('battery', value, `Akku: ${this.sensorInfo.battery} %`);
    } catch {
      // optional, the Fenix usually does not expose it
    }
    this.emit('sensor-info', this.sensorInfo);

    let measurement;
    try {
      measurement = await this.q('Heart Rate Measurement suchen', () => service.getCharacteristic(uuid16(CHAR.HEART_RATE_MEASUREMENT)));
    } catch (error) {
      throw new Error(`Heart Rate Measurement (0x2A37) nicht gefunden: ${errorText(error)}`);
    }
    await this.subscribe(measurement, this.#onMeasurement, 'Heart Rate Measurement (0x2A37)');
  }

  snapshot() {
    return { name: this.name, id: this.device?.id ?? null, state: this.state, deviceInfo: this.deviceInfo, sensorInfo: this.sensorInfo, packets: this.count };
  }

  #onMeasurement = (event) => {
    const value = event.target.value;
    const m = parseHeartRateMeasurement(value);
    this.count++;
    const parts = [`${m.heartRate} bpm`, `Format ${m.format}`, `Kontakt: ${m.contact}`];
    if (m.energyKJ !== null) parts.push(`Energie ${m.energyKJ} kJ`);
    if (m.rrMs.length) parts.push(`RR ${m.rrMs.join(', ')} ms`);
    this.logRx('hr', value, parts.join(' · ') + (m.errors.length ? ` [${m.errors.join('; ')}]` : ''),
      { level: m.errors.length ? 'warn' : 'info', data: { hr: m.heartRate, energyKJ: m.energyKJ, rrMs: m.rrMs, contact: m.contactDetected } });
    this.emit('heart-rate', m);
  };
}
