import { describe, expect, it } from "vitest";
import { serializeByKey } from "./serialize-by-key";

describe("serializeByKey", () => {
  it("runs same-key tasks in order, even after a failure", async () => {
    const events: string[] = [];
    const task = (name: string, fail = false) => async () => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    };
    const first = serializeByKey("a", task("first", true));
    const second = serializeByKey("a", task("second"));
    await expect(first).rejects.toThrow("first");
    await expect(second).resolves.toBe("second");
    expect(events).toEqual(["start first", "end first", "start second", "end second"]);
  });
});
