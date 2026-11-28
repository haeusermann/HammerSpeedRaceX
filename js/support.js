/**
 * Feature detection for Web Bluetooth and related APIs.
 * Returns German messages for the UI banner.
 */
export async function checkSupport() {
  const problems = [];

  if (!window.isSecureContext) {
    problems.push({
      level: 'error',
      text: 'Die Seite läuft nicht in einem sicheren Kontext. Bitte über https:// oder http://localhost öffnen.',
    });
  }

  const bluetooth = 'bluetooth' in navigator;
  if (!bluetooth) {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    problems.push({
      level: 'error',
      text: isIOS
        ? 'Auf iPhone und iPad unterstützt kein Browser Web Bluetooth. Bitte ein Android-Tablet oder einen Computer mit Chrome oder Edge verwenden.'
        : 'Dieser Browser unterstützt Web Bluetooth nicht. Bitte Chrome oder Edge verwenden (Android, Windows, macOS). Safari und Firefox werden nicht unterstützt.',
    });
    return { ok: false, bluetooth, problems };
  }

  if (typeof navigator.bluetooth.getAvailability === 'function') {
    try {
      if (!(await navigator.bluetooth.getAvailability())) {
        problems.push({ level: 'warn', text: 'Kein Bluetooth-Adapter verfügbar oder Bluetooth ist ausgeschaltet.' });
      }
    } catch {
      // getAvailability() can throw in some embedded contexts; ignore.
    }
  }

  if (!('wakeLock' in navigator)) {
    problems.push({ level: 'warn', text: 'Screen Wake Lock wird nicht unterstützt: Der Bildschirm kann sich während des Trainings ausschalten.' });
  }

  return { ok: problems.every((p) => p.level !== 'error'), bluetooth, problems };
}
