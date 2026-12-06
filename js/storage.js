/**
 * Storage adapter contract
 * -----------------------
 * The UI in app.js calls only these methods. A Firebase adapter must match
 * them so the screens do not change. See README for the Firestore wiring.
 *
 *   load() -> Promise<AppState>
 *   save(state) -> Promise<void>
 *   subscribe(listener) -> unsubscribe
 *   signIn() -> Promise<void>          optional, firebase only
 *   signOut() -> Promise<void>         optional, firebase only
 *
 * load() rejects with Error { code: "auth-required" } when a remote adapter
 * needs Google sign-in, and { code: "not-allowed" } when the account is not
 * one of the four household emails. The local adapter never throws those.
 *
 * AppState: { schemaVersion: 1, seeded: boolean, trips: Trip[], items: Item[], changeLog: Change[] }
 * Trip:  id, name, startDate, endDate, dayLocations, sample, createdAt, updatedAt
 *        dayLocations: { "YYYY-MM-DD": string }  (each value up to 80 characters)
 * Item:  id, tripId, day|null, time, endTime, title, category, place,
 *        address, mapLink, bookingRef, notes, sortIndex, createdAt, updatedAt
 * Change: id, at, title, fromDay|null, toDay|null, action, itemId, byName,
 *         positionsBefore, positionsAfter
 *         action is moved | edited | added | deleted
 *         byName is the editor's first name, or "" on this device only
 *         positions* are [{ id, day|null, sortIndex }] and are kept for moved entries
 */

import { isDate, normalizeTime, sanitizeUrl } from "./util.js";

const DB_NAME = "daybook";
const DB_STORE = "kv";
const DB_KEY = "state";
const LS_KEY = "daybook-state-v1";
const CATEGORY_IDS = new Set(["flight", "hotel", "activity", "food", "transport", "note"]);

const SAMPLE_TRIP_ID = "sample-trip";
const MAX_LOCATION = 80;
const MAX_CHANGES = 50;
const MAX_POSITIONS = 500;
const CHANGE_ACTIONS = new Set(["moved", "edited", "added", "deleted"]);

function sampleState(now = Date.now()) {
  const trip = {
    id: SAMPLE_TRIP_ID,
    name: "Sample trip (example data)",
    startDate: "2026-12-05",
    endDate: "2026-12-07",
    sample: true,
    createdAt: now,
    updatedAt: now,
  };
  const item = (partial, sortIndex) => ({
    id: partial.id,
    tripId: SAMPLE_TRIP_ID,
    day: partial.day,
    time: partial.time || "",
    endTime: partial.endTime || "",
    title: partial.title,
    category: partial.category,
    place: partial.place || "",
    address: partial.address || "",
    mapLink: "",
    bookingRef: partial.bookingRef || "",
    notes: partial.notes || "",
    sortIndex,
    createdAt: now,
    updatedAt: now,
  });
  return {
    schemaVersion: 1,
    seeded: true,
    trips: [trip],
    items: [
      item({
        id: "sample-flight",
        day: "2026-12-05",
        time: "09:30",
        endTime: "12:00",
        title: "Example flight to Sample City",
        category: "flight",
        place: "Sample Airport",
        address: "1 Example Road, Sample City",
        bookingRef: "DEMO-1001",
        notes: "Example data only. Delete this trip when you add your own.",
      }, 0),
      item({
        id: "sample-hotel",
        day: "2026-12-05",
        time: "15:00",
        title: "Check in at Example Hotel",
        category: "hotel",
        place: "Example Hotel",
        address: "20 Sample Street, Sample City",
        bookingRef: "DEMO-HOTEL",
      }, 1),
      item({
        id: "sample-museum",
        day: "2026-12-06",
        time: "10:00",
        endTime: "12:00",
        title: "Example museum visit",
        category: "activity",
        place: "Sample Museum",
        address: "5 Gallery Lane, Sample City",
      }, 0),
      item({
        id: "sample-lunch",
        day: "2026-12-06",
        time: "13:00",
        title: "Lunch at Example Cafe",
        category: "food",
        place: "Example Cafe",
      }, 1),
      item({
        id: "sample-train",
        day: "2026-12-07",
        time: "18:00",
        title: "Example train to the airport",
        category: "transport",
        place: "Sample Station",
      }, 0),
      item({
        id: "sample-idea",
        day: null,
        title: "Example idea for later",
        category: "note",
        notes: "Unscheduled ideas live here until you give them a day.",
      }, 0),
    ],
  };
}

