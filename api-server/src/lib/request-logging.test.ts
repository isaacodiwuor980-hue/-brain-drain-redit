import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
  isFailClosedResponse,
  logWorkerRequestCompletion,
  requestErrorObject,
  requestLogLevel,
  requestErrorMessage,
  requestLogProps,
} from "./request-logging";

const req = {} as IncomingMessage;
function resWith(statusCode: number): ServerResponse {
  return { statusCode } as ServerResponse;
}
const synthetic = (status: number) => new Error(`failed with status code ${status}`);
const fakeVal = { res: { statusCode: 503 }, err: "SYNTHETIC", responseTime: 3 };

describe("request log level policy (L-1)", () => {
  it("demotes deliberate fail-closed 503 contracts to warn with no synthetic stack", () => {
    const res = resWith(503);
    const err = synthetic(503);
    expect(isFailClosedResponse(err, res)).toBe(true);
    expect(requestLogLevel(req, res, err)).toBe("warn");
    expect(requestErrorMessage(req, res, err)).toBe("request fail-closed (deliberate unavailability contract)");
    const logged = requestErrorObject(req, res, err, fakeVal);
    expect(logged.err).toBeUndefined();
    expect(logged.outcome).toBe("fail_closed");
    expect(requestLogProps(req, res)).toEqual({ outcome: "fail_closed" });
  });

  it("keeps genuine thrown errors at error level with their object intact", () => {
    const res = resWith(503);
    const real = new Error("upstream exploded");
    expect(isFailClosedResponse(real, res)).toBe(false);
    expect(requestLogLevel(req, res, real)).toBe("error");
    expect(requestErrorMessage(req, res, real)).toBe("request errored");
    expect(requestErrorObject(req, res, real, fakeVal)).toBe(fakeVal);
  });

  it("keeps other 5xx (e.g. 500 configuration errors) at error level", () => {
    const res = resWith(500);
    const err = synthetic(500);
    expect(requestLogLevel(req, res, err)).toBe("error");
    expect(requestErrorMessage(req, res, err)).toBe("request errored");
    expect(requestErrorObject(req, res, err, fakeVal)).toBe(fakeVal);
  });

  it("leaves 4xx and success at info with no outcome marker", () => {
    expect(requestLogLevel(req, resWith(404))).toBe("info");
    expect(requestLogLevel(req, resWith(429))).toBe("info");
    expect(requestLogLevel(req, resWith(200))).toBe("info");
    expect(requestLogProps(req, resWith(404))).toEqual({});
  });

  it("matches Worker completion logging to the Node L-1 503 policy", () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const base = {
      requestId: "req-1",
      method: "GET",
      url: "/api/feed",
      responseTimeMs: 4,
    };

    logWorkerRequestCompletion(logger, { ...base, statusCode: 503 });
    expect(logger.warn).toHaveBeenCalledWith(
      { ...base, statusCode: 503, outcome: "fail_closed" },
      "request fail-closed (deliberate unavailability contract)",
    );
    expect(logger.error).not.toHaveBeenCalled();

    logWorkerRequestCompletion(logger, { ...base, statusCode: 500 });
    expect(logger.error).toHaveBeenCalledWith({ ...base, statusCode: 500 }, "API request failed");

    logWorkerRequestCompletion(logger, { ...base, statusCode: 404 });
    expect(logger.warn).toHaveBeenCalledWith({ ...base, statusCode: 404 }, "API request completed");

    logWorkerRequestCompletion(logger, { ...base, statusCode: 200 });
    expect(logger.info).toHaveBeenCalledWith({ ...base, statusCode: 200 }, "API request completed");
  });
});
