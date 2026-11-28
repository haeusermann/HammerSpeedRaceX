/**
 * Session log with timestamps and JSON export.
 *
 * Entry shape:
 *   { seq, time (ISO 8601, UTC), t (ms since page load), level ('info'|'warn'|'error'),
 *     device ('bike'|'hr'|'app'), dir ('tx'|'rx'|''), type, text, hex?, data? }
 *
 * The log keeps the newest `maxEntries` in memory (Indoor Bike Data arrives several times
 * per second). Dispatches an 'entry' event per new entry and 'clear' after clear().
 */
export class Logger extends EventTarget {
  #entries = [];
  #seq = 0;

  constructor({ maxEntries = 20000 } = {}) {
    super();
    this.maxEntries = maxEntries;
    this.dropped = 0;
    this.startedAt = new Date().toISOString();
  }

  get entries() {
    return this.#entries;
  }

  add({ level = 'info', device = 'app', dir = '', type = 'event', text = '', hex, data } = {}) {
    const entry = { seq: ++this.#seq, time: new Date().toISOString(), t: Math.round(performance.now()), level, device, dir, type, text };
    if (hex !== undefined) entry.hex = hex;
    if (data !== undefined) entry.data = data;
    this.#entries.push(entry);
    if (this.#entries.length > this.maxEntries) {
      const excess = this.#entries.length - this.maxEntries;
      this.#entries.splice(0, excess);
      this.dropped += excess;
    }
    if (level === 'error') console.error(`[${device}] ${text}`);
    else if (level === 'warn') console.warn(`[${device}] ${text}`);
    this.dispatchEvent(new CustomEvent('entry', { detail: entry }));
    return entry;
  }

  clear() {
    this.#entries = [];
    this.dropped = 0;
    this.dispatchEvent(new CustomEvent('clear'));
  }

  /** Build the export object; `meta` adds device snapshots and settings. */
  buildExport(meta = {}) {
    return {
      format: 'indoor-bike-diagnostics-log',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      sessionStartedAt: this.startedAt,
      userAgent: navigator.userAgent,
      droppedEntries: this.dropped,
      ...meta,
      entries: this.#entries,
    };
  }

  /** Trigger a download of the log as a JSON file. */
  download(meta = {}) {
    const json = JSON.stringify(this.buildExport(meta), null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bike-diagnose-${stamp}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

/** Shared app-wide logger. */
export const log = new Logger();
