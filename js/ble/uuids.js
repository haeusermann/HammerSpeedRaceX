/**
 * Bluetooth identifiers used by the app.
 *
 * Chrome accepts 16-bit SIG-assigned UUIDs as plain numbers (e.g. 0x1826) in
 * requestDevice() filters and getPrimaryService()/getCharacteristic(). Bluefy (iOS)
 * rejected the device chooser with a bare "2", possibly because of the numbers, so
 * every call passes the full 128-bit string from uuid16() instead; that form is valid
 * in every Web Bluetooth implementation.
 * Characteristic objects, however, report their UUID as the full 128-bit string
 * ("00002ad2-0000-1000-8000-00805f9b34fb"), so we need helpers to convert both ways.
 */

/** Bluetooth Base UUID suffix used to expand 16-bit UUIDs to 128 bit. */
const BASE_UUID_SUFFIX = '-0000-1000-8000-00805f9b34fb';

/** Expand a 16-bit UUID (number) to its canonical lower-case 128-bit string. */
export function uuid16(short) {
  return `0000${short.toString(16).padStart(4, '0')}${BASE_UUID_SUFFIX}`;
}

/**
 * Bring a UUID reported by the browser into the canonical lower-case 128-bit form.
 * Chrome reports "00002ad2-0000-1000-8000-00805f9b34fb"; Bluefy on iOS passes on the
 * CoreBluetooth form, which is "2AD2" for SIG-assigned UUIDs and upper case otherwise.
 */
export function normalizeUuid(uuid) {
  const text = String(uuid).trim().toLowerCase();
  if (/^[0-9a-f]{4}$/.test(text)) return `0000${text}${BASE_UUID_SUFFIX}`;
  if (/^[0-9a-f]{8}$/.test(text)) return `${text}${BASE_UUID_SUFFIX}`;
  return text;
}

/**
 * Shorten a canonical 128-bit UUID string to "0x2AD2" form when it is based on the
 * Bluetooth Base UUID; vendor-specific UUIDs are returned unchanged.
 */
export function shortUuid(uuid) {
  const match = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(normalizeUuid(uuid));
  return match ? `0x${match[1].toUpperCase()}` : uuid;
}

export const SERVICE = Object.freeze({
  FITNESS_MACHINE: 0x1826,
  HEART_RATE: 0x180d,
  DEVICE_INFORMATION: 0x180a,
  BATTERY: 0x180f,
});

export const CHAR = Object.freeze({
  // Fitness Machine Service (FTMS v1.0)
  FEATURE: 0x2acc,
  TREADMILL_DATA: 0x2acd,
  CROSS_TRAINER_DATA: 0x2ace,
  STEP_CLIMBER_DATA: 0x2acf,
  STAIR_CLIMBER_DATA: 0x2ad0,
  ROWER_DATA: 0x2ad1,
  INDOOR_BIKE_DATA: 0x2ad2,
  TRAINING_STATUS: 0x2ad3,
  SUPPORTED_SPEED_RANGE: 0x2ad4,
  SUPPORTED_INCLINATION_RANGE: 0x2ad5,
  SUPPORTED_RESISTANCE_LEVEL_RANGE: 0x2ad6,
  SUPPORTED_HEART_RATE_RANGE: 0x2ad7,
  SUPPORTED_POWER_RANGE: 0x2ad8,
  CONTROL_POINT: 0x2ad9,
  MACHINE_STATUS: 0x2ada,
  // Heart Rate Service
  HEART_RATE_MEASUREMENT: 0x2a37,
  BODY_SENSOR_LOCATION: 0x2a38,
  // Battery Service
  BATTERY_LEVEL: 0x2a19,
  // Device Information Service (Serial Number 0x2A25 is on Chrome's read blocklist, so omitted)
  MANUFACTURER_NAME: 0x2a29,
  MODEL_NUMBER: 0x2a24,
  HARDWARE_REVISION: 0x2a27,
  FIRMWARE_REVISION: 0x2a26,
  SOFTWARE_REVISION: 0x2a28,
});

