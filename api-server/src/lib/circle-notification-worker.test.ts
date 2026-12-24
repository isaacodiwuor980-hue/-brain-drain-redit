import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Worker invariants:
 *   * with no transport nothing is claimed — queued rows stay queued;
 *   * a successful send is recorded as delivered;
 *   * a failed send is recorded as failed and never silently counted as sent;
 *   * a failure to record the outcome is surfaced, not swallowed.
 */

const state = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("./supabase", () => ({
  supabase: { rpc: state.rpc },
}));

const { deliverCircleNotifications, subjectFor, bodyFor } =
  await import("./circle-notification-worker");

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  owner_id: "00000000-0000-4000-8000-00000000000a",
  circle_id: "circle-1",
  kind: "circle_reply",
  payload: { circleName: "Nairobi Builders" },
  recipient_email: "reader@example.com",
  attempts: 1,
};

beforeEach(() => {
  state.rpc.mockReset();
});

describe("deliverCircleNotifications", () => {
  it("does not claim anything when no transport is configured", async () => {
    const summary = await deliverCircleNotifications(null);
    expect(summary).toEqual({ claimed: 0, sent: 0, failed: 0, skipped: "no_transport" });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("sends each claimed row and records success", async () => {
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "claim_circle_notifications_v1") return [row];
      return { id: row.id, status: "sent", attempts: 1 };
    });
    const send = vi.fn().mockResolvedValue(undefined);

    const summary = await deliverCircleNotifications({ send }, 10);

    expect(summary).toEqual({ claimed: 1, sent: 1, failed: 0, skipped: null });
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0][0] as { to: string; subject: string; text: string };
    expect(message.to).toBe("reader@example.com");
    expect(message.text).toContain("Nairobi Builders");

    const complete = state.rpc.mock.calls[1];
    expect(complete[0]).toBe("complete_circle_notification_v1");
    expect(complete[1]).toMatchObject({ p_id: row.id, p_delivered: true, p_error: null });
  });

  it("records a transport failure instead of counting it as sent", async () => {
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "claim_circle_notifications_v1") return [row];
      return { id: row.id, status: "queued", attempts: 2 };
    });
    const send = vi.fn().mockRejectedValue(new Error("mailbox full"));

    const summary = await deliverCircleNotifications({ send });

    expect(summary).toEqual({ claimed: 1, sent: 0, failed: 1, skipped: null });
    expect(state.rpc.mock.calls[1][1]).toMatchObject({
      p_id: row.id,
      p_delivered: false,
      p_error: "mailbox full",
    });
  });

  it("reports an unrecorded outcome rather than pretending delivery was tracked", async () => {
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "claim_circle_notifications_v1") return [row];
      throw new Error("rpc down");
    });
    const send = vi.fn().mockResolvedValue(undefined);

    const summary = await deliverCircleNotifications({ send });
    expect(summary).toEqual({ claimed: 1, sent: 0, failed: 1, skipped: null });
    expect(state.rpc.mock.calls[1][0]).toBe("complete_circle_notification_v1");
  });

  it("ignores malformed claimed rows", async () => {
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "claim_circle_notifications_v1") return [{ nope: true }, null, row];
      return { status: "sent" };
    });
    const send = vi.fn().mockResolvedValue(undefined);

    const summary = await deliverCircleNotifications({ send });
    expect(summary.claimed).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps a subject and body for every kind, with a neutral fallback", () => {
    expect(subjectFor("circle_join_request")).toMatch(/join your Circle/u);
    expect(subjectFor("something_else")).toBe("Update from your Circle");
    expect(bodyFor({ ...row, kind: "circle_mention", payload: {} })).toContain(row.circle_id);
  });
});
