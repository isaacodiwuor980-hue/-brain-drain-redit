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
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ to, subject, text }),
      });
      if (!response.ok) {
        throw new Error(`Email provider rejected the message (${response.status})`);
      }
    },
  };
}
