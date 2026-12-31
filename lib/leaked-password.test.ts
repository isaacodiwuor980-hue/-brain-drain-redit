import { describe, expect, it, vi } from "vitest";
import { assertPasswordNotLeaked, LEAKED_PASSWORD_MESSAGE } from "./leaked-password";

// SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
const SUFFIX = "1E4C9B93F3F0682250B6CF8331B7EE68FD8";
const reply = (body: string, ok = true) => vi.fn(async () => ({ ok, text: async () => body }) as Response);

describe("assertPasswordNotLeaked", () => {
  it("rejects a breached password and sends only the hash prefix", async () => {
    const fetcher = reply(`0000:1\r\n${SUFFIX}:42\r\n`);
    await expect(assertPasswordNotLeaked("password", fetcher)).rejects.toThrow(LEAKED_PASSWORD_MESSAGE);
    expect(fetcher).toHaveBeenCalledWith("https://api.pwnedpasswords.com/range/5BAA6", expect.anything());
  });

  it("accepts unlisted passwords and ignores padding rows", async () => {
    await expect(assertPasswordNotLeaked("password", reply("0000:1"))).resolves.toBeUndefined();
    await expect(assertPasswordNotLeaked("password", reply(`${SUFFIX}:0`))).resolves.toBeUndefined();
  });

  it("does not block sign-up when the service is unavailable", async () => {
    await expect(assertPasswordNotLeaked("password", reply("", false))).resolves.toBeUndefined();
    await expect(assertPasswordNotLeaked("password", vi.fn(async () => { throw new Error("offline"); }))).resolves.toBeUndefined();
  });
});
