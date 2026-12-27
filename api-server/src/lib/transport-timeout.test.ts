import { afterEach, describe, expect, it, vi } from "vitest";
import { getSmsTransport } from "./sms";
import { getEmailTransport } from "./email";

describe("outbound SMS and email transports", () => {
  afterEach(() => {
    delete process.env.SMS_PROVIDER_URL;
    delete process.env.SMS_PROVIDER_TOKEN;
    delete process.env.EMAIL_PROVIDER_URL;
    delete process.env.EMAIL_PROVIDER_TOKEN;
    vi.unstubAllGlobals();
  });

  it("passes an AbortSignal and cancels response streams for SMS delivery", async () => {
    process.env.SMS_PROVIDER_URL = "https://sms.example.test/send";
    process.env.SMS_PROVIDER_TOKEN = "token-sms";
    const cancel = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: { cancel },
    });
    vi.stubGlobal("fetch", fetchMock);

    const transport = getSmsTransport();
    expect(transport).not.toBeNull();
    await transport!.send("+254712345678", "Code: 123456");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("passes an AbortSignal and cancels response streams for email delivery", async () => {
    process.env.EMAIL_PROVIDER_URL = "https://email.example.test/send";
    process.env.EMAIL_PROVIDER_TOKEN = "token-email";
    const cancel = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      body: { cancel },
    });
    vi.stubGlobal("fetch", fetchMock);

    const transport = getEmailTransport();
    expect(transport).not.toBeNull();
    await expect(
      transport!.send({ to: "u@example.test", subject: "Hi", text: "Hello" }),
    ).rejects.toThrow("502");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
