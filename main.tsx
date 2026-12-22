import { createRoot } from "react-dom/client";
import App from "./App";
import { installErrorMonitor } from "./lib/error-monitor";
import { applyStoredDisplayPreferences } from "./lib/display-preferences";
import "./index.css";

// Apply the device's display/accessibility choices before the first paint so a
// reduced-motion or large-text user never sees the default rendering first.
applyStoredDisplayPreferences();

// Install the global error monitor before rendering so any error during mount
// is captured. It is a no-op if the app is already running.
installErrorMonitor();

createRoot(document.getElementById("root")!).render(<App />);
