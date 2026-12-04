/**
 * Lightweight multi-sensory feedback helper for Android & Desktop POS:
 * - Android touch devices: subtle haptic pulse via Vibration API (safe no-op if unavailable)
 * - Optional crisp WebAudio beep on barcode scan confirmation
 */

export type HapticKind = 'tap' | 'scan' | 'success' | 'warning';

export function triggerHaptic(kind: HapticKind = 'tap'): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      switch (kind) {
        case 'tap':
          navigator.vibrate(15);
          break;
        case 'scan':
          navigator.vibrate(30);
          break;
        case 'success':
          navigator.vibrate([25, 45, 35]);
          break;
        case 'warning':
          navigator.vibrate([40, 40, 40]);
          break;
      }
    } catch {
      // Ignore if vibration blocked by user/OS settings
    }
  }
}

export function playScanBeep(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1480, ctx.currentTime);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.085);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 150);
  } catch {
    // Ignore autoplay restrictions
  }
}
