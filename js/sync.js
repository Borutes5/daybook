/**
 * Pure helpers for household sync. No Firebase imports, so tests can run them
 * in Node. Documents live at:
 *   households/{householdId}/trips/{tripId}
 *   households/{householdId}/items/{itemId}
 *   households/{householdId}/changes/{changeId}
 */

export function householdPaths(householdId) {
  const id = String(householdId || "").trim() || "reyes";
  const root = `households/${id}`;
  return {
    root,
    trips: `${root}/trips`,
    items: `${root}/items`,
    changes: `${root}/changes`,
  };
}

export function firstNameFromAccount(user) {
  const display = String(user?.displayName || "").trim();
  if (display) return display.split(/\s+/)[0].slice(0, 40);
  const email = String(user?.email || "").trim();
  const local = email.split("@")[0];
  return local.slice(0, 40);
}

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Docs to write or delete so two editors of different records do not clobber each other. */
export function diffById(before, after) {
  const beforeMap = new Map((before || []).map((entry) => [entry.id, entry]));
  const afterMap = new Map((after || []).map((entry) => [entry.id, entry]));
  const upserts = [];
  const deletes = [];
  for (const [id, entry] of afterMap) {
    if (stableStringify(beforeMap.get(id)) !== stableStringify(entry)) upserts.push(entry);
  }
  for (const id of beforeMap.keys()) {
    if (!afterMap.has(id)) deletes.push(id);
  }
  return { upserts, deletes };
}

/**
 * Apply only the records that changed between base and desired onto current.
 * A remote edit to some other record stays put.
 */
export function mergeById(current, base, desired) {
  const currentMap = new Map((current || []).map((entry) => [entry.id, entry]));
  const baseMap = new Map((base || []).map((entry) => [entry.id, entry]));
  const desiredMap = new Map((desired || []).map((entry) => [entry.id, entry]));
  for (const id of baseMap.keys()) {
    if (!desiredMap.has(id)) currentMap.delete(id);
  }
  for (const [id, entry] of desiredMap) {
    if (stableStringify(baseMap.get(id)) !== stableStringify(entry)) currentMap.set(id, entry);
  }
  return [...currentMap.values()];
}

export function snapshotRecords(docs) {
  return docs.map((entry) => {
    const data = entry.data && typeof entry.data === "function" ? entry.data() : entry.data || entry;
    return { ...data, id: entry.id || data.id };
  });
}

/**
 * Header status. Synced only when online and every listener's latest snapshot
 * came from the server (`fromCache === false`) with no pending writes.
 * An empty server snapshot counts. Offline wins over a cache-only view.
 */
export function syncMode({ online, listeners }) {
  if (!online) return "offline";
  const entries = Object.values(listeners || {});
  if (!entries.length) return "syncing";
  const ready = entries.every((entry) => entry && entry.seen && entry.fromCache === false && !entry.pending);
  return ready ? "synced" : "syncing";
}
