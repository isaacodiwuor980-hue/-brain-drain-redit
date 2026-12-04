import { config } from "./config";

export class FirestoreRestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "FirestoreRestError";
  }
}

type FirestoreWireValue = Record<string, unknown>;
type FirestoreFields = Record<string, FirestoreWireValue>;

function firestoreRoot(): string {
  const projectId = config.firebase.projectId;
  const databaseId = config.firebase.firestoreDatabaseId;
  if (!projectId || !databaseId) {
    throw new FirestoreRestError(503, "Firestore is not configured");
  }
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}

function encodePath(path: string): string {
  const parts = path.split("/");
  if (!path || parts.some((part) => !/^[A-Za-z0-9_-]{1,150}$/.test(part))) {
    throw new FirestoreRestError(400, "Invalid Firestore document path");
  }
  return parts.map(encodeURIComponent).join("/");
}

export function toFirestoreValue(value: unknown): FirestoreWireValue {
  if (value === null) return { nullValue: "NULL_VALUE" };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new FirestoreRestError(400, "Invalid Firestore number");
    return Number.isSafeInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }
  if (typeof value === "object") {
    return { mapValue: { fields: encodeFirestoreFields(value as Record<string, unknown>) } };
  }
  throw new FirestoreRestError(400, "Unsupported Firestore value");
}

export function encodeFirestoreFields(data: Record<string, unknown>): FirestoreFields {
  const fields: FirestoreFields = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) fields[key] = toFirestoreValue(value);
  }
  return fields;
}

export function fromFirestoreValue(value: FirestoreWireValue): unknown {
  if ("nullValue" in value) return null;
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) {
    const number = Number(value.integerValue);
    return Number.isSafeInteger(number) ? number : value.integerValue;
  }
  if ("doubleValue" in value) return value.doubleValue;
  if ("timestampValue" in value) {
    const milliseconds = Date.parse(String(value.timestampValue));
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  if ("arrayValue" in value) {
    const array = value.arrayValue as { values?: FirestoreWireValue[] } | undefined;
    return (array?.values ?? []).map(fromFirestoreValue);
  }
  if ("mapValue" in value) {
    const map = value.mapValue as { fields?: FirestoreFields } | undefined;
    return decodeFirestoreFields(map?.fields ?? {});
  }
  if ("referenceValue" in value) return value.referenceValue;
  return null;
}

export function decodeFirestoreFields(fields: FirestoreFields): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, fromFirestoreValue(value)]));
}

interface FirestoreWireDocument {
  name?: string;
  fields?: FirestoreFields;
}

export interface FirestoreDocument<T extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  data: T;
}

function toDocument<T extends Record<string, unknown>>(document: FirestoreWireDocument): FirestoreDocument<T> {
  const name = document.name ?? "";
  const id = name.split("/").pop() ?? "";
  if (!id) throw new FirestoreRestError(502, "Invalid Firestore document response");
  return { id: decodeURIComponent(id), data: decodeFirestoreFields(document.fields ?? {}) as T };
}

async function requestJson<T>(
  url: string,
  token: string | undefined,
  init: RequestInit,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
  } catch {
    throw new FirestoreRestError(0, "Firestore network request failed");
  }
  if (!response.ok) {
    throw new FirestoreRestError(response.status, "Firestore request failed");
  }
  if (response.status === 204) return undefined as T;
  try {
    return await response.json() as T;
  } catch {
    throw new FirestoreRestError(502, "Invalid Firestore response");
  }
}

export async function listFirestoreSubcollection<T extends Record<string, unknown>>(
  parentDocumentPath: string,
  collectionId: string,
  token: string | undefined,
  limit = 500,
): Promise<Array<FirestoreDocument<T>>> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(collectionId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new FirestoreRestError(400, "Invalid Firestore query");
  }
  const parentPath = encodePath(parentDocumentPath);
  const url = `${firestoreRoot()}/${parentPath}:runQuery`;
  const result = await requestJson<Array<{ document?: FirestoreWireDocument }>>(url, token, {
    method: "POST",
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        orderBy: [{ field: { fieldPath: "createdAt" }, direction: "ASCENDING" }],
        limit,
      },
    }),
  });
  return result.filter((row) => row.document).map((row) => toDocument<T>(row.document!));
}


export async function queryFirestoreCollection<T extends Record<string, unknown>>(
  collectionId: string,
  structuredQuery: Record<string, unknown>,
  token?: string,
  parentDocumentPath?: string,
): Promise<Array<FirestoreDocument<T>>> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(collectionId)) {
    throw new FirestoreRestError(400, "Invalid Firestore collection");
  }
  const parentPath = parentDocumentPath ? `/${encodePath(parentDocumentPath)}` : "";
  const url = `${firestoreRoot()}${parentPath}:runQuery`;
  const result = await requestJson<Array<{ document?: FirestoreWireDocument }>>(url, token, {
    method: "POST",
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        ...structuredQuery,
      },
    }),
  });
  return result.filter((row) => row.document).map((row) => toDocument<T>(row.document!));
}

export async function createFirestoreDocument<T extends Record<string, unknown>>(
  collectionPath: string,
  documentId: string,
  data: T,
  token: string,
): Promise<FirestoreDocument<T>> {
  const path = encodePath(collectionPath);
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(documentId)) {
    throw new FirestoreRestError(400, "Invalid Firestore document ID");
  }
  const url = `${firestoreRoot()}/${path}?documentId=${encodeURIComponent(documentId)}`;
  const document = await requestJson<FirestoreWireDocument>(url, token, {
    method: "POST",
    body: JSON.stringify({ fields: encodeFirestoreFields(data) }),
  });
  return toDocument<T>(document);
}

export async function patchFirestoreDocument<T extends Record<string, unknown>>(
  documentPath: string,
  changes: T,
  token: string,
): Promise<FirestoreDocument<T>> {
  const path = encodePath(documentPath);
  const keys = Object.keys(changes);
  if (keys.length === 0 || keys.some((key) => !/^[A-Za-z0-9_-]{1,100}$/.test(key))) {
    throw new FirestoreRestError(400, "Invalid Firestore update");
  }
  const query = new URLSearchParams();
  for (const key of keys) query.append("updateMask.fieldPaths", key);
  const document = await requestJson<FirestoreWireDocument>(`${firestoreRoot()}/${path}?${query.toString()}`, token, {
    method: "PATCH",
    body: JSON.stringify({ fields: encodeFirestoreFields(changes) }),
  });
  return toDocument<T>(document);
}


/** Read a single document using the caller's Firebase ID token and Firestore Rules. */
export async function getFirestoreDocument<T extends Record<string, unknown>>(
  documentPath: string,
  token: string,
): Promise<FirestoreDocument<T>> {
  const path = encodePath(documentPath);
  const document = await requestJson<FirestoreWireDocument>(`${firestoreRoot()}/${path}`, token, {
    method: "GET",
  });
  return toDocument<T>(document);
}

/** Delete only the addressed document; Firestore Rules decide whether the caller owns it. */
export async function deleteFirestoreDocument(
  documentPath: string,
  token: string,
): Promise<void> {
  const path = encodePath(documentPath);
  await requestJson<FirestoreWireDocument>(`${firestoreRoot()}/${path}`, token, {
    method: "DELETE",
  });
}
