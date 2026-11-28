/**
 * Helpers for reading and writing raw GATT payloads.
 *
 * All multi-byte integers in GATT characteristics are little-endian
 * (Bluetooth Core Specification, Vol 3, Part G). FTMS and the Heart Rate profile
 * use the SIG data types UINT8/16/24/32 and SINT8/16/24 (two's complement).
 */

const TYPE_SIZES = { uint8: 1, sint8: 1, uint16: 2, sint16: 2, uint24: 3, sint24: 3, uint32: 4 };

/** Normalise DataView / ArrayBuffer / Uint8Array / number[] to a Uint8Array view. */
export function asBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof DataView) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return Uint8Array.from(data);
  throw new TypeError('Unsupported byte container');
}

/** Format bytes as upper-case hex pairs, e.g. "04 0A". */
export function toHex(data, separator = ' ') {
  return Array.from(asBytes(data), (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(separator);
}

/**
 * Parse user-entered hex ("04 0A", "040a", "0x04,0x0A") into bytes.
 * Throws an Error with a German message because it is shown directly in the UI.
 */
export function parseHex(text) {
  const clean = text.replace(/0x/gi, '').replace(/[\s,;:-]/g, '');
  if (!/^[0-9a-f]*$/i.test(clean)) throw new Error('Ungültige Hex-Eingabe: nur 0–9 und A–F erlaubt.');
  if (clean.length === 0 || clean.length % 2 !== 0) {
    throw new Error('Ungültige Hex-Eingabe: gerade Anzahl Hex-Ziffern erwartet, z. B. «04 0A».');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** Encode a signed 16-bit integer as two little-endian bytes. */
export function sint16Bytes(value) {
  return [value & 0xff, (value >> 8) & 0xff];
}

/**
 * Error thrown when a payload ends before a field could be read.
 * Carries offset/type so parsers can build a meaningful message.
 */
export class PayloadTooShortError extends RangeError {
  constructor(type, offset, needed, available) {
    super(`Need ${needed} byte(s) for ${type} at offset ${offset}, only ${available} left`);
    this.name = 'PayloadTooShortError';
    Object.assign(this, { type, offset, needed, available });
  }
}

/**
 * Sequential little-endian reader. Each take() returns the raw integer together with
 * the hex of exactly the bytes it consumed, so the UI can show "raw vs. interpreted".
 */
export class ByteReader {
  constructor(data) {
    this.bytes = asBytes(data);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.offset = 0;
  }

  get remaining() {
    return this.bytes.length - this.offset;
  }

  /** Read one field of the given SIG type and advance. */
  take(type) {
    const size = TYPE_SIZES[type];
    if (!size) throw new TypeError(`Unknown type ${type}`);
    if (this.remaining < size) throw new PayloadTooShortError(type, this.offset, size, this.remaining);
    const o = this.offset;
    const v = this.view;
    let raw;
    switch (type) {
      case 'uint8': raw = v.getUint8(o); break;
      case 'sint8': raw = v.getInt8(o); break;
      case 'uint16': raw = v.getUint16(o, true); break;
      case 'sint16': raw = v.getInt16(o, true); break;
      case 'uint24': raw = v.getUint16(o, true) | (v.getUint8(o + 2) << 16); break;
      case 'sint24': {
        const u = v.getUint16(o, true) | (v.getUint8(o + 2) << 16);
        raw = u & 0x800000 ? u - 0x1000000 : u; // sign-extend bit 23
        break;
      }
      case 'uint32': raw = v.getUint32(o, true); break;
    }
    const hex = toHex(this.bytes.subarray(o, o + size));
    this.offset += size;
    return { raw, hex, offset: o, size };
  }

  /** Consume and return all remaining bytes. */
  rest() {
    const bytes = this.bytes.subarray(this.offset);
    this.offset = this.bytes.length;
    return bytes;
  }
}
