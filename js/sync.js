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
  "2026-12-26": "Lapland (glass cabin)",
  "2026-12-27": "Ranua → Kuusamo",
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
  if (!trip.dayLocations || typeof trip.dayLocations !== "object" || Array.isArray(trip.dayLocations)) {
    trip.dayLocations = {};
  }
  // One-time fill for a copy that was stored before places existed.
  // Once any place is stored, a blank day is a clear and must stay blank.
  const hasPlace = Object.values(trip.dayLocations).some((value) => String(value || "").trim());
  if (hasPlace) return false;
  const changed = fillMissingDayLocations(trip, NORTHERN_LIGHTS_2026_LOCATIONS);
  if (changed) trip.updatedAt = Date.now();
  return changed;
}

function withoutStamp(item) {
  if (!item || typeof item !== "object") return null;
  const copy = { ...item };
  delete copy.updatedAt;
  return copy;
}

/**
 * Which copy of one item to keep when the local save and the server both
 * diverged from the same base. "remote" means a newer server edit wins.
 * "same" means the content matches and nothing should be written.
 */
export function itemWriteWins(baseItem, remoteItem, localItem) {
  if (!localItem) return "remote";
  if (!remoteItem) return "local";
  const localBody = stableStringify(withoutStamp(localItem));
  const remoteBody = stableStringify(withoutStamp(remoteItem));
  if (localBody === remoteBody) return "same";
  const baseBody = stableStringify(withoutStamp(baseItem));
  const localChanged = !baseItem || baseBody !== localBody;
  const remoteChanged = !baseItem || baseBody !== remoteBody;
  if (!localChanged) return "remote";
  if (!remoteChanged) return "local";
  return Number(remoteItem.updatedAt) > Number(localItem.updatedAt) ? "remote" : "local";
}

/** Keep a newer remote edit of an item this save also changed. Other items pass through. */
export function resolveItemWrites(baseItems, remoteItems, localItems) {
  const base = new Map((baseItems || []).map((item) => [item.id, item]));
  const remote = new Map((remoteItems || []).map((item) => [item.id, item]));
  const lost = [];
  const items = (localItems || []).map((item) => {
    const prior = base.get(item.id) || null;
    const current = remote.get(item.id) || null;
    const localChanged = !prior || stableStringify(withoutStamp(prior)) !== stableStringify(withoutStamp(item));
    if (!localChanged) return item;
    if (itemWriteWins(prior, current, item) === "remote" && current) {
      lost.push({
        id: item.id,
        title: String(item.title || current.title || "Item"),
        local: item,
        remote: current,
      });
      return current;
    }
    return item;
  });
  return { items, lost };
}

/** Recent-changes line for an edit that lost to a newer edit of the same item. */
export function keptNewerEditTrace(lost, now = Date.now(), salt = 0) {
  const title = String(lost?.title || "Item").trim() || "Item";
  return {
    id: `kept-${lost?.id || "item"}-${now}-${salt}`,
    at: now,
    title: `${title} (newer edit kept)`.slice(0, 140),
    fromDay: null,
    toDay: null,
    action: "edited",
    itemId: String(lost?.id || ""),
    tripId: String(lost?.remote?.tripId || lost?.local?.tripId || ""),
    byName: "",
    byUid: "",
    positionsBefore: [],
    positionsAfter: [],
  };
}

/**
 * Show offline item edits on top of the server snapshot.
 * A newer remote copy of that same item wins, and is reported in `dropped`.
 */
export function overlayOfflineItems(state, outbox) {
  const pending = outbox?.items && typeof outbox.items === "object" && !Array.isArray(outbox.items) ? outbox.items : {};
  const extra = Array.isArray(outbox?.changes) ? outbox.changes : [];
  const map = new Map((state?.items || []).map((item) => [item.id, item]));
  const dropped = [];
  for (const item of Object.values(pending)) {
    if (!item?.id) continue;
    const current = map.get(item.id) || null;
    const winner = itemWriteWins(null, current, item);
    if (winner === "remote" && current) {
      dropped.push({
        id: item.id,
        title: String(item.title || current.title || "Item"),
        local: item,
        remote: current,
      });
      continue;
    }
    if (winner === "same") continue;
    map.set(item.id, item);
  }
  const droppedIds = new Set(dropped.map((entry) => entry.id));
  const changeLog = (state?.changeLog || []).slice();
  const seen = new Set(changeLog.map((entry) => entry.id));
  for (const change of extra) {
    if (!change?.id || seen.has(change.id) || droppedIds.has(change.itemId)) continue;
    changeLog.push(change);
    seen.add(change.id);
  }
  return {
    state: { ...(state || {}), items: [...map.values()], changeLog },
    dropped,
  };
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
