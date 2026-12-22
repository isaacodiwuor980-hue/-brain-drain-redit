/**
 * Brain lists — real, local-first organization of saved Brains (restores the
 * "Brain lists" dropdown that previously said "List management is not
 * connected"). Bounded, owner-keyed localStorage persistence, labelled
 * "saved on this device" in the UI (AGENTS.md local-state rule).
 */
export interface BrainList {
  id: string;
  name: string;
  brainIds: string[];
  createdAt: number;
  updatedAt: number;
}

const MAX_LISTS = 50;
const MAX_NAME = 80;

const keyFor = (ownerId: string) => `mindspool-local-brain-lists-${ownerId}`;

function loadAll(
  ownerId: string,
  storage: Pick<Storage, "getItem"> = window.localStorage,
): BrainList[] {
  try {
    const raw = storage.getItem(keyFor(ownerId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BrainList =>
        !!item &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        Array.isArray(item.brainIds),
    );
  } catch {
    return [];
  }
}

function persist(
  ownerId: string,
  lists: BrainList[],
  storage: Pick<Storage, "setItem"> = window.localStorage,
): BrainList[] {
  const bounded = lists.slice(0, MAX_LISTS);
  try {
    storage.setItem(keyFor(ownerId), JSON.stringify(bounded));
  } catch {
    // Storage may be unavailable (quota/private mode) — keep the UI honest by
    // returning what would have been saved only on success paths elsewhere.
    throw new Error("Lists could not be saved on this device.");
  }
  return bounded;
}

export function loadBrainLists(ownerId: string, storage?: Pick<Storage, "getItem">): BrainList[] {
  return loadAll(ownerId, storage);
}

export function createBrainList(
  ownerId: string,
  name: string,
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
): BrainList[] {
  const trimmed = name.trim().slice(0, MAX_NAME);
  if (!trimmed) throw new Error("A list needs a name.");
  const lists = loadAll(ownerId, storage);
  if (lists.length >= MAX_LISTS) throw new Error(`List limit reached (${MAX_LISTS}).`);
  if (lists.some((list) => list.name.toLowerCase() === trimmed.toLowerCase())) {
    throw new Error("A list with that name already exists.");
  }
  const created: BrainList = {
    id: crypto.randomUUID(),
    name: trimmed,
    brainIds: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  return persist(ownerId, [...lists, created], storage);
}

export function deleteBrainList(
  ownerId: string,
  listId: string,
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
): BrainList[] {
  return persist(
    ownerId,
    loadAll(ownerId, storage).filter((list) => list.id !== listId),
    storage,
  );
}

export function toggleBrainInList(
  ownerId: string,
  listId: string,
  brainId: string,
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
): BrainList[] {
  const lists = loadAll(ownerId, storage);
  return persist(
    ownerId,
    lists.map((list) => {
      if (list.id !== listId) return list;
      const has = list.brainIds.includes(brainId);
      return {
        ...list,
        brainIds: has ? list.brainIds.filter((id) => id !== brainId) : [...list.brainIds, brainId],
        updatedAt: Date.now(),
      };
    }),
    storage,
  );
}

export function listsContaining(lists: BrainList[], brainId: string): string[] {
  return lists.filter((list) => list.brainIds.includes(brainId)).map((list) => list.id);
}
