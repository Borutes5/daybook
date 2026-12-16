/**
 * Cloud adapter. Screens talk to load/save/subscribe/signIn/signOut/onSync only.
 * Each trip, item, and change is its own Firestore document under households/{id}.
 */

import { initializeApp } from "../vendor/firebase/firebase-app.js";
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
} from "../vendor/firebase/firebase-auth.js";
import {
  collection,
  doc,
  initializeFirestore,
  memoryLocalCache,
  onSnapshot,
  persistentLocalCache,
  runTransaction,
  waitForPendingWrites,
  writeBatch,
} from "../vendor/firebase/firebase-firestore.js";
import { normalize } from "./storage.js";
import {
  diffById,
  firstNameFromAccount,
  householdPaths,
  itemWriteWins,
  keptNewerEditTrace,
  mergeById,
  overlayOfflineItems,
  syncMode,
} from "./sync.js";

const BATCH_LIMIT = 400;
const OUTBOX_KEY = "daybook-offline-items";

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function mapError(error) {
  const code = String(error?.code || "");
  if (code === "permission-denied") {
    return fail("not-allowed", "This Google account isn't on the Daybook household list");
  }
  if (code === "unauthenticated") return fail("auth-required", "Sign in required");
  return error;
}

function emptyState() {
  return { schemaVersion: 1, seeded: true, trips: [], items: [], changeLog: [] };
}

function openFirestore(app) {
  try {
    // Single-tab persistent cache. Multi-tab coordination is unreliable in the
    // iOS home-screen web app, and this household uses one window.
    return initializeFirestore(app, { localCache: persistentLocalCache() });
  } catch (error) {
    const message = String(error?.code || error?.message || "");
    if (message.includes("already")) {
      try {
        return initializeFirestore(app, { localCache: memoryLocalCache() });
      } catch {
        /* A previous call already chose the cache. */
      }
    }
    throw error;
  }
}

function accountOf(user) {
  if (!user) return null;
  const firstName = firstNameFromAccount(user);
  return {
    name: String(user.displayName || "").trim() || firstName,
    email: String(user.email || "").trim(),
    firstName,
    uid: String(user.uid || ""),
  };
}

function waitForUser(auth) {
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (user) => {
      stop();
      resolve(user || null);
    });
  });
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

