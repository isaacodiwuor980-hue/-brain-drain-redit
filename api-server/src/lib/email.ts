/**
 * Email transport adapter.
 *
 * Same rule as the SMS adapter: there is no fallback. With no provider
 * configured, callers get null and must report "delivery unavailable" rather
 * than pretending a message went out.
 */
export interface EmailTransport {
  send(input: { to: string; subject: string; text: string }): Promise<void>;
}

const EMAIL_REQUEST_TIMEOUT_MS = 10_000;

export function getEmailTransport(): EmailTransport | null {
  const url = process.env.EMAIL_PROVIDER_URL;
  const token = process.env.EMAIL_PROVIDER_TOKEN;
  if (!url || !token) return null;

  return {
    async send({
      to,
      subject,
      text,
    }: {
      to: string;
      subject: string;
      text: string;
    }): Promise<void> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), EMAIL_REQUEST_TIMEOUT_MS);
      let response: Response | null = null;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ to, subject, text }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Email provider rejected the message (${response.status})`);
        }
      } finally {
        clearTimeout(timer);
        await response?.body?.cancel?.().catch(() => undefined);
      }
    },
  };
}
