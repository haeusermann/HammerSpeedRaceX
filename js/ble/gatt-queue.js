/**
 * Serialises GATT operations.
 *
 * Chrome's Web Bluetooth implementation rejects a new GATT operation with
 * "GATT operation already in progress" when another one on the same device has not
 * finished yet (most noticeable on Android). Every read, write, discovery and
 * startNotifications() call therefore goes through this FIFO queue: one task at a time.
 *
 * Each task has a timeout so a lost response cannot block the queue forever. Note that
 * a timed-out browser operation may still be pending internally; the next task can then
 * fail once with "operation already in progress". That is logged and visible.
 */
export class GattQueue {
  #tasks = [];
  #running = false;

  constructor({ timeoutMs = 5000 } = {}) {
    this.timeoutMs = timeoutMs;
  }

  get length() {
    return this.#tasks.length + (this.#running ? 1 : 0);
  }

  /**
   * Add an operation. `fn` must return a Promise and is only invoked when all
   * previously queued operations are done.
   * @param {string} label  Shown in timeout errors and the log.
   * @param {() => Promise<any>} fn
   * @param {{timeoutMs?: number}} [options]
   */
  enqueue(label, fn, { timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      this.#tasks.push({ label, fn, resolve, reject, timeoutMs: timeoutMs ?? this.timeoutMs });
      this.#pump();
    });
  }

  /** Reject all tasks that have not started yet (e.g. after a disconnect). */
  clear(reason = 'Warteschlange geleert') {
    const pending = this.#tasks.splice(0);
    for (const task of pending) task.reject(new Error(`${reason} («${task.label}» nicht ausgeführt)`));
  }

  async #pump() {
    if (this.#running) return;
    this.#running = true;
    while (this.#tasks.length > 0) {
      const task = this.#tasks.shift();
      try {
        task.resolve(await withTimeout(task.fn(), task.timeoutMs, task.label));
      } catch (error) {
        task.reject(error);
      }
    }
    this.#running = false;
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Zeitüberschreitung bei «${label}» nach ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
