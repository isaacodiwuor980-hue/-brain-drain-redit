import { spawn } from "node:child_process";

const wranglerVersion = "wrangler@4.175.0";
const executable = process.platform === "win32" ? "npx.cmd" : "npx";
const child = spawn(
  executable,
  ["--yes", wranglerVersion, "dev", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: { ...process.env, NODE_ENV: "production" },
  },
);

child.once("error", (error) => {
  console.error("Failed to start Wrangler:", error);
  process.exitCode = 1;
});

child.once("close", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exitCode = code ?? 1;
});
