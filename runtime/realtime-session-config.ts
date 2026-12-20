import { Camera, Mic, Monitor, Users } from "lucide-react";
import type { LiveMediaMode } from "@/lib/extension-types";

export interface MediaModeOption {
  mode: LiveMediaMode;
  label: string;
  icon: typeof Monitor;
  hint: string;
  color: string;
}

/**
 * Media mode definitions — the 4 source types the host can switch between.
 * Only ONE is active at a time (browser limitation + cognitive-load reason).
 */
export const MEDIA_MODES: MediaModeOption[] = [
  { mode: "screen", label: "Screen", icon: Monitor, hint: "Share your screen", color: "text-sky-500" },
  { mode: "peer-screen", label: "Peer screen", icon: Users, hint: "Re-broadcast a peer's screen", color: "text-violet-500" },
  { mode: "voice", label: "Voice", icon: Mic, hint: "Live audio only", color: "text-emerald-500" },
  { mode: "cam", label: "Camera", icon: Camera, hint: "Webcam + audio", color: "text-amber-500" },
];
