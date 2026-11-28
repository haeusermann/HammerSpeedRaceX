/**
 * Automatic reconnect with exponential backoff.
 *
 * After `gattserverdisconnected` the BluetoothDevice object stays valid for the
 * lifetime of the page, so we can call device.gatt.connect() again without a new
 * requestDevice() (which would need a user gesture). This controller only schedules
 * attempts; the actual connect + GATT setup is passed in as `attempt`.
 *
 * Events (CustomEvent, details in parentheses):
 *   attempt  ({attempt, delayMs, maxAttempts})  before waiting for the next try
 *   failure  ({attempt, error})
 *   success  ({attempt})
 *   giveup   ({attempts})
 */
export class ReconnectController extends EventTarget {
  #generation = 0;

  constructor({ attempt, delaysMs = [1000, 2000, 4000, 8000, 15000, 30000], maxAttempts = 40 }) {
    super();
    this.attempt = attempt;
    this.delaysMs = delaysMs;
    this.maxAttempts = maxAttempts;
    this.running = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.#loop(++this.#generation);
  }

  /** Cancel the loop. An attempt already in progress finishes but its result is ignored. */
  stop() {
    this.#generation++;
    this.running = false;
  }

  async #loop(generation) {
    for (let n = 1; n <= this.maxAttempts; n++) {
      const delayMs = this.delaysMs[Math.min(n - 1, this.delaysMs.length - 1)];
      this.#emit('attempt', { attempt: n, delayMs, maxAttempts: this.maxAttempts });
      await new Promise((r) => setTimeout(r, delayMs));
      if (generation !== this.#generation) return;
      try {
        await this.attempt();
        if (generation !== this.#generation) return;
        this.running = false;
        this.#emit('success', { attempt: n });
        return;
      } catch (error) {
        if (generation !== this.#generation) return;
        this.#emit('failure', { attempt: n, error });
      }
    }
    this.running = false;
    this.#emit('giveup', { attempts: this.maxAttempts });
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
