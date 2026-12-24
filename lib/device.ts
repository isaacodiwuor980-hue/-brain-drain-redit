/**
 * Hardware and device capability utilities.
 * Provides safe wrappers around modern Web APIs: Haptic Vibration, Screen Wake Lock,
 * Web Share, Battery Status, Network Information, and Device Memory.
 */

export type HapticType = "light" | "medium" | "heavy" | "selection" | "success" | "warning" | "error";

/**
 * Triggers hardware haptic vibration feedback on supported mobile devices.
 * Silently does nothing if the device or browser doesn't support vibration.
 */
export function triggerHaptic(type: HapticType = "light"): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined" || !("vibrate" in navigator)) {
    return false;
  }

  try {
    switch (type) {
      case "selection":
        return navigator.vibrate(8);
      case "light":
        return navigator.vibrate(15);
      case "medium":
        return navigator.vibrate(30);
      case "heavy":
        return navigator.vibrate(50);
      case "success":
        return navigator.vibrate([15, 40, 25]);
      case "warning":
        return navigator.vibrate([30, 50, 30]);
      case "error":
        return navigator.vibrate([40, 60, 40, 60, 40]);
      default:
        return navigator.vibrate(15);
    }
  } catch {
    return false;
  }
}

/**
 * Invokes native system share sheet or falls back gracefully.
 */
export async function shareNative(data: {
  title?: string;
  text?: string;
  url?: string;
}): Promise<{ shared: boolean; method: "native" | "clipboard" | "none" }> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function" && navigator.canShare?.(data)) {
    try {
      await navigator.share(data);
      return { shared: true, method: "native" };
    } catch (err) {
      if ((err as Error)?.name === "AbortError") {
        return { shared: false, method: "none" };
      }
    }
  }

  // Fallback to clipboard
  if (data.url || data.text) {
    const textToCopy = [data.title, data.text, data.url].filter(Boolean).join("\n");
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy);
        return { shared: true, method: "clipboard" };
      }
    } catch {
      // Ignore clipboard failure
    }
  }

  return { shared: false, method: "none" };
}

/**
 * Device-capability gate for celebration effects (confetti). Single source of
 * truth shared by lib/confetti.ts (burst gate) and lib/vote-reward.ts (reward
 * roll). Kept here — NOT in lib/confetti.ts — so the 80% LIGHT vote tier can
 * ask the question without ever loading the canvas confetti module (PERF-002).
 *
 * Suppressed when the user prefers reduced motion, the connection is in
 * save-data mode, or the battery is low (<15% and not charging). The Battery
 * API is async and non-standard, so low-battery state is warmed in the
 * background and consulted on later calls (same semantics as the original
 * confetti.ts gate it replaces).
 */
let lowBatteryCache = false;
let batteryProbeStarted = false;

export function confettiSuppressed(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return true;
  }
  try {
    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const saveData = navigator.connection?.saveData === true;
    if (!batteryProbeStarted && typeof navigator.getBattery === "function") {
      batteryProbeStarted = true;
      navigator
        .getBattery()
        .then((battery) => {
          lowBatteryCache =
            typeof battery.level === "number" && battery.level < 0.15 && !battery.charging;
        })
        .catch(() => {});
    }
    return reducedMotion || saveData || lowBatteryCache;
  } catch {
    // A capability probe must never break voting; suppress the effect instead.
    return true;
  }
}

/** Test hook: reset the module-level battery probe state. */
export function resetConfettiSuppressionStateForTests(): void {
  lowBatteryCache = false;
  batteryProbeStarted = false;
}

/**
 * Device Hardware Diagnostics and Capabilities.
 */
export interface DeviceHardwareInfo {
  isMobile: boolean;
  isTouch: boolean;
  hasVibration: boolean;
  hasShare: boolean;
  hasWakeLock: boolean;
  deviceMemory?: number;
  hardwareConcurrency?: number;
  connectionType?: string;
  saveData?: boolean;
}

export function getDeviceHardwareInfo(): DeviceHardwareInfo {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      isMobile: false,
      isTouch: false,
      hasVibration: false,
      hasShare: false,
      hasWakeLock: false,
    };
  }

  const nav = navigator;
  const isTouch = "ontouchstart" in window || navigator.maxTouchPoints > 0;
  const isMobile = isTouch || /Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i.test(navigator.userAgent);

  return {
    isMobile,
    isTouch,
    hasVibration: "vibrate" in navigator,
    hasShare: typeof navigator.share === "function",
    hasWakeLock: "wakeLock" in navigator,
    deviceMemory: nav.deviceMemory,
    hardwareConcurrency: navigator.hardwareConcurrency,
    connectionType: nav.connection?.effectiveType || nav.connection?.type,
    saveData: nav.connection?.saveData,
  };
}