export function normalize(raw) {
  const trips = [];
  const seenTrips = new Set();
  for (const entry of Array.isArray(raw?.trips) ? raw.trips : []) {
    if (!entry || typeof entry !== "object") continue;
    const id = String(entry.id || "").trim();
    const name = String(entry.name || "").trim();
    const startDate = String(entry.startDate || "");
    const endDate = String(entry.endDate || "");
    if (!id || !name || seenTrips.has(id) || !isDate(startDate) || !isDate(endDate)) continue;
    if (endDate < startDate) continue;
    seenTrips.add(id);
    trips.push({
      id,
      name: name.slice(0, 140),
      startDate,
      endDate,
      dayLocations: normalizeDayLocations(entry.dayLocations),
      sample: Boolean(entry.sample),
      createdAt: finiteNumber(entry.createdAt),
      updatedAt: finiteNumber(entry.updatedAt),
    });
  }

  const items = [];
  const seenItems = new Set();
  for (const entry of Array.isArray(raw?.items) ? raw.items : []) {
    if (!entry || typeof entry !== "object") continue;
    const id = String(entry.id || "").trim();
    const tripId = String(entry.tripId || "").trim();
    const title = String(entry.title || "").trim();
    if (!id || !tripId || !title || !seenTrips.has(tripId) || seenItems.has(id)) continue;
    seenItems.add(id);
    const day = isDate(entry.day) ? String(entry.day) : null;
    items.push({
      id,
      tripId,
      day,
      time: normalizeTime(entry.time),
      endTime: normalizeTime(entry.endTime),
      title: title.slice(0, 140),
      category: CATEGORY_IDS.has(entry.category) ? entry.category : "note",
      place: String(entry.place || "").slice(0, 200),
      address: String(entry.address || "").slice(0, 300),
      mapLink: sanitizeUrl(entry.mapLink),
      bookingRef: String(entry.bookingRef || "").slice(0, 80),
      notes: String(entry.notes || "").slice(0, 2000),
      sortIndex: finiteNumber(entry.sortIndex),
      createdAt: finiteNumber(entry.createdAt),
      updatedAt: finiteNumber(entry.updatedAt),
    });
  }

  return {
    schemaVersion: 1,
    seeded: raw?.seeded !== false,
    trips,
    items,
    changeLog: normalizeChangeLog(raw?.changeLog),
  };
}

function normalizeDayLocations(raw) {
  const locations = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return locations;
  for (const [key, value] of Object.entries(raw)) {
    if (!isDate(key)) continue;
    const text = String(value ?? "").trim().replace(/\s+/g, " ");
    if (!text) continue;
    locations[key] = text.slice(0, MAX_LOCATION);
    if (Object.keys(locations).length >= MAX_POSITIONS) break;
  }
  return locations;
}

function normalizePositions(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const positions = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const id = String(entry.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const sortIndex = Number(entry.sortIndex);
    positions.push({
      id,
      day: isDate(entry.day) ? String(entry.day) : null,
      sortIndex: Number.isFinite(sortIndex) ? sortIndex : 0,
    });
    if (positions.length >= MAX_POSITIONS) break;
  }
  return positions;
}

function normalizeChangeLog(raw) {
  if (!Array.isArray(raw)) return [];
  const changes = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const action = String(entry.action || "");
    const title = String(entry.title || "").trim();
    if (!CHANGE_ACTIONS.has(action) || !title) continue;
    const moved = action === "moved";
    changes.push({
      id: String(entry.id || "").trim() || `change-${changes.length}-${finiteNumber(entry.at)}`,
      at: finiteNumber(entry.at),
      title: title.slice(0, 140),
      fromDay: isDate(entry.fromDay) ? String(entry.fromDay) : null,
      toDay: isDate(entry.toDay) ? String(entry.toDay) : null,
      action,
      itemId: String(entry.itemId || "").trim(),
      tripId: String(entry.tripId || "").trim(),
      byName: String(entry.byName || "").trim().slice(0, 40),
      byUid: String(entry.byUid || "").trim(),
      positionsBefore: moved ? normalizePositions(entry.positionsBefore) : [],
      positionsAfter: moved ? normalizePositions(entry.positionsAfter) : [],
    });
  }
  return changes.slice(-MAX_CHANGES);
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : Date.now();
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("IndexedDB is unavailable"));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open IndexedDB"));
  });
}

function idbGet(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(DB_KEY);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error || new Error("Could not read IndexedDB"));
  });
}

function idbSet(db, value) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE).put(value, DB_KEY);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error("Could not write IndexedDB"));
  });
}

function readLocalStorage() {
  try {
    const text = localStorage.getItem(LS_KEY);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function writeLocalStorage(value) {
  localStorage.setItem(LS_KEY, JSON.stringify(value));
}

/**
 * Local adapter: one IndexedDB record, localStorage if IndexedDB cannot open.
 * subscribe() is a no-op because nothing else writes this device's data.
 */
export function createLocalAdapter() {
  let dbPromise = null;
  let useLocalStorage = false;

  async function database() {
    if (useLocalStorage) return null;
    if (!dbPromise) {
      dbPromise = openDb().catch(() => {
        useLocalStorage = true;
        return null;
      });
    }
    return dbPromise;
  }

  async function readRaw() {
    const db = await database();
    if (db) return idbGet(db);
    return readLocalStorage();
  }

  async function writeRaw(value) {
    const db = await database();
    if (db) {
      await idbSet(db, value);
      return;
    }
    writeLocalStorage(value);
  }

  const api = {
    kind: "local",
    saveSynced: true,
    async load() {
      const raw = await readRaw();
      if (!raw) {
        const initial = normalize(sampleState());
        await writeRaw(initial);
        return initial;
      }
      const state = normalize(raw);
      if (!state.seeded && state.trips.length === 0) {
        const initial = normalize(sampleState());
        await writeRaw(initial);
        return initial;
      }
      return state;
    },
    async save(state) {
      const next = normalize({ ...state, schemaVersion: 1, seeded: true });
      await writeRaw(next);
      api.saveSynced = true;
    },
    async peek() {
      const raw = await readRaw();
      if (!raw) return null;
      return normalize(raw);
    },
    subscribe() {
      return () => {};
    },
    onSync(listener) {
      listener({ mode: "signed-out", account: null });
      return () => {};
    },
  };
  return api;
}