export async function createFirebaseAdapter(config) {
  const paths = householdPaths(config.householdId);
  const app = initializeApp(config.firebase, "daybook");
  const auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  });
  const db = openFirestore(app);
  await waitForUser(auth);

  let serverState = null;
  let remoteSnapshot = null;
  let knownChangeIds = [];
  let flushing = null;
  let notingDrops = false;
  let dataListener = null;
  let syncListener = null;
  let unsubs = [];
  const buckets = { trips: null, items: null, changes: null };
  const listenerNames = ["trips", "items", "changes"];
  const meta = {};
  let lastError = "";
  let readyResolve = null;
  let readyReject = null;
  let ready = null;

  function freshListener() {
    return { seen: false, fromCache: true, pending: false, error: "" };
  }

  function resetListeners() {
    for (const name of listenerNames) meta[name] = freshListener();
    lastError = "";
  }

  resetListeners();

  function onlineNow() {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  }

  function syncDetail() {
    const detail = { lastError };
    for (const name of listenerNames) detail[name] = { ...meta[name] };
    return detail;
  }

  function emitSync() {
    if (!syncListener) return;
    const user = auth.currentUser;
    if (!user) {
      syncListener({ mode: "signed-out", account: null, detail: syncDetail() });
      return;
    }
    const mode = syncMode({ online: onlineNow(), listeners: meta });
    syncListener({ mode, account: accountOf(user), detail: syncDetail() });
  }

  function assembled() {
    const changes = (buckets.changes || []).slice().sort((a, b) => (a.at || 0) - (b.at || 0) || String(a.id).localeCompare(String(b.id)));
    knownChangeIds = changes.map((entry) => entry.id);
    return normalize({
      schemaVersion: 1,
      seeded: true,
      trips: buckets.trips || [],
      items: buckets.items || [],
      changeLog: changes,
    });
  }

  function publish() {
    remoteSnapshot = assembled();
    const over = overlayOfflineItems(remoteSnapshot, readOutbox());
    serverState = normalize(over.state);
    if (readyResolve) {
      readyResolve(serverState);
      readyResolve = null;
      readyReject = null;
    }
    emitSync();
    if (dataListener) dataListener(serverState);
    if (over.dropped.length) noteDrops(over.dropped);
    void flushOutbox();
  }

  function watch() {
    if (unsubs.length) return ready;
    ready = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    // Subcollections only. The households/reyes document itself is never read or written.
    // includeMetadataChanges is required: a server ack of an unchanged snapshot
    // (including an empty changes collection) is metadata-only, and without this
    // flag hasPendingWrites stays true and the header stays on Syncing.
    for (const name of listenerNames) {
      const unsubscribe = onSnapshot(collection(db, paths[name]), { includeMetadataChanges: true }, (snap) => {
        buckets[name] = snap.docs.map((entry) => ({ ...entry.data(), id: entry.id }));
        meta[name] = {
          seen: true,
          fromCache: snap.metadata.fromCache === true,
          pending: snap.metadata.hasPendingWrites === true,
          error: "",
        };
        if (listenerNames.every((key) => meta[key].seen)) publish();
        else emitSync();
      }, (error) => {
        const mapped = mapError(error);
        const code = mapped?.code || error?.code || "unknown";
        lastError = code;
        meta[name] = { ...meta[name], seen: true, error: code };
        emitSync();
        if (readyReject) {
          readyReject(mapped);
          readyResolve = null;
          readyReject = null;
        }
        if (mapped?.code === "not-allowed" && syncListener) {
          syncListener({
            mode: "signed-out",
            account: accountOf(auth.currentUser),
            errorCode: "not-allowed",
            detail: syncDetail(),
          });
        }
      });
      unsubs.push(unsubscribe);
    }
    return ready;
  }

  function stop() {
    for (const unsubscribe of unsubs) unsubscribe();
    unsubs = [];
    buckets.trips = null;
    buckets.items = null;
    buckets.changes = null;
    remoteSnapshot = null;
    resetListeners();
    ready = null;
    readyResolve = null;
    readyReject = null;
  }

  function readOutbox() {
    try {
      const raw = JSON.parse(localStorage.getItem(OUTBOX_KEY) || "{}");
      const items = raw?.items && typeof raw.items === "object" && !Array.isArray(raw.items) ? raw.items : {};
      const changes = Array.isArray(raw?.changes) ? raw.changes : [];
      return { items, changes };
    } catch {
      return { items: {}, changes: [] };
    }
  }

  function writeOutbox(outbox) {
    try {
      const items = outbox?.items || {};
      const changes = outbox?.changes || [];
      if (!Object.keys(items).length && !changes.length) localStorage.removeItem(OUTBOX_KEY);
      else localStorage.setItem(OUTBOX_KEY, JSON.stringify({ items, changes }));
    } catch {
      /* Private mode can refuse. The open page still holds the edit. */
    }
  }

  function pruneOutbox(desired) {
    const outbox = readOutbox();
    const keep = new Set((desired.items || []).map((item) => item.id));
    let changed = false;
    for (const id of Object.keys(outbox.items)) {
      if (!keep.has(id)) {
        delete outbox.items[id];
        changed = true;
      }
    }
    if (!changed) return;
    outbox.changes = outbox.changes.filter((change) => outbox.items[change.itemId]);
    writeOutbox(outbox);
  }

  function parkItems(base, desired, items) {
    if (!items.length) return;
    const outbox = readOutbox();
    const ids = new Set(items.map((item) => item.id));
    for (const item of items) outbox.items[item.id] = plain(item);
    const known = new Set((base.changeLog || []).map((entry) => entry.id));
    for (const change of desired.changeLog || []) {
      if (!ids.has(change.itemId) || known.has(change.id)) continue;
      if (!outbox.changes.some((entry) => entry.id === change.id)) outbox.changes.push(plain(change));
    }
    writeOutbox(outbox);
  }

  function applyLost(base, desired, lost) {
    const lostIds = new Set(lost.map((entry) => entry.id));
    const remotes = new Map(lost.map((entry) => [entry.id, entry.remote]));
    const known = new Set((base.changeLog || []).map((entry) => entry.id));
    const changeLog = (desired.changeLog || []).filter((entry) => !lostIds.has(entry.itemId) || known.has(entry.id));
    const now = Date.now();
    lost.forEach((entry, index) => changeLog.push(keptNewerEditTrace(entry, now, index)));
    const items = (desired.items || []).map((item) => remotes.get(item.id) || item);
    return normalize({ ...desired, items, changeLog });
  }

  function stripPending(base, desired, pending) {
    const baseItems = new Map((base.items || []).map((item) => [item.id, item]));
    const items = [];
    for (const item of desired.items || []) {
      if (!pending.has(item.id)) {
        items.push(item);
        continue;
      }
      if (baseItems.has(item.id)) items.push(baseItems.get(item.id));
    }
    const known = new Set((base.changeLog || []).map((entry) => entry.id));
    const changeLog = (desired.changeLog || []).filter((entry) => !pending.has(entry.itemId) || known.has(entry.id));
    return normalize({ ...desired, items, changeLog });
  }

  function offlineWriteError(error) {
    const code = String(error?.code || "");
    return !onlineNow() || code === "unavailable" || code === "deadline-exceeded";
  }

  async function commitOneItem(baseItem, item) {
    if (!onlineNow()) return { win: "pending" };
    const ref = doc(db, paths.items, item.id);
    try {
      return await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const remote = snap.exists() ? { ...snap.data(), id: item.id } : null;
        const winner = itemWriteWins(baseItem, remote, item);
        if (winner === "remote" && remote) return { win: "remote", remote };
        if (winner === "same") return { win: "same", remote };
        tx.set(ref, plain(item));
        return { win: "local", remote };
      });
    } catch (error) {
      if (offlineWriteError(error)) return { win: "pending" };
      throw error;
    }
  }

  async function writeDocs(name, entries) {
    const docs = entries.filter((entry) => entry && entry.id);
    for (let index = 0; index < docs.length; index += BATCH_LIMIT) {
      const batch = writeBatch(db);
      for (const entry of docs.slice(index, index + BATCH_LIMIT)) {
        batch.set(doc(db, paths[name], entry.id), plain(entry));
      }
      await batch.commit();
    }
  }

  function noteDrops(dropped) {
    if (!dropped.length || notingDrops) return;
    const outbox = readOutbox();
    const traces = [];
    const now = Date.now();
    dropped.forEach((entry, index) => {
      if (!outbox.items[entry.id]) return;
      delete outbox.items[entry.id];
      traces.push(keptNewerEditTrace(entry, now, index));
    });
    if (!traces.length) return;
    const lostIds = new Set(traces.map((entry) => entry.itemId));
    outbox.changes = outbox.changes.filter((change) => !lostIds.has(change.itemId));
    if (!onlineNow()) outbox.changes.push(...traces);
    writeOutbox(outbox);
    if (serverState) {
      const seen = new Set((serverState.changeLog || []).map((entry) => entry.id));
      const changeLog = (serverState.changeLog || []).slice();
      for (const trace of traces) if (!seen.has(trace.id)) changeLog.push(trace);
      serverState = normalize({ ...serverState, changeLog });
      if (dataListener) dataListener(serverState);
    }
    if (onlineNow()) {
      notingDrops = true;
      writeDocs("changes", traces).catch((error) => {
        lastError = String(error?.code || "write-failed");
        emitSync();
      }).finally(() => {
        notingDrops = false;
      });
    }
  }

  function flushOutbox() {
    if (flushing || !onlineNow() || !auth.currentUser) return flushing || Promise.resolve();
    const outbox = readOutbox();
    const ids = Object.keys(outbox.items || {});
    if (!ids.length && !(outbox.changes || []).length) return Promise.resolve();
    flushing = (async () => {
      const lost = [];
      const still = {};
      const now = Date.now();
      for (const id of ids) {
        const item = outbox.items[id];
        const result = await commitOneItem(null, item);
        if (result.win === "pending") {
          still[id] = item;
          continue;
        }
        if (result.win === "remote") {
          lost.push({
            id,
            title: item.title,
            local: item,
            remote: result.remote,
          });
        }
      }
      const lostIds = new Set(lost.map((entry) => entry.id));
      const keptChanges = [];
      const writtenChanges = [];
      for (const change of outbox.changes || []) {
        if (still[change.itemId]) {
          keptChanges.push(change);
          continue;
        }
        if (lostIds.has(change.itemId)) continue;
        writtenChanges.push(change);
      }
      lost.forEach((entry, index) => writtenChanges.push(keptNewerEditTrace(entry, now, index)));
      writeOutbox({ items: still, changes: keptChanges });
      if (writtenChanges.length && onlineNow()) await writeDocs("changes", writtenChanges);
      if (serverState && (lost.length || writtenChanges.length)) {
        const map = new Map(serverState.items.map((item) => [item.id, item]));
        for (const entry of lost) if (entry.remote) map.set(entry.id, entry.remote);
        const seen = new Set(serverState.changeLog.map((entry) => entry.id));
        const changeLog = serverState.changeLog.slice();
        for (const change of writtenChanges) if (!seen.has(change.id)) changeLog.push(change);
        serverState = normalize({ ...serverState, items: [...map.values()], changeLog });
        if (dataListener) dataListener(serverState);
      }
    })().catch((error) => {
      if (!offlineWriteError(error)) {
        lastError = String(error?.code || "write-failed");
        emitSync();
      }
    }).finally(() => {
      flushing = null;
    });
    return flushing;
  }

  async function writeDiff(base, desired, skipItemIds = new Set()) {
    const groups = [
      ["trips", diffById(base.trips, desired.trips)],
      ["items", diffById(base.items, desired.items)],
      ["changes", diffById(base.changeLog, desired.changeLog)],
    ];
    const ops = [];
    for (const [name, diff] of groups) {
      for (const entry of diff.upserts) {
        if (name === "items" && skipItemIds.has(entry.id)) continue;
        ops.push({ kind: "set", ref: doc(db, paths[name], entry.id), data: plain(entry) });
      }
      for (const id of diff.deletes) {
        ops.push({ kind: "delete", ref: doc(db, paths[name], id) });
      }
    }
    const keepChanges = new Set(desired.changeLog.map((entry) => entry.id));
    const deletedChanges = new Set(groups[2][1].deletes);
    for (const id of knownChangeIds) {
      if (!keepChanges.has(id) && !deletedChanges.has(id)) {
        ops.push({ kind: "delete", ref: doc(db, paths.changes, id) });
      }
    }
    const commits = [];
    for (let index = 0; index < ops.length; index += BATCH_LIMIT) {
      const batch = writeBatch(db);
      for (const op of ops.slice(index, index + BATCH_LIMIT)) {
        if (op.kind === "set") batch.set(op.ref, op.data);
        else batch.delete(op.ref);
      }
      const commit = batch.commit();
      commits.push(commit);
      commit.catch((error) => {
        lastError = String(error?.code || "write-failed");
        emitSync();
        if (mapError(error)?.code === "not-allowed" && syncListener) {
          syncListener({
            mode: "signed-out",
            account: accountOf(auth.currentUser),
            errorCode: "not-allowed",
            detail: syncDetail(),
          });
        }
      });
    }
    if (!ops.length) return onlineNow();
    if (!onlineNow()) return false;
    let timer = 0;
    let acked = false;
    try {
      await Promise.race([
        Promise.all(commits).then(() => waitForPendingWrites(db)).then(() => {
          acked = true;
        }),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 4000);
        }),
      ]);
    } catch (error) {
      if (mapError(error)?.code === "not-allowed") throw error;
      lastError = String(error?.code || "write-failed");
      acked = false;
    } finally {
      clearTimeout(timer);
    }
    return acked;
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
      emitSync();
      void flushOutbox();
    });
    window.addEventListener("offline", emitSync);
  }

  const api = {
    kind: "firebase",
    saveSynced: true,
    currentUser() {
      return auth.currentUser;
    },
    pause: stop,
    async signIn() {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      try {
        // Popup, not redirect: Safari blocks the firebaseapp.com redirect
        // handshake when the app is served from another domain.
        await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      } catch (error) {
        const code = String(error?.code || "");
        if (code === "auth/popup-blocked" || code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
          throw fail(code, signInMessage(code));
        }
        if (code === "auth/network-request-failed") throw fail(code, "You need a connection to sign in.");
        throw error;
      }
    },
    async signOut() {
      stop();
      serverState = null;
      remoteSnapshot = null;
      await firebaseSignOut(auth);
      emitSync();
    },
    async load() {
      if (!auth.currentUser) throw fail("auth-required", "Sign in required");
      try {
        const state = await watch();
        await flushOutbox();
        return serverState || state || emptyState();
      } catch (error) {
        throw mapError(error);
      }
    },
    async save(next) {
      if (!auth.currentUser) throw fail("auth-required", "Sign in required");
      const desired = normalize(next);
      try {
        if (!unsubs.length) await watch();
      } catch (error) {
        throw mapError(error);
      }
      const base = remoteSnapshot || serverState || emptyState();
      pruneOutbox(desired);
      const itemDiff = diffById(base.items, desired.items);
      const lost = [];
      const pending = new Set();
      const handled = new Set();
      try {
        if (!onlineNow()) {
          parkItems(base, desired, itemDiff.upserts);
          for (const item of itemDiff.upserts) pending.add(item.id);
        } else {
          for (const item of itemDiff.upserts) {
            const prior = base.items.find((entry) => entry.id === item.id) || null;
            const result = await commitOneItem(prior, item);
            handled.add(item.id);
            if (result.win === "pending") {
              parkItems(base, desired, [item]);
              pending.add(item.id);
              continue;
            }
            if (result.win === "remote") {
              lost.push({
                id: item.id,
                title: item.title,
                local: item,
                remote: result.remote,
              });
            }
          }
        }
        let working = desired;
        if (lost.length) working = applyLost(base, working, lost);
        if (pending.size) working = stripPending(base, working, pending);
        const skip = new Set([...handled, ...pending, ...lost.map((entry) => entry.id)]);
        api.saveSynced = pending.size ? false : await writeDiff(base, working, skip);
        const current = remoteSnapshot || base;
        const merged = normalize({
          schemaVersion: 1,
          seeded: true,
          trips: mergeById(current.trips, base.trips, working.trips),
          items: mergeById(current.items, base.items, working.items),
          changeLog: mergeById(current.changeLog, base.changeLog, working.changeLog)
            .sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id))),
        });
        const remotes = new Map(lost.map((entry) => [entry.id, entry.remote]));
        const items = merged.items.map((item) => remotes.get(item.id) || item);
        const over = overlayOfflineItems(normalize({ ...merged, items }), readOutbox());
        serverState = normalize(over.state);
        if (over.dropped.length) noteDrops(over.dropped);
        emitSync();
        return serverState;
      } catch (error) {
        throw mapError(error);
      }
    },
    subscribe(listener) {
      dataListener = listener;
      if (serverState) listener(serverState);
      const starting = unsubs.length ? Promise.resolve() : watch().catch((error) => {
        if (syncListener && mapError(error)?.code === "not-allowed") {
          syncListener({ mode: "signed-out", account: accountOf(auth.currentUser), errorCode: "not-allowed" });
        }
      });
      starting.catch(() => {});
      return () => {
        if (dataListener === listener) dataListener = null;
      };
    },
    onSync(listener) {
      syncListener = listener;
      emitSync();
      return () => {
        if (syncListener === listener) syncListener = null;
      };
    },
  };
  return api;
}

function signInMessage(code) {
  const standalone = typeof window !== "undefined" && (
    window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true
  );
  if (code === "auth/popup-blocked") {
    return standalone
      ? "The Google window was blocked. On the home-screen icon, open Daybook in Safari and sign in there."
      : "The Google window was blocked. Allow pop-ups for this site, then try Sign in with Google again.";
  }
  if (standalone) {
    return "The Google window closed before sign-in finished. If this is the home-screen icon, open https://borutes5.github.io/daybook/ in Safari and sign in there. The icon keeps its own storage, so that window cannot always hand the sign-in back.";
  }
  return "The Google window closed before sign-in finished. Try Sign in with Google again.";
}
