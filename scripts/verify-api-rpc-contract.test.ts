import { describe, expect, it } from "vitest";
import { auditApiRpcContract } from "./verify-api-rpc-contract.mjs";

describe("API-to-SQL RPC static contract audit", () => {
  it("verifies every supabase.rpc() call in api-server/src/routes maps to a defined SQL function", async () => {
    const report = await auditApiRpcContract();
    expect(report.totalCalls).toBeGreaterThan(80);
    expect(report.missing).toEqual([]);
  });
});