/** Human-readable characteristic names (SIG names, kept in English for log readability). */
const CHAR_NAMES = {
  [CHAR.FEATURE]: 'Fitness Machine Feature',
  [CHAR.TREADMILL_DATA]: 'Treadmill Data',
  [CHAR.CROSS_TRAINER_DATA]: 'Cross Trainer Data',
  [CHAR.STEP_CLIMBER_DATA]: 'Step Climber Data',
  [CHAR.STAIR_CLIMBER_DATA]: 'Stair Climber Data',
  [CHAR.ROWER_DATA]: 'Rower Data',
  [CHAR.INDOOR_BIKE_DATA]: 'Indoor Bike Data',
  [CHAR.TRAINING_STATUS]: 'Training Status',
  [CHAR.SUPPORTED_SPEED_RANGE]: 'Supported Speed Range',
  [CHAR.SUPPORTED_INCLINATION_RANGE]: 'Supported Inclination Range',
  [CHAR.SUPPORTED_RESISTANCE_LEVEL_RANGE]: 'Supported Resistance Level Range',
  [CHAR.SUPPORTED_HEART_RATE_RANGE]: 'Supported Heart Rate Range',
  [CHAR.SUPPORTED_POWER_RANGE]: 'Supported Power Range',
  [CHAR.CONTROL_POINT]: 'Fitness Machine Control Point',
  [CHAR.MACHINE_STATUS]: 'Fitness Machine Status',
  [CHAR.HEART_RATE_MEASUREMENT]: 'Heart Rate Measurement',
  [CHAR.BODY_SENSOR_LOCATION]: 'Body Sensor Location',
  [CHAR.BATTERY_LEVEL]: 'Battery Level',
};

/** Name for a characteristic given its 128-bit UUID string. */
export function charName(uuid) {
  const short = shortUuid(uuid);
  if (!short.startsWith('0x')) return 'Herstellerspezifisch';
  return CHAR_NAMES[parseInt(short, 16)] ?? 'Unbekannt';
}

/** Turn BluetoothCharacteristicProperties into a list of property names. */
export function describeProperties(props) {
  const names = ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate', 'broadcast',
    'authenticatedSignedWrites', 'reliableWrite', 'writableAuxiliaries'];
  return names.filter((name) => props[name]);
}

/** Fitness Machine Control Point op codes (FTMS v1.0, section "Fitness Machine Control Point"). */
export const CP_OPCODE = Object.freeze({
  REQUEST_CONTROL: 0x00,
  RESET: 0x01,
  SET_TARGET_SPEED: 0x02,
  SET_TARGET_INCLINATION: 0x03,
  SET_TARGET_RESISTANCE_LEVEL: 0x04,
  SET_TARGET_POWER: 0x05,
  SET_TARGET_HEART_RATE: 0x06,
  START_OR_RESUME: 0x07,
  STOP_OR_PAUSE: 0x08,
  SET_INDOOR_BIKE_SIMULATION: 0x11,
  SET_WHEEL_CIRCUMFERENCE: 0x12,
  SPIN_DOWN_CONTROL: 0x13,
  SET_TARGETED_CADENCE: 0x14,
  RESPONSE_CODE: 0x80,
});

export const CP_OPCODE_NAMES = {
  0x00: 'Request Control',
  0x01: 'Reset',
  0x02: 'Set Target Speed',
  0x03: 'Set Target Inclination',
  0x04: 'Set Target Resistance Level',
  0x05: 'Set Target Power',
  0x06: 'Set Target Heart Rate',
  0x07: 'Start or Resume',
  0x08: 'Stop or Pause',
  0x09: 'Set Targeted Expended Energy',
  0x0a: 'Set Targeted Number of Steps',
  0x0b: 'Set Targeted Number of Strides',
  0x0c: 'Set Targeted Distance',
  0x0d: 'Set Targeted Training Time',
  0x0e: 'Set Targeted Time in Two Heart Rate Zones',
  0x0f: 'Set Targeted Time in Three Heart Rate Zones',
  0x10: 'Set Targeted Time in Five Heart Rate Zones',
  0x11: 'Set Indoor Bike Simulation Parameters',
  0x12: 'Set Wheel Circumference',
  0x13: 'Spin Down Control',
  0x14: 'Set Targeted Cadence',
  0x80: 'Response Code',
};

/** Result codes in a Control Point response (0x80, request op code, result code). */
export const CP_RESULT_TEXT = {
  0x01: 'Erfolg',
  0x02: 'Opcode nicht unterstützt',
  0x03: 'Ungültiger Parameter',
  0x04: 'Ausführung fehlgeschlagen',
  0x05: 'Steuerung nicht erlaubt (zuerst «Steuerung anfordern»)',
};
