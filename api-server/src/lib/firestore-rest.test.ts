import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./config", () => ({
  config: { firebase: { projectId: "demo-project", firestoreDatabaseId: "demo-database" } },
}));

import {
  createFirestoreDocument,
  decodeFirestoreFields,
  encodeFirestoreFields,
  listFirestoreSubcollection,
} from "./firestore-rest";

const fetchMock = vi.fn<typeof fetch>();
afterEach(() => { vi.unstubAllGlobals(); fetchMock.mockReset(); });

describe("Firestore REST transport", () => {
  it("encodes supported document values without dropping zero or false", () => {
    expect(encodeFirestoreFields({ content: "hello", count: 0, enabled: false, empty: null })).toEqual({
      content: { stringValue: "hello" },
      count: { integerValue: "0" },
      enabled: { booleanValue: false },
      empty: { nullValue: "NULL_VALUE" },
    });
  });

  it("decodes nested maps, arrays and integer fields", () => {
    expect(decodeFirestoreFields({
      authorId: { stringValue: "alice" },
      createdAt: { integerValue: "1760000000000" },
      reactions: { mapValue: { fields: {} } },
      labels: { arrayValue: { values: [{ stringValue: "a" }, { stringValue: "b" }] } },
    })).toEqual({ authorId: "alice", createdAt: 1760000000000, reactions: {}, labels: ["a", "b"] });
  });

  it("lists a nested comments collection using the caller Firebase ID token", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([{
      document: {
        name: "projects/demo-project/databases/demo-database/documents/posts/post-1/comments/c1",
        fields: { content: { stringValue: "First" }, createdAt: { integerValue: "12" } },
      },
    }]), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const rows = await listFirestoreSubcollection("posts/post-1", "comments", "firebase-id-token");
    expect(rows).toEqual([{ id: "c1", data: { content: "First", createdAt: 12 } }]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://firestore.googleapis.com/v1/projects/demo-project/databases/demo-database/documents/posts/post-1:runQuery",
      expect.objectContaining({ method: "POST", headers: expect.objectContaining({ Authorization: "Bearer firebase-id-token" }) }),
    );
  });

  it("creates a comment with a caller token and Firestore's document format", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      name: "projects/demo-project/databases/demo-database/documents/posts/post-1/comments/c2",
      fields: { content: { stringValue: "Second" }, authorId: { stringValue: "alice" } },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await createFirestoreDocument("posts/post-1/comments", "c2", { content: "Second", authorId: "alice" }, "firebase-id-token");
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ fields: encodeFirestoreFields({ content: "Second", authorId: "alice" }) });
  });
});
