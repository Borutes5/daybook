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

/** One-time places for the household trip that was synced before these were stored. */
export const NORTHERN_LIGHTS_2026_ID = "northern-lights-2026";

export const NORTHERN_LIGHTS_2026_LOCATIONS = {
  "2026-12-19": "Singapore → Helsinki (overnight flight)",
  "2026-12-20": "Helsinki → Tromsø",
  "2026-12-21": "Tromsø → Lofoten (Svolvær)",
  "2026-12-22": "Lofoten Islands",
  "2026-12-23": "Lofoten → Narvik",
  "2026-12-24": "Narvik → Abisko → Lapland",
  "2026-12-25": "Lapland (Christmas Day)",
  "2026-12-26": "Lapland, Rovaniemi area",
  "2026-12-27": "Ranua (glass igloo)",
  "2026-12-28": "Lapland → Oulu → Helsinki",
  "2026-12-29": "Helsinki",
  "2026-12-30": "Helsinki",
  "2026-12-31": "Helsinki → Singapore",
};

/** Fill blank or missing keys only. Returns true when the trip object changed. */
export function fillMissingDayLocations(trip, seed) {
  if (!trip || !seed) return false;
  if (!trip.dayLocations || typeof trip.dayLocations !== "object" || Array.isArray(trip.dayLocations)) {
    trip.dayLocations = {};
  }
  let changed = false;
  for (const [day, text] of Object.entries(seed)) {
    if (String(trip.dayLocations[day] || "").trim()) continue;
    const clean = String(text || "").trim();
    if (!clean) continue;
    trip.dayLocations[day] = clean;
    changed = true;
  }
  return changed;
}

export function applyNorthernLightsLocations(trips) {
  const trip = (trips || []).find((entry) => entry && entry.id === NORTHERN_LIGHTS_2026_ID);
  if (!trip) return false;
  const changed = fillMissingDayLocations(trip, NORTHERN_LIGHTS_2026_LOCATIONS);
  if (changed) trip.updatedAt = Date.now();
  return changed;
}

export function isOwnChange(entry, viewer) {
  if (!entry) return false;
  const uid = String(viewer?.uid || "");
  const name = String(viewer?.firstName || "");
  if (uid && entry.byUid) return entry.byUid === uid;
  if (name && entry.byName) return entry.byName === name;
  return !entry.byName && !entry.byUid;
}

export function changeBelongsToTrip(entry, trip, items) {
  if (!entry || !trip) return false;
  if (entry.tripId) return entry.tripId === trip.id;
  if (!entry.itemId) return false;
  const item = (items || []).find((candidate) => candidate.id === entry.itemId);
  return item?.tripId === trip.id;
}

/** Another person's change newer than lastSeenAt, and not individually dismissed. */
export function isUnseenChange(entry, { lastSeenAt = 0, seenItemIds = [], viewer } = {}) {
  if (!entry || isOwnChange(entry, viewer)) return false;
  if (Number(entry.at) <= Number(lastSeenAt || 0)) return false;
  if (entry.itemId && seenItemIds.includes(entry.itemId)) return false;
  return true;
}

export function unseenChangesForTrip(changes, trip, items, seen, viewer) {
  const lastSeenAt = Number(seen?.trips?.[trip.id] || 0);
  const itemMap = seen?.items?.[trip.id] || {};
  const seenItemIds = Object.keys(itemMap).filter((id) => itemMap[id]);
  return (changes || []).filter((entry) => changeBelongsToTrip(entry, trip, items) && isUnseenChange(entry, {
    lastSeenAt,
    seenItemIds,
    viewer,
  }));
}

export function itemUpdateLabel(changes) {
  const visible = (changes || []).filter((entry) => entry.action !== "deleted");
  if (!visible.length) return "";
  const latest = visible[visible.length - 1];
  const name = latest.byName || "Someone";
  return latest.action === "added" ? `Added by ${name}` : `Updated by ${name}`;
}

export function markTripSeenState(seen, tripId, now) {
  const next = {
    trips: { ...(seen?.trips || {}) },
    items: { ...(seen?.items || {}) },
  };
  next.trips[tripId] = now;
  next.items[tripId] = {};
  return next;
}

export function markItemSeenState(seen, tripId, itemId) {
  const next = {
    trips: { ...(seen?.trips || {}) },
    items: { ...(seen?.items || {}) },
  };
  next.items[tripId] = { ...(next.items[tripId] || {}), [itemId]: true };
  return next;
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
