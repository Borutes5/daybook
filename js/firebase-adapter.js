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
  waitForPendingWrites,
  writeBatch,
} from "../vendor/firebase/firebase-firestore.js";
import { normalize } from "./storage.js";
import { diffById, firstNameFromAccount, householdPaths, mergeById, syncMode } from "./sync.js";

const BATCH_LIMIT = 400;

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
  let knownChangeIds = [];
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
    serverState = assembled();
    if (readyResolve) {
      readyResolve(serverState);
      readyResolve = null;
      readyReject = null;
    }
    emitSync();
    if (dataListener) dataListener(serverState);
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
    resetListeners();
    ready = null;
    readyResolve = null;
    readyReject = null;
  }

  async function writeDiff(base, desired) {
    const groups = [
      ["trips", diffById(base.trips, desired.trips)],
      ["items", diffById(base.items, desired.items)],
      ["changes", diffById(base.changeLog, desired.changeLog)],
    ];
    const ops = [];
    for (const [name, diff] of groups) {
      for (const entry of diff.upserts) {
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
    window.addEventListener("online", emitSync);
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
      await firebaseSignOut(auth);
      emitSync();
    },
    async load() {
      if (!auth.currentUser) throw fail("auth-required", "Sign in required");
      try {
        const state = await watch();
        return state || emptyState();
      } catch (error) {
        throw mapError(error);
      }
    },
    async save(next) {
      if (!auth.currentUser) throw fail("auth-required", "Sign in required");
      const desired = normalize(next);
      const base = serverState || emptyState();
      try {
        if (!unsubs.length) await watch();
        api.saveSynced = await writeDiff(base, desired);
      } catch (error) {
        throw mapError(error);
      }
      const current = serverState || base;
      const merged = normalize({
        schemaVersion: 1,
        seeded: true,
        trips: mergeById(current.trips, base.trips, desired.trips),
        items: mergeById(current.items, base.items, desired.items),
        changeLog: mergeById(current.changeLog, base.changeLog, desired.changeLog)
          .sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id))),
      });
      serverState = merged;
      emitSync();
      return merged;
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
