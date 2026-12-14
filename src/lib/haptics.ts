export function triggerHaptic(pattern: number | number[]): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return;
  }
  if (typeof navigator.vibrate !== "function") {
    return;
  }
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return;
  }
  try {
    navigator.vibrate(pattern);
  } catch {
    // Vibration API may throw or be blocked on restricted platforms
  }
}
