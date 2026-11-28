/**
 * Screen Wake Lock: keeps the tablet display on during training.
 *
 * The browser releases the lock automatically when the page becomes hidden (tab switch,
 * screen off). While the user wants it, we re-acquire it as soon as the page is visible
 * again. Dispatches 'change' with {active, wanted}.
 */
export class WakeLockController extends EventTarget {
  #sentinel = null;
  #wanted = false;

  constructor() {
    super();
    document.addEventListener('visibilitychange', () => {
      if (this.#wanted && document.visibilityState === 'visible' && !this.active) {
        this.#acquire().catch(() => {});
      }
    });
  }

  get supported() {
    return 'wakeLock' in navigator;
  }

  get active() {
    return !!this.#sentinel && !this.#sentinel.released;
  }

  get wanted() {
    return this.#wanted;
  }

  async enable() {
    this.#wanted = true;
    try {
      await this.#acquire();
    } catch (error) {
      this.#wanted = false;
      this.#emit();
      throw error;
    }
  }

  async disable() {
    this.#wanted = false;
    const sentinel = this.#sentinel;
    this.#sentinel = null;
    if (sentinel && !sentinel.released) await sentinel.release();
    this.#emit();
  }

  async #acquire() {
    if (!this.supported) throw new Error('Screen Wake Lock wird von diesem Browser nicht unterstützt');
    this.#sentinel = await navigator.wakeLock.request('screen');
    this.#sentinel.addEventListener('release', () => this.#emit());
    this.#emit();
  }

  #emit() {
    this.dispatchEvent(new CustomEvent('change', { detail: { active: this.active, wanted: this.#wanted } }));
  }
}
