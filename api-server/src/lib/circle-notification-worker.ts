/**
 * Circle notification worker.
 *
 * Claims due rows from the outbox (proposal 0036) and hands each one to the
 * email transport, then records the outcome. It refuses to claim anything when
 * no transport is configured: rows stay queued, which is the truthful state,
 * instead of being marked sent or burning their attempt budget.
 */
import { supabase } from "./supabase";
import type { EmailTransport } from "./email";

interface ClaimedRow {
  id: string;
  owner_id: string;
  circle_id: string;
  kind: string;
  payload?: Record<string, unknown>;
  recipient_email: string;
  attempts?: number;
}

export interface DeliverySummary {
  claimed: number;
  sent: number;
  failed: number;
  skipped: "no_transport" | null;
}

const SUBJECTS: Record<string, string> = {
  circle_join_request: "Someone asked to join your Circle",
  circle_join_approved: "You are in — your Circle request was approved",
  circle_reply: "New reply in your Circle",
  circle_mention: "You were mentioned in a Circle",
};

export function subjectFor(kind: string): string {
  return SUBJECTS[kind] ?? "Update from your Circle";
}

export function bodyFor(row: ClaimedRow): string {
  const circle =
    typeof row.payload?.circleName === "string" ? row.payload.circleName : row.circle_id;
  const lead = subjectFor(row.kind);
  return `${lead}\n\nCircle: ${circle}\n\nOpen MindSpool to see the details.`;
}

export async function deliverCircleNotifications(
  transport: EmailTransport | null,
  limit = 25,
): Promise<DeliverySummary> {
  if (!transport) {
    return { claimed: 0, sent: 0, failed: 0, skipped: "no_transport" };
  }

  const claimed = await supabase.rpc<ClaimedRow[] | null>("claim_circle_notifications_v1", {
    p_limit: limit,
  });
  const rows = Array.isArray(claimed)
    ? claimed.filter((row) => row && typeof row.id === "string")
    : [];

  let sent = 0;
  let failed = 0;

  for (const row of rows) {
    let delivered = false;
    let message: string | null = null;
    try {
      await transport.send({
        to: row.recipient_email,
        subject: subjectFor(row.kind),
        text: bodyFor(row),
      });
      delivered = true;
    } catch (error) {
      message = error instanceof Error ? error.message : "delivery failed";
    }

    try {
      await supabase.rpc("complete_circle_notification_v1", {
        p_id: row.id,
        p_delivered: delivered,
        p_error: message,
      });
    } catch {
      // The row stays in `sending`; the outbox view reports it and a later
      // sweep can reclaim it. Do not pretend the delivery was recorded.
      failed += 1;
      continue;
    }

    if (delivered) sent += 1;
    else failed += 1;
  }

  return { claimed: rows.length, sent, failed, skipped: null };
}
