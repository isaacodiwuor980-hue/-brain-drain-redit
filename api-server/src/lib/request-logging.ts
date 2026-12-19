import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Request-log level policy for pino-http.
 *
 * pino-http synthesizes `new Error("failed with status code <n>")` for every
 * 5xx response that has no real thrown error. This codebase answers many
 * ROUTINE fail-closed contracts with 503 on purpose (rate limiter refusing
 * traffic without shared Redis, maintenance mode, unconfigured backend,
 * feature-status probes) — those are deliberate unavailability contracts, not
 * outages. Logging them as "request errored" at error level with a synthetic
 * stack inflated the error stream and misdirected incident triage (audit
 * finding L-1).
 *
 * Policy:
 *   - real thrown error                       → error (full object + stack)
 *   - 503 without a real error (deliberate)   → warn, "request fail-closed",
 *                                               no synthetic stack, stable
 *                                               `outcome: "fail_closed"` field
 *   - any other 5xx                           → error (genuine failures)
 *   - 4xx / below                             → info (unchanged)
 */

const SYNTHETIC_MESSAGE_PREFIX = "failed with status code ";

/** True when pino-http synthesized the error for a deliberate fail-closed 503. */
export function isFailClosedResponse(error: Error | undefined, res: ServerResponse): boolean {
  return (
    res.statusCode === 503 &&
    (!error || error.message.startsWith(SYNTHETIC_MESSAGE_PREFIX))
  );
}

export function requestLogLevel(
  _req: IncomingMessage,
  res: ServerResponse,
  error?: Error,
): "error" | "warn" | "info" {
  if (error && !error.message.startsWith(SYNTHETIC_MESSAGE_PREFIX)) return "error";
  if (res.statusCode >= 500) return isFailClosedResponse(error, res) ? "warn" : "error";
  return "info";
}

export function requestErrorMessage(
  _req: IncomingMessage,
  res: ServerResponse,
  error: Error,
): string {
  return isFailClosedResponse(error, res)
    ? "request fail-closed (deliberate unavailability contract)"
    : "request errored";
}

export function requestErrorObject(
  _req: IncomingMessage,
  res: ServerResponse,
  error: Error,
  val: { res: unknown; err: unknown; responseTime: unknown },
): Record<string, unknown> {
  if (isFailClosedResponse(error, res)) {
    // Deliberate contracts carry no synthetic stack — just a stable shape.
    return {
      res: val.res,
      responseTime: val.responseTime,
      statusCode: res.statusCode,
      outcome: "fail_closed",
    };
  }
  return val;
}

export function requestLogProps(_req: IncomingMessage, res: ServerResponse): Record<string, unknown> {
  return res.statusCode === 503 ? { outcome: "fail_closed" } : {};
}

/** Hooks to spread into `pinoHttp({ ... })`. */
export const requestLogHooks = {
  customLogLevel: requestLogLevel,
  customErrorMessage: requestErrorMessage,
  customErrorObject: requestErrorObject,
  customProps: requestLogProps,
};
