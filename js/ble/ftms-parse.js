/**
 * Pure parsers for the Fitness Machine Service (FTMS v1.0, Bluetooth SIG).
 *
 * Every parser returns both the raw bytes and the interpreted values so the
 * diagnostics page can show them side by side. Parsers never throw on malformed
 * payloads: problems end up in `errors` (German, shown in the UI) and whatever could be
 * read is returned.
 *
 * Field descriptor used throughout:
 *   { key, label, type, scale = 1, decimals = 0, unit = '', na?, enumText? }
 *   - type:    SIG data type (uint8, sint16, uint24 …), little-endian
 *   - scale:   multiply the raw integer by this to get the physical value
 *   - na:      raw value meaning "data not available"
 *   - enumText: map raw → text for enumerations
 */
import { ByteReader, PayloadTooShortError, toHex } from './byte-reader.js';
import { CHAR, CP_OPCODE, CP_OPCODE_NAMES, CP_RESULT_TEXT } from './uuids.js';
import { formatDuration, formatNumber } from '../format.js';

// ======================================================================================
// Shared helpers
// ======================================================================================

function roundTo(value, decimals) {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

function scaleText(type, scale, unit) {
  return `${type.toUpperCase()} × ${String(scale)}${unit ? ` ${unit}` : ''}`;
}

/**
 * Read one described field, append the result to `fields` and return the physical value
 * (or null when the device marks it as "not available").
 */
function readField(reader, fields, spec) {
  const { key, label, type, scale = 1, decimals = 0, unit = '', na, enumText } = spec;
  const { raw, hex, offset } = reader.take(type);
  const available = na === undefined || raw !== na;
  const value = available ? roundTo(raw * scale, decimals) : null;
  let text;
  if (!available) text = 'nicht verfügbar';
  else if (enumText) text = enumText[raw] ?? `unbekannt (${raw})`;
  else if (unit === 's') text = `${formatNumber(value)} s (${formatDuration(value)})`;
  else text = `${formatNumber(value, decimals)}${unit ? ` ${unit}` : ''}`;
  fields.push({ key, label, type, offset, hex, raw, value, unit, scale, text, scaleText: scaleText(type, scale, unit) });
  return value;
}

function shortPayloadMessage(error) {
  return `Paket zu kurz: ${error.needed} Byte für ${error.type.toUpperCase()} an Offset ${error.offset} erwartet, nur ${error.available} vorhanden`;
}

/** Run a parse body and convert "payload too short" into a readable error entry. */
function guarded(result, reader, body) {
  try {
    body();
  } catch (error) {
    if (!(error instanceof PayloadTooShortError)) throw error;
    result.errors.push(shortPayloadMessage(error));
    return result; // the leftover bytes are the truncated field, not surplus data
  }
  if (reader.remaining > 0) {
    result.errors.push(`${reader.remaining} überzählige Byte: ${toHex(reader.rest())}`);
  }
  return result;
}

const hex8 = (n) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
const hex32 = (n) => `0x${(n >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;

// ======================================================================================
// Fitness Machine Feature (0x2ACC, read)
// ======================================================================================
//
// Payload: 8 bytes
//   bytes 0–3  UINT32  Fitness Machine Features  (which data fields the machine can report)
//   bytes 4–7  UINT32  Target Setting Features   (which targets the Control Point accepts)
// Bits not listed below are reserved for future use.

/** Fitness Machine Features, index = bit number. */
export const MACHINE_FEATURE_BITS = [
  'Durchschnittsgeschwindigkeit',          // 0 Average Speed
  'Trittfrequenz',                         // 1 Cadence
  'Gesamtdistanz',                         // 2 Total Distance
  'Steigung',                              // 3 Inclination
  'Höhengewinn',                           // 4 Elevation Gain
  'Pace',                                  // 5 Pace
  'Schrittzahl',                           // 6 Step Count
  'Widerstandsstufe',                      // 7 Resistance Level
  'Doppelschritte (Stride Count)',         // 8 Stride Count
  'Energieverbrauch',                      // 9 Expended Energy
  'Herzfrequenz',                          // 10 Heart Rate Measurement
  'Metabolisches Äquivalent (MET)',        // 11 Metabolic Equivalent
  'Verstrichene Zeit',                     // 12 Elapsed Time
  'Verbleibende Zeit',                     // 13 Remaining Time
  'Leistung (Watt)',                       // 14 Power Measurement
  'Kraft auf Band und Leistung',           // 15 Force on Belt and Power Output
  'Benutzerdaten speichern',               // 16 User Data Retention
];

/** Target Setting Features, index = bit number. */
export const TARGET_FEATURE_BITS = [
  'Zielgeschwindigkeit',                   // 0 Speed Target Setting
  'Zielsteigung',                          // 1 Inclination Target Setting
  'Zielwiderstand',                        // 2 Resistance Target Setting
  'Zielleistung (Watt)',                   // 3 Power Target Setting
  'Zielherzfrequenz',                      // 4 Heart Rate Target Setting
  'Ziel-Energieverbrauch',                 // 5 Targeted Expended Energy Configuration
  'Ziel-Schrittzahl',                      // 6 Targeted Step Number Configuration
  'Ziel-Doppelschritte',                   // 7 Targeted Stride Number Configuration
  'Zieldistanz',                           // 8 Targeted Distance Configuration
  'Ziel-Trainingszeit',                    // 9 Targeted Training Time Configuration
  'Zeit in 2 Pulszonen',                   // 10 Targeted Time in Two Heart Rate Zones
  'Zeit in 3 Pulszonen',                   // 11 Targeted Time in Three Heart Rate Zones
  'Zeit in 5 Pulszonen',                   // 12 Targeted Time in Five Heart Rate Zones
  'Indoor-Bike-Simulation',                // 13 Indoor Bike Simulation Parameters
  'Radumfang',                             // 14 Wheel Circumference Configuration
  'Spin-Down-Steuerung',                   // 15 Spin Down Control
  'Zielkadenz',                            // 16 Targeted Cadence Configuration
];

/** Bit numbers in Target Setting Features that gate Control Point commands. */
export const TARGET_FEATURE = Object.freeze({
  SPEED: 0,
  INCLINATION: 1,
  RESISTANCE: 2,
  POWER: 3,
  HEART_RATE: 4,
  SIMULATION: 13,
  WHEEL_CIRCUMFERENCE: 14,
  SPIN_DOWN: 15,
  CADENCE: 16,
});

export function hasTargetFeature(features, bit) {
  return !!features && ((features.targetBits >>> bit) & 1) === 1;
}

export function parseFeature(data) {
  const reader = new ByteReader(data);
  const result = { hex: toHex(reader.bytes), machineBits: 0, targetBits: 0, machine: [], target: [], errors: [] };
  return guarded(result, reader, () => {
    const machine = reader.take('uint32');
    const target = reader.take('uint32');
    result.machineBits = machine.raw;
    result.targetBits = target.raw;
    result.machineHex = hex32(machine.raw);
    result.targetHex = hex32(target.raw);
    const decode = (bits, labels) => labels.map((label, bit) => ({ bit, label, supported: ((bits >>> bit) & 1) === 1 }));
    result.machine = decode(machine.raw, MACHINE_FEATURE_BITS);
    result.target = decode(target.raw, TARGET_FEATURE_BITS);
    const reservedMachine = machine.raw >>> MACHINE_FEATURE_BITS.length;
    const reservedTarget = target.raw >>> TARGET_FEATURE_BITS.length;
    if (reservedMachine) result.errors.push(`Reservierte Bits in den Datenfeld-Features gesetzt: ${hex32(machine.raw & ~((1 << MACHINE_FEATURE_BITS.length) - 1))}`);
    if (reservedTarget) result.errors.push(`Reservierte Bits in den Zielwert-Features gesetzt: ${hex32(target.raw & ~((1 << TARGET_FEATURE_BITS.length) - 1))}`);
  });
}

// ======================================================================================
// Supported … Range characteristics (0x2AD4–0x2AD8, read)
// ======================================================================================
//
// Each is three fields: Minimum, Maximum, Minimum Increment.
//   Speed        0x2AD4  UINT16, UINT16, UINT16  × 0.01 km/h
//   Inclination  0x2AD5  SINT16, SINT16, UINT16  × 0.1 %
//   Resistance   0x2AD6  SINT16, SINT16, UINT16  × 0.1 (unitless)
//   Heart Rate   0x2AD7  UINT8,  UINT8,  UINT8   × 1 bpm
//   Power        0x2AD8  SINT16, SINT16, UINT16  × 1 W
//
// Note for resistance: the 0.1 resolution means a device with 32 levels should report
// e.g. 10 / 320 / 10 (→ 1.0 – 32.0, step 1.0). Some devices ignore the resolution and
// send 1 / 32 / 1; the UI detects that case.

export const RANGE_DEFS = {
  speed: { uuid: CHAR.SUPPORTED_SPEED_RANGE, label: 'Geschwindigkeit', types: ['uint16', 'uint16', 'uint16'], scale: 0.01, decimals: 2, unit: 'km/h' },
  inclination: { uuid: CHAR.SUPPORTED_INCLINATION_RANGE, label: 'Steigung', types: ['sint16', 'sint16', 'uint16'], scale: 0.1, decimals: 1, unit: '%' },
  resistance: { uuid: CHAR.SUPPORTED_RESISTANCE_LEVEL_RANGE, label: 'Widerstandsstufe', types: ['sint16', 'sint16', 'uint16'], scale: 0.1, decimals: 1, unit: '' },
  heartRate: { uuid: CHAR.SUPPORTED_HEART_RATE_RANGE, label: 'Herzfrequenz', types: ['uint8', 'uint8', 'uint8'], scale: 1, decimals: 0, unit: 'bpm' },
  power: { uuid: CHAR.SUPPORTED_POWER_RANGE, label: 'Leistung', types: ['sint16', 'sint16', 'uint16'], scale: 1, decimals: 0, unit: 'W' },
};

export function parseRange(kind, data) {
  const def = RANGE_DEFS[kind];
  const reader = new ByteReader(data);
  const result = { kind, label: def.label, unit: def.unit, hex: toHex(reader.bytes), raw: {}, fields: [], errors: [] };
  return guarded(result, reader, () => {
    const names = ['min', 'max', 'step'];
    const labels = ['Minimum', 'Maximum', 'Schrittweite'];
    names.forEach((name, i) => {
      result[name] = readField(reader, result.fields, {
        key: name, label: labels[i], type: def.types[i], scale: def.scale, decimals: def.decimals, unit: def.unit,
      });
      result.raw[name] = result.fields[i].raw;
    });
  });
}

// ======================================================================================
// Indoor Bike Data (0x2AD2, notify)
// ======================================================================================
//
// Payload: UINT16 Flags, followed by the fields whose flag bit is set, in this order.
// The fields are variable, so the offset of each field depends on the flags.
//
//  Bit  Field                       Type    Scale          Unit
//   0   Instantaneous Speed         UINT16  0.01           km/h   ← INVERTED, see below
//   1   Average Speed               UINT16  0.01           km/h
//   2   Instantaneous Cadence       UINT16  0.5            1/min
//   3   Average Cadence             UINT16  0.5            1/min
//   4   Total Distance              UINT24  1              m
//   5   Resistance Level            SINT16  1              –      (see note)
//   6   Instantaneous Power         SINT16  1              W
//   7   Average Power               SINT16  1              W
//   8   Expended Energy: Total      UINT16  1              kcal   (0xFFFF = not available)
//                        Per Hour   UINT16  1              kcal/h (0xFFFF = not available)
//                        Per Minute UINT8   1              kcal/min (0xFF = not available)
//   9   Heart Rate                  UINT8   1              bpm
//  10   Metabolic Equivalent        UINT8   0.1            MET
//  11   Elapsed Time                UINT16  1              s
//  12   Remaining Time              UINT16  1              s
//  13–15 reserved
//
// Bit 0 "More Data": unlike all other bits it is inverted. 0 means Instantaneous Speed
// IS present. 1 means the record was split over several notifications and this packet
// carries the remaining fields without speed.
//
// Resistance Level: FTMS v1.0 defines SINT16 with resolution 1 here, but resolution 0.1
// for the Supported Resistance Level Range and the Control Point. Devices are
// inconsistent, so the raw value is shown and the chart scale can be switched.

const INDOOR_BIKE_GROUPS = [
  { bit: 0, inverted: true, fields: [{ key: 'instantaneousSpeed', label: 'Geschwindigkeit', type: 'uint16', scale: 0.01, decimals: 2, unit: 'km/h' }] },
  { bit: 1, fields: [{ key: 'averageSpeed', label: 'Ø Geschwindigkeit', type: 'uint16', scale: 0.01, decimals: 2, unit: 'km/h' }] },
  { bit: 2, fields: [{ key: 'instantaneousCadence', label: 'Trittfrequenz', type: 'uint16', scale: 0.5, decimals: 1, unit: 'rpm' }] },
  { bit: 3, fields: [{ key: 'averageCadence', label: 'Ø Trittfrequenz', type: 'uint16', scale: 0.5, decimals: 1, unit: 'rpm' }] },
  { bit: 4, fields: [{ key: 'totalDistance', label: 'Distanz', type: 'uint24', scale: 1, unit: 'm' }] },
  { bit: 5, fields: [{ key: 'resistanceLevel', label: 'Widerstandsstufe', type: 'sint16', scale: 1 }] },
  { bit: 6, fields: [{ key: 'instantaneousPower', label: 'Leistung (geschätzt)', type: 'sint16', scale: 1, unit: 'W' }] },
  { bit: 7, fields: [{ key: 'averagePower', label: 'Ø Leistung (geschätzt)', type: 'sint16', scale: 1, unit: 'W' }] },
  {
    bit: 8,
    fields: [
      { key: 'totalEnergy', label: 'Energie total', type: 'uint16', scale: 1, unit: 'kcal', na: 0xffff },
      { key: 'energyPerHour', label: 'Energie pro Stunde', type: 'uint16', scale: 1, unit: 'kcal/h', na: 0xffff },
      { key: 'energyPerMinute', label: 'Energie pro Minute', type: 'uint8', scale: 1, unit: 'kcal/min', na: 0xff },
    ],
  },
  { bit: 9, fields: [{ key: 'heartRate', label: 'Herzfrequenz (vom Bike)', type: 'uint8', scale: 1, unit: 'bpm' }] },
  { bit: 10, fields: [{ key: 'metabolicEquivalent', label: 'MET', type: 'uint8', scale: 0.1, decimals: 1 }] },
  { bit: 11, fields: [{ key: 'elapsedTime', label: 'Verstrichene Zeit', type: 'uint16', scale: 1, unit: 's' }] },
  { bit: 12, fields: [{ key: 'remainingTime', label: 'Verbleibende Zeit', type: 'uint16', scale: 1, unit: 's' }] },
];

/** Field keys in specification order (used by the UI to sort merged rows). */
export const INDOOR_BIKE_FIELD_ORDER = INDOOR_BIKE_GROUPS.flatMap((g) => g.fields.map((f) => f.key));

export function parseIndoorBikeData(data) {
  const reader = new ByteReader(data);
  const result = { hex: toHex(reader.bytes), flags: null, flagsHex: '', moreData: false, fields: [], values: {}, errors: [] };
  return guarded(result, reader, () => {
    const flags = reader.take('uint16');
    result.flags = flags.raw;
    result.flagsHex = flags.hex;
    result.moreData = (flags.raw & 0x0001) === 1;
    for (const group of INDOOR_BIKE_GROUPS) {
      const bitSet = ((flags.raw >> group.bit) & 1) === 1;
      const present = group.inverted ? !bitSet : bitSet;
      if (!present) continue;
      for (const spec of group.fields) result.values[spec.key] = readField(reader, result.fields, spec);
    }
    if (flags.raw & 0xe000) result.errors.push(`Reservierte Flag-Bits gesetzt: 0x${(flags.raw & 0xe000).toString(16).toUpperCase()}`);
  });
}

// ======================================================================================
// Fitness Machine Status (0x2ADA, notify)
// ======================================================================================
//
// Payload: UINT8 Op Code, followed by op-code-specific parameters.

const MACHINE_STATUS = {
  0x01: { name: 'Reset', text: 'Zurückgesetzt' },
  0x02: {
    name: 'Fitness Machine Stopped or Paused by the User', text: 'Vom Benutzer gestoppt oder pausiert',
    params: [{ key: 'control', label: 'Art', type: 'uint8', enumText: { 1: 'Stopp', 2: 'Pause' } }],
  },
  0x03: { name: 'Fitness Machine Stopped by Safety Key', text: 'Durch Sicherheitsschlüssel gestoppt' },
  0x04: { name: 'Fitness Machine Started or Resumed by the User', text: 'Vom Benutzer gestartet oder fortgesetzt' },
  0x05: { name: 'Target Speed Changed', text: 'Zielgeschwindigkeit geändert', params: [{ key: 'speed', label: 'Ziel', type: 'uint16', scale: 0.01, decimals: 2, unit: 'km/h' }] },
  0x06: { name: 'Target Incline Changed', text: 'Zielsteigung geändert', params: [{ key: 'incline', label: 'Ziel', type: 'sint16', scale: 0.1, decimals: 1, unit: '%' }] },
  0x07: { name: 'Target Resistance Level Changed', text: 'Zielwiderstand geändert' }, // see parseTargetResistanceParam()
  0x08: { name: 'Target Power Changed', text: 'Zielleistung geändert', params: [{ key: 'power', label: 'Ziel', type: 'sint16', unit: 'W' }] },
  0x09: { name: 'Target Heart Rate Changed', text: 'Zielherzfrequenz geändert', params: [{ key: 'heartRate', label: 'Ziel', type: 'uint8', unit: 'bpm' }] },
  0x0a: { name: 'Targeted Expended Energy Changed', text: 'Ziel-Energieverbrauch geändert', params: [{ key: 'energy', label: 'Ziel', type: 'uint16', unit: 'kcal' }] },
  0x0b: { name: 'Targeted Number of Steps Changed', text: 'Ziel-Schrittzahl geändert', params: [{ key: 'steps', label: 'Ziel', type: 'uint16' }] },
  0x0c: { name: 'Targeted Number of Strides Changed', text: 'Ziel-Doppelschritte geändert', params: [{ key: 'strides', label: 'Ziel', type: 'uint16' }] },
  0x0d: { name: 'Targeted Distance Changed', text: 'Zieldistanz geändert', params: [{ key: 'distance', label: 'Ziel', type: 'uint24', unit: 'm' }] },
  0x0e: { name: 'Targeted Training Time Changed', text: 'Ziel-Trainingszeit geändert', params: [{ key: 'time', label: 'Ziel', type: 'uint16', unit: 's' }] },
  0x0f: { name: 'Targeted Time in Two Heart Rate Zones Changed', text: 'Zeit in 2 Pulszonen geändert', params: zoneParams(2) },
  0x10: { name: 'Targeted Time in Three Heart Rate Zones Changed', text: 'Zeit in 3 Pulszonen geändert', params: zoneParams(3) },
  0x11: { name: 'Targeted Time in Five Heart Rate Zones Changed', text: 'Zeit in 5 Pulszonen geändert', params: zoneParams(5) },
  0x12: {
    name: 'Indoor Bike Simulation Parameters Changed', text: 'Simulationsparameter geändert',
    params: [
      { key: 'windSpeed', label: 'Wind', type: 'sint16', scale: 0.001, decimals: 3, unit: 'm/s' },
      { key: 'grade', label: 'Steigung', type: 'sint16', scale: 0.01, decimals: 2, unit: '%' },
      { key: 'crr', label: 'Rollwiderstand Crr', type: 'uint8', scale: 0.0001, decimals: 4 },
      { key: 'cw', label: 'Luftwiderstand Cw', type: 'uint8', scale: 0.01, decimals: 2, unit: 'kg/m' },
    ],
  },
  0x13: { name: 'Wheel Circumference Changed', text: 'Radumfang geändert', params: [{ key: 'circumference', label: 'Umfang', type: 'uint16', scale: 0.1, decimals: 1, unit: 'mm' }] },
  0x14: {
    name: 'Spin Down Status', text: 'Spin-Down-Status',
    params: [{ key: 'spinDown', label: 'Status', type: 'uint8', enumText: { 1: 'angefordert', 2: 'erfolgreich', 3: 'Fehler', 4: 'nicht mehr treten' } }],
  },
  0x15: { name: 'Targeted Cadence Changed', text: 'Zielkadenz geändert', params: [{ key: 'cadence', label: 'Ziel', type: 'uint16', scale: 0.5, decimals: 1, unit: 'rpm' }] },
  0xff: { name: 'Control Permission Lost', text: 'Steuerungsberechtigung verloren' },
};

function zoneParams(n) {
  return Array.from({ length: n }, (_, i) => ({ key: `zone${i + 1}`, label: `Zone ${i + 1}`, type: 'uint16', unit: 's' }));
}

/**
 * Target Resistance Level Changed (0x07): FTMS v1.0 specifies UINT8 with resolution 0.1.
 * Several devices send SINT16 instead (like the range characteristic). We decide by the
 * remaining payload length and say so in the text, which is exactly the kind of deviation
 * this page is meant to reveal.
 */
function parseTargetResistanceParam(reader, params) {
  const type = reader.remaining >= 2 ? 'sint16' : 'uint8';
  readField(reader, params, { key: 'targetResistance', label: 'Ziel', type, scale: 0.1, decimals: 1 });
  const p = params.at(-1);
  p.text += ` (roh ${p.raw}, ${type === 'uint8' ? '1 Byte wie in FTMS 1.0' : '2 Byte, abweichend von FTMS 1.0'})`;
}

export function parseMachineStatus(data) {
  const reader = new ByteReader(data);
  const result = { hex: toHex(reader.bytes), opcode: null, opcodeHex: '', name: '', text: '', params: [], errors: [] };
  guarded(result, reader, () => {
    const op = reader.take('uint8');
    result.opcode = op.raw;
    result.opcodeHex = hex8(op.raw);
    const def = MACHINE_STATUS[op.raw];
    if (!def) {
      result.name = 'Unknown';
      result.text = `Unbekannter Status-Opcode ${result.opcodeHex}`;
      return;
    }
    result.name = def.name;
    result.text = def.text;
    if (op.raw === 0x07) parseTargetResistanceParam(reader, result.params);
    else for (const spec of def.params ?? []) readField(reader, result.params, spec);
  });
  if (result.params.length) result.text += `: ${result.params.map((p) => `${p.label} ${p.text}`).join(', ')}`;
  return result;
}

// ======================================================================================
// Training Status (0x2AD3, read + notify)
// ======================================================================================
//
// Payload: UINT8 Flags, UINT8 Training Status, optional UTF-8 string.
//   Flags bit 0: Training Status String present
//   Flags bit 1: Extended String present (string continues in a later read)

const TRAINING_STATUS_TEXT = [
  'Sonstiges', 'Leerlauf', 'Aufwärmen', 'Intervall niedrige Intensität', 'Intervall hohe Intensität',
  'Erholungsintervall', 'Isometrisch', 'Pulssteuerung', 'Fitnesstest', 'Geschwindigkeit unter Regelbereich',
  'Geschwindigkeit über Regelbereich', 'Abkühlen', 'Wattsteuerung', 'Manueller Modus (Quick Start)',
  'Vor dem Training', 'Nach dem Training',
];

export function parseTrainingStatus(data) {
  const reader = new ByteReader(data);
  const result = { hex: toHex(reader.bytes), flags: null, status: null, statusText: '', string: null, text: '', errors: [] };
  guarded(result, reader, () => {
    result.flags = reader.take('uint8').raw;
    result.status = reader.take('uint8').raw;
    result.statusText = TRAINING_STATUS_TEXT[result.status] ?? `unbekannt (${hex8(result.status)})`;
    if (result.flags & 0x01 && reader.remaining > 0) result.string = new TextDecoder().decode(reader.rest());
  });
  result.text = result.statusText + (result.string ? ` «${result.string}»` : '') + (result.flags & 0x02 ? ' (erweiterter Text vorhanden)' : '');
  return result;
}

// ======================================================================================
// Control Point response (0x2AD9, indicate)
// ======================================================================================
//
// Every write to the Control Point is answered with an indication:
//   UINT8 0x80 (Response Code), UINT8 Request Op Code, UINT8 Result Code, [parameters]
// Only Spin Down Control (0x13) returns parameters (target speed low/high).

export function parseControlPointResponse(data) {
  const reader = new ByteReader(data);
  const result = {
    hex: toHex(reader.bytes), isResponse: false, requestOpcode: null, requestName: '',
    resultCode: null, resultText: '', ok: false, paramsHex: '', errors: [],
  };
  guarded(result, reader, () => {
    const code = reader.take('uint8').raw;
    result.isResponse = code === CP_OPCODE.RESPONSE_CODE;
    if (!result.isResponse) {
      result.errors.push(`Unerwartetes erstes Byte ${hex8(code)} (0x80 erwartet)`);
      reader.rest();
      return;
    }
    result.requestOpcode = reader.take('uint8').raw;
    result.requestName = `${CP_OPCODE_NAMES[result.requestOpcode] ?? 'Unbekannt'} (${hex8(result.requestOpcode)})`;
    result.resultCode = reader.take('uint8').raw;
    result.resultText = CP_RESULT_TEXT[result.resultCode] ?? `Unbekannter Result Code ${hex8(result.resultCode)}`;
    result.ok = result.resultCode === 0x01;
    if (reader.remaining > 0) result.paramsHex = toHex(reader.rest());
  });
  return result;
}
