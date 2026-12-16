/**
 * Daybook UI. All persistence goes through the storage adapter in storage.js.
 * To sync later, replace createAdapter() — the screens stay the same.
 */

import { installDrag } from "./drag.js";
import { createLocalAdapter, normalize } from "./storage.js";
import { applyNorthernLightsLocations, markItemSeenState, markTripSeenState, unseenChangesForTrip } from "./sync.js";
import {
  CATEGORIES,
  APP_VERSION,
  MAX_RENDER_DAYS,
  MAX_TRIP_DAYS,
  bucketDay,
  buildBackup,
  categoryById,
  dayNumber,
  dayToText,
  eachDay,
  escapeHtml,
  formatChangeLine,
  formatDayHeading,
  formatRange,
  formatTimeSpan,
  inclusiveDays,
  isDate,
  itemPositions,
  itemsOnDay,
  latestUndoableChange,
  mapLinks,
  normalizeTime,
  sanitizeUrl,
  sortedTrips,
  todayISO,
  tripIncludesToday,
  tripToText,
  uid,
  undoMove,
} from "./util.js";

const HOUSEHOLD = ["Denn", "Mitch", "Mika", "Maxine"];

const ICONS = {
  flight: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/></svg>',
  hotel: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm12-6h-8v7H3V5H1v15h2v-3h18v3h2v-9a4 4 0 0 0-4-4z"/></svg>',
  activity: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 17.3 6.2 3.7-1.6-7L22 9.2l-7.2-.6L12 2 9.2 8.6 2 9.2l5.4 4.8-1.6 7z"/></svg>',
  food: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11 9H9V2H7v7H5V2H3v7a4 4 0 0 0 3.8 4V22h2.5v-9A4 4 0 0 0 13 9V2h-2zm5-3v8h2.5v8H21V2a5 5 0 0 0-5 4z"/></svg>',
  transport: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.9 6c-.2-.6-.8-1-1.4-1h-11c-.7 0-1.2.4-1.4 1L3 12v8a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1h12v1a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-8zM6.5 16a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm11 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM5 11l1.5-4.5h11L19 11z"/></svg>',
  note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 17.2V21h3.8L17.8 9.9l-3.8-3.8zM20.7 7a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.8 3.8z"/></svg>',
  grip: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="7" r="1.4" fill="currentColor"/><circle cx="15" cy="7" r="1.4" fill="currentColor"/><circle cx="9" cy="12" r="1.4" fill="currentColor"/><circle cx="15" cy="12" r="1.4" fill="currentColor"/><circle cx="9" cy="17" r="1.4" fill="currentColor"/><circle cx="15" cy="17" r="1.4" fill="currentColor"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3.2 7.2 8H10v7h4V8h2.8L12 3.2zM5 14v5h14v-5h2v7H3v-7h2z"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m7 10 5 5 5-5z"/></svg>',
  reorder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 7h16v2H4zm0 4h16v2H4zm0 4h10v2H4z"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2zm0-8h-2V7h2z"/></svg>',
  updown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m7 9 5-5 5 5H7zm0 6h10l-5 5-5-5z"/></svg>',
};

const ui = {
  screen: "trips",
  tripId: null,
  view: "overview",
  arrange: false,
  expanded: null,
  online: true,
  sync: "signed-out",
  syncDetail: null,
  account: null,
  seen: { trips: {}, items: {} },
  scrollToday: false,
  openOnToday: false,
  forceTop: false,
  scrollDay: null,
};

const LOCAL_MODE_KEY = "daybook-mode";

let state = { schemaVersion: 1, seeded: true, trips: [], items: [], changeLog: [] };
let adapter = null;
let cloudAdapter = null;
let wired = false;
let stopData = () => {};
let stopSync = () => {};
let pendingImport = null;
let pendingUpload = null;
let toastTimer = 0;
let applyingLocal = false;
const recentDeletes = new Map();

async function boot() {
  ui.online = navigator.onLine;
  ui.seen = readSeen();
  wire();
  registerSW();
  const config = globalThis.DAYBOOK_FIREBASE;
  if (config) {
    try {
      const remote = await import("./firebase-adapter.js");
      cloudAdapter = await remote.createFirebaseAdapter(config);
    } catch {
      cloudAdapter = null;
    }
  }
  if (!cloudAdapter || localModeChosen()) {
    await startLocal();
    return;
  }
  adapter = cloudAdapter;
  if (!cloudAdapter.currentUser()) {
    showGate("auth-required");
    return;
  }
  bindAdapter();
  await enterShared();
}

function wire() {
  if (wired) return;
  wired = true;
  installDrag((drop) => {
    if (!ui.arrange) return;
    const item = state.items.find((entry) => entry.id === drop.itemId);
    const trip = item && state.trips.find((entry) => entry.id === item.tripId);
    if (!item || !trip) return;
    const before = itemPositions(state.items, trip.id);
    const fromDay = bucketDay(trip, item.day);
    if (!applyDrop(drop)) return;
    commitMove(item, trip, fromDay, before);
  });
  document.addEventListener("click", (event) => {
    const el = event.target.closest("[data-action]");
    if (!el || el.disabled) return;
    handleAction(el.dataset.action, el);
  });
  document.addEventListener("beforeinput", onSheetBeforeInput);
  document.addEventListener("paste", onSheetPaste);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      if (document.querySelector(".discard-ask:not([hidden])")) {
        hideDiscard();
        return;
      }
      if (document.querySelector(".sheet.is-editor")) {
        cancelItem();
        return;
      }
      closeSheet();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("[data-sheet='item']")) return;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.type !== "date" && target.type !== "time") return;
    if (!target.closest("#sheet-root .sheet-form")) return;
    event.preventDefault();
    saveOpenSheet();
  });
  document.addEventListener("change", onItemFieldChange);
  document.addEventListener("input", onItemFieldChange);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", pinEditorSheet);
    window.visualViewport.addEventListener("scroll", pinEditorSheet);
  }
  document.getElementById("import-file").addEventListener("change", onImportFile);
  window.addEventListener("online", setOnlineState);
  window.addEventListener("offline", setOnlineState);
  window.addEventListener("resize", () => {
    measureHeader();
    updateStuckHead();
  });
  let stuckFrame = 0;
  window.addEventListener("scroll", () => {
    if (stuckFrame) return;
    stuckFrame = requestAnimationFrame(() => {
      stuckFrame = 0;
      updateStuckHead();
    });
  }, { passive: true });
}

function localModeChosen() {
  try {
    return localStorage.getItem(LOCAL_MODE_KEY) === "local";
  } catch {
    return false;
  }
}

function rememberLocalMode() {
  try {
    localStorage.setItem(LOCAL_MODE_KEY, "local");
  } catch {
    /* Private mode can refuse storage. The session still stays on this device. */
  }
}

function forgetLocalMode() {
  try {
    localStorage.removeItem(LOCAL_MODE_KEY);
  } catch {
    /* Ignore. */
  }
}

function bindAdapter() {
  stopData();
  stopSync();
  stopData = () => {};
  stopSync = () => {};
  if (!adapter) return;
  const unsubscribe = adapter.subscribe((next) => {
    if (applyingLocal) return;
    state = normalize(next);
    if (ui.screen === "gate") return;
    render();
  });
  if (typeof unsubscribe === "function") stopData = unsubscribe;
  if (typeof adapter.onSync === "function") {
    const stop = adapter.onSync((status) => {
      if (status?.errorCode === "not-allowed") {
        showGate("not-allowed");
        return;
      }
      if (adapter?.kind !== "firebase") return;
      ui.sync = status?.mode || "signed-out";
      const nextAccount = status?.account || null;
      if (nextAccount?.uid !== ui.account?.uid) {
        ui.account = nextAccount;
        ui.seen = readSeen();
      } else {
        ui.account = nextAccount;
      }
      ui.syncDetail = status?.detail || null;
      paintSync();
    });
    if (typeof stop === "function") stopSync = stop;
  } else {
    ui.sync = "signed-out";
    ui.account = null;
  }
}

async function startLocal() {
  stopData();
  stopSync();
  if (cloudAdapter && typeof cloudAdapter.pause === "function") cloudAdapter.pause();
  adapter = createLocalAdapter();
  ui.sync = "signed-out";
  ui.account = null;
  ui.online = navigator.onLine;
  try {
    state = normalize(await adapter.load());
  } catch (error) {
    showFatal(error);
    return;
  }
  await backfillNorthernLights();
  bindAdapter();
  restoreSession();
  render();
}

async function enterShared() {
  let cloud;
  try {
    cloud = normalize(await adapter.load());
  } catch (error) {
    if (error?.code === "not-allowed") {
      showGate("not-allowed");
      return;
    }
    if (error?.code === "auth-required") {
      showGate("auth-required");
      return;
    }
    showFatal(error);
    return;
  }
  const upload = await localHousehold();
  if (upload) applyNorthernLightsLocations(upload.trips);
  if (!cloud.trips.length && upload) {
    state = cloud;
    ui.screen = "trips";
    ui.tripId = null;
    ui.forceTop = true;
    pendingUpload = upload;
    render();
    openUploadSheet(upload);
    return;
  }
  state = cloud;
  await backfillNorthernLights();
  restoreSession();
  render();
}

async function backfillNorthernLights() {
  if (!applyNorthernLightsLocations(state.trips) || !adapter) return;
  try {
    const saved = await adapter.save(normalize(state));
    if (saved) state = normalize(saved);
  } catch {
    /* The lines stay in memory. The next open tries the write again. */
  }
}

async function localHousehold() {
  try {
    const peeked = await createLocalAdapter().peek();
    if (!peeked) return null;
    const trips = peeked.trips.filter((trip) => !trip.sample);
    if (!trips.length) return null;
    const ids = new Set(trips.map((trip) => trip.id));
    const items = peeked.items.filter((item) => ids.has(item.tripId));
    const itemIds = new Set(items.map((item) => item.id));
    return {
      trips,
      items,
      changeLog: (peeked.changeLog || []).filter((entry) => !entry.itemId || itemIds.has(entry.itemId)),
    };
  } catch {
    return null;
  }
}

const UPDATE_CACHE = `daybook-v${APP_VERSION}`;
let updateRegistration = null;
let pendingAppUpdate = false;
let applyingAppUpdate = false;
let sawController = false;

function editingNow() {
  if (savingSheet) return true;
  return Boolean(document.querySelector(".sheet.is-editor, [data-sheet='trip'], [data-sheet='location']"));
}

function queueAppUpdate() {
  pendingAppUpdate = true;
  flushAppUpdate();
}

function flushAppUpdate() {
  if (!pendingAppUpdate || applyingAppUpdate || editingNow()) return;
  let stamped = 0;
  try {
    stamped = Number(sessionStorage.getItem("daybook-update-stamp") || 0);
    if (Date.now() - stamped < 15000) {
      pendingAppUpdate = false;
      return;
    }
    sessionStorage.setItem("daybook-update-stamp", String(Date.now()));
  } catch {
    /* Private mode can refuse. A reload is still safe. */
  }
  applyingAppUpdate = true;
  window.location.reload();
}

function askControllerCache(controller) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(""), 1200);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(String(event.data?.cache || ""));
    };
    try {
      controller.postMessage({ type: "daybook-version" }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve("");
    }
  });
}

async function checkForAppUpdate() {
  if (!("serviceWorker" in navigator)) return;
  flushAppUpdate();
  if (navigator.onLine === false) return;
  try {
    // GitHub Pages serves sw.js with max-age=600. A reload fetch refreshes
    // that HTTP cache so the browser's update check can see a new build.
    await fetch("./sw.js", { cache: "reload" });
  } catch {
    /* Offline. The installed shell still runs. */
  }
  try {
    updateRegistration = await navigator.serviceWorker.register("./sw.js");
  } catch {
    return;
  }
  try {
    await updateRegistration.update();
  } catch {
    /* The next open tries again. */
  }
  if (updateRegistration.waiting) {
    updateRegistration.waiting.postMessage({ type: "daybook-skip-waiting" });
  }
  const controller = navigator.serviceWorker.controller;
  if (!controller) return;
  const cacheName = await askControllerCache(controller);
  if (cacheName && cacheName !== UPDATE_CACHE) queueAppUpdate();
  else {
    if (cacheName === UPDATE_CACHE) {
      try {
        sessionStorage.removeItem("daybook-update-stamp");
      } catch {
        /* Ignore. */
      }
    }
    flushAppUpdate();
  }
}

function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  sawController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!sawController) {
      sawController = true;
      return;
    }
    queueAppUpdate();
  });
  navigator.serviceWorker.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.type !== "daybook-updated") return;
    if (event.ports[0]) event.ports[0].postMessage({ ack: true });
    if (data.cache && data.cache !== UPDATE_CACHE) queueAppUpdate();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void checkForAppUpdate();
  });
  window.addEventListener("pageshow", () => {
    void checkForAppUpdate();
  });
  void checkForAppUpdate();
}

function showFatal(error) {
  document.getElementById("app").innerHTML = `${headerHtml()}<main class="wrap"><p class="fatal">Daybook could not open the trips saved on this device.</p><p class="muted">${escapeHtml(error?.message || "")}</p></main>`;
}

function showGate(code) {
  ui.screen = "gate";
  const blocked = code === "not-allowed";
  const message = blocked
    ? "This Google account isn't on the Daybook household list"
    : "Sign in with Google to keep one plan for the household. Or keep a copy on this device only.";
  const primary = blocked
    ? '<button type="button" class="btn btn-block" data-action="sign-out">Sign out</button>'
    : '<button type="button" class="btn btn-primary btn-block" data-action="sign-in">Sign in with Google</button>';
  document.getElementById("app").innerHTML = `${headerHtml()}<main class="wrap gate" data-screen="gate"><h1>Shared trips</h1><p>${message}</p>${primary}<button type="button" class="btn btn-block" data-action="use-local">Use on this device only</button></main>`;
}

function itemIdFrom(el) {
  return el.dataset.itemId || el.closest("article[data-item-id]")?.dataset.itemId || "";
}

async function handleAction(action, el) {
  const trip = currentTrip();
  const itemId = itemIdFrom(el);
  switch (action) {
    case "new-trip":
      openTripForm(null);
      break;
    case "open-trip":
      openTrip(el.dataset.tripId);
      break;
    case "back":
      releaseArrange();
      ui.screen = "trips";
      ui.forceTop = true;
      ui.scrollToday = false;
      ui.openOnToday = false;
      ui.scrollDay = null;
      closeSheet();
      render();
      break;
    case "set-view": {
      const next = el.dataset.view === "board" ? "board" : "overview";
      if (ui.view === next) return;
      releaseArrange();
      ui.view = next;
      ui.openOnToday = false;
      ui.scrollToday = Boolean(trip && tripIncludesToday(trip));
      ui.forceTop = !ui.scrollToday;
      ui.scrollDay = null;
      render();
      break;
    }
    case "toggle-arrange":
      if (ui.screen !== "trip" || ui.view !== "board") return;
      if (ui.arrange) releaseArrange();
      else ui.arrange = true;
      render();
      break;
    case "toggle-day": {
      const key = el.dataset.day;
      const opening = ui.expanded !== key;
      ui.expanded = opening ? key : null;
      ui.scrollDay = { key, onlyIfAbove: !opening };
      render();
      break;
    }
    case "add-item":
      if (trip) openItemForm(trip, null, el.dataset.day === "ideas" ? null : el.dataset.day);
      break;
    case "edit-item":
      if (itemId && ui.tripId) acknowledgeItem(ui.tripId, itemId);
      openItemEditor(itemId);
      render();
      break;
    case "open-recent":
    case "more-menu":
      openMoreMenu();
      break;
    case "show-all-changes":
      document.querySelectorAll(".change-log li.is-extra").forEach((item) => {
        item.hidden = false;
      });
      el.remove();
      break;
    case "mark-seen":
      if (ui.tripId) {
        acknowledgeTrip(ui.tripId);
        render();
      }
      break;
    case "undo-change":
      await undoChange(el.dataset.changeId);
      break;
    case "edit-day-location":
      if (trip && isDate(el.dataset.day)) openLocationForm(trip, el.dataset.day);
      break;
    case "save-trip":
    case "save-item":
    case "save-location":
      await saveOpenSheet();
      break;
    case "clear-day-location":
      if (trip && isDate(el.dataset.day)) await commitDayLocation(trip, el.dataset.day, "");
      break;
    case "edit-trip":
      if (trip) openTripForm(trip);
      break;
    case "ask-delete-trip":
      if (trip) confirmDeleteTrip(trip);
      break;
    case "confirm-delete-trip":
      await deleteTrip(el.dataset.tripId);
      break;
    case "ask-delete-item":
      confirmDeleteItem(el.dataset.itemId);
      break;
    case "confirm-delete-item":
      await deleteItem(el.dataset.itemId);
      break;
    case "copy-day":
      if (trip) {
        const text = dayToText(trip, state.items, el.dataset.day === "ideas" ? null : el.dataset.day);
        closeSheet();
        await copyText(text);
      }
      break;
    case "copy-trip":
      if (trip) {
        const text = tripToText(trip, state.items);
        closeSheet();
        await copyText(text);
      }
      break;
    case "export":
      exportBackup();
      break;
    case "import":
      document.getElementById("import-file").click();
      break;
    case "confirm-import":
      await applyImport();
      break;
    case "close-sheet":
      if (document.querySelector(".sheet.is-editor")) {
        cancelItem();
        break;
      }
      pendingImport = null;
      closeSheet();
      break;
    case "cancel-item":
      cancelItem();
      break;
    case "keep-editing":
      hideDiscard();
      break;
    case "discard-item":
      itemBaseline = "";
      closeSheet();
      break;
    case "toggle-category":
      toggleHidden(".cat-menu");
      break;
    case "pick-category":
      pickCategory(el.dataset.cat);
      break;
    case "toggle-details":
      toggleHidden(".detail-menu");
      break;
    case "add-detail":
      addDetailRow(el.dataset.detail);
      break;
    case "remove-detail":
      removeDetailRow(el.dataset.detail);
      break;
    case "clear-time":
      clearTime(el.dataset.target);
      break;
    case "arrange-help":
      toggleHidden(".arrange-tip");
      break;
    case "close-tip":
      document.querySelector(".arrange-tip")?.setAttribute("hidden", "");
      break;
    case "jump-ideas":
      document.querySelector('[data-column][data-day="ideas"]')?.scrollIntoView({
        inline: "start",
        block: "nearest",
        behavior: "auto",
      });
      break;
    case "sign-in":
      await signIn();
      break;
    case "use-local":
      rememberLocalMode();
      closeSheet();
      await startLocal();
      break;
    case "choose-cloud":
      forgetLocalMode();
      if (!cloudAdapter) {
        toast("Household sync is not set up on this copy.");
        break;
      }
      stopData();
      stopSync();
      adapter = cloudAdapter;
      bindAdapter();
      if (!cloudAdapter.currentUser()) {
        showGate("auth-required");
        break;
      }
      await enterShared();
      break;
    case "confirm-upload":
      if (!pendingUpload) break;
      state = normalize({
        schemaVersion: 1,
        seeded: true,
        trips: pendingUpload.trips,
        items: pendingUpload.items,
        changeLog: pendingUpload.changeLog,
      });
      pendingUpload = null;
      if (await commit("Trips uploaded")) {
        restoreSession();
        render();
      }
      break;
    case "skip-upload":
      pendingUpload = null;
      closeSheet();
      restoreSession();
      render();
      break;
    case "sign-out":
      confirmSignOut();
      break;
    case "confirm-sign-out":
      closeSheet();
      forgetLocalMode();
      pendingUpload = null;
      if (typeof adapter.signOut === "function") await adapter.signOut();
      ui.account = null;
      ui.sync = "signed-out";
      ui.screen = "gate";
      showGate("auth-required");
      break;
    default:
      break;
  }
}

function currentTrip() {
  return state.trips.find((trip) => trip.id === ui.tripId) || null;
}

function openTrip(id) {
  const trip = state.trips.find((entry) => entry.id === id);
  if (!trip) return;
  const onToday = tripIncludesToday(trip);
  ui.screen = "trip";
  ui.tripId = id;
  ui.view = "overview";
  ui.arrange = false;
  ui.expanded = onToday ? todayISO() : null;
  ui.openOnToday = onToday;
  ui.scrollToday = false;
  ui.forceTop = !onToday;
  ui.scrollDay = null;
  closeSheet();
  render();
}

function setOnlineState() {
  ui.online = navigator.onLine;
  paintSync();
}

function syncLabel(mode) {
  if (mode === "offline") return "Offline - changes will sync";
  if (mode === "syncing") return "Syncing...";
  if (mode === "synced") return "Synced";
  return "Signed out";
}

function syncOnlineFlag() {
  if (ui.sync === "offline") return "0";
  if (ui.sync === "signed-out") return ui.online ? "1" : "0";
  return "1";
}

function paintSync() {
  const el = document.querySelector("[data-net]");
  if (el) {
    el.dataset.online = syncOnlineFlag();
    el.dataset.sync = ui.sync;
    const label = el.querySelector(".net-label");
    if (label) label.textContent = syncLabel(ui.sync);
  }
  const detail = document.querySelector("[data-sync-detail]");
  if (detail) detail.innerHTML = syncDetailHtml(false);
}

function render() {
  const y = window.scrollY;
  const board = document.querySelector("[data-board-scroll]");
  const boardLeft = board ? board.scrollLeft : 0;
  document.getElementById("app").innerHTML = view();
  saveSession();
  if (ui.openOnToday) {
    ui.openOnToday = false;
    ui.scrollToday = false;
    ui.forceTop = false;
    scrollBelowHeader(document.querySelector('section.day[data-today="1"]'));
  } else if (ui.scrollToday) {
    ui.scrollToday = false;
    ui.forceTop = false;
    document.querySelector('[data-today="1"]')?.scrollIntoView({
      block: "center",
      inline: "center",
      behavior: "auto",
    });
  } else if (ui.forceTop) {
    ui.forceTop = false;
    window.scrollTo(0, 0);
  } else if (ui.scrollDay) {
    const req = ui.scrollDay;
    ui.scrollDay = null;
    if (req.onlyIfAbove) window.scrollTo(0, y);
    const section = Array.from(document.querySelectorAll("section.day")).find((node) => node.dataset.day === req.key);
    const topBar = document.querySelector(".top");
    const offset = (topBar ? topBar.getBoundingClientRect().height : 0) + 8;
    if (section) {
      const rect = section.getBoundingClientRect();
      if (!req.onlyIfAbove || rect.top < offset) {
        const targetY = Math.max(0, Math.round(rect.top + window.scrollY - offset));
        document.documentElement.style.overflowAnchor = "none";
        window.scrollTo(0, targetY);
        requestAnimationFrame(() => {
          document.documentElement.style.overflowAnchor = "";
        });
      }
    } else {
      window.scrollTo(0, y);
    }
  } else {
    window.scrollTo(0, y);
    const nextBoard = document.querySelector("[data-board-scroll]");
    if (nextBoard) nextBoard.scrollLeft = boardLeft;
  }
  measureHeader();
  updateStuckHead();
}

function scrollBelowHeader(section) {
  if (!section) return;
  const topBar = document.querySelector(".top");
  const offset = (topBar ? topBar.getBoundingClientRect().height : 0) + 8;
  const rect = section.getBoundingClientRect();
  const targetY = Math.max(0, Math.round(rect.top + window.scrollY - offset));
  document.documentElement.style.overflowAnchor = "none";
  window.scrollTo(0, targetY);
  requestAnimationFrame(() => {
    document.documentElement.style.overflowAnchor = "";
  });
}

function measureHeader() {
  const top = document.querySelector("header.top");
  if (!top) return;
  document.documentElement.style.setProperty("--app-header-h", `${Math.ceil(top.getBoundingClientRect().height)}px`);
}

function updateStuckHead() {
  const headerH = document.querySelector("header.top")?.getBoundingClientRect().height || 0;
  document.querySelectorAll(".day.is-expanded .day-head-row").forEach((row) => {
    row.classList.toggle("is-stuck", row.getBoundingClientRect().top <= headerH + 1);
  });
}

function view() {
  if (ui.screen === "trip" && currentTrip()) return `${headerHtml(true)}${tripHtml(currentTrip())}`;
  return `${headerHtml(false)}${tripsHtml()}`;
}

function headerHtml(inTrip) {
  const back = inTrip
    ? '<button type="button" class="back-btn" data-action="back">Trips</button>'
    : '<span class="back-spacer"></span>';
  const moreDot = inTrip && unseenCount(ui.tripId) ? '<span class="unseen-dot" aria-hidden="true"></span>' : "";
  const more = inTrip
    ? `<button type="button" class="text-btn more-btn" data-action="more-menu">More${moreDot}</button>`
    : '<span class="back-spacer"></span>';
  return `<header class="top"><div class="wrap top-inner">${back}<div class="brand"><span class="logo" aria-hidden="true"></span><span class="brand-name">Daybook</span><span class="version">v${APP_VERSION}</span></div>${more}</div><p class="sync-status" data-net data-online="${syncOnlineFlag()}" data-sync="${escapeHtml(ui.sync)}"><span class="dot" aria-hidden="true"></span><span class="net-label">${escapeHtml(syncLabel(ui.sync))}</span></p></header>`;
}

function tripsHtml() {
  const trips = sortedTrips(state.trips);
  const cards = trips.length
    ? trips.map(tripCard).join("")
    : '<p class="empty">No trips yet. Add one when you are ready.</p>';
  const syncButton = cloudAdapter && adapter?.kind !== "firebase"
    ? '<button type="button" class="btn btn-block" data-action="choose-cloud">Sign in to sync</button>'
    : "";
  const signedIn = ui.account
    ? `<p class="signed-in-as">Signed in as ${escapeHtml(ui.account.name || ui.account.email)}</p><button type="button" class="btn btn-block" data-action="sign-out">Sign out</button>${syncDetailsBlock()}`
    : "";
  return `<main class="wrap" data-screen="trips"><p class="eyebrow">Household trips</p><h1>Trips</h1><p class="lede">${escapeHtml(HOUSEHOLD.join(", "))}</p><button type="button" class="btn btn-primary btn-block" data-action="new-trip">New trip</button><div class="trip-list">${cards}</div><div class="backup-row"><button type="button" class="btn" data-action="export">Export backup</button><button type="button" class="btn" data-action="import">Import backup</button></div>${syncButton}${signedIn}</main>`;
}

function tripCard(trip) {
  const count = state.items.filter((item) => item.tripId === trip.id).length;
  const days = inclusiveDays(trip.startDate, trip.endDate);
  const badge = trip.sample ? '<span class="badge">Example</span>' : "";
  const updates = unseenCount(trip.id);
  const updateBadge = updates ? `<span class="unseen-count">${updates}</span>` : "";
  return `<button type="button" class="trip-card" data-action="open-trip" data-trip-id="${escapeHtml(trip.id)}"><span class="trip-card-top"><span class="trip-card-name">${escapeHtml(trip.name)}</span>${updateBadge}${badge}</span><span class="trip-card-dates">${escapeHtml(formatRange(trip.startDate, trip.endDate))}</span><span class="trip-card-meta">${days} ${days === 1 ? "day" : "days"} · ${count} ${count === 1 ? "item" : "items"}</span></button>`;
}

function tripHtml(trip) {
  const tooLong = inclusiveDays(trip.startDate, trip.endDate) > MAX_RENDER_DAYS;
  const banner = trip.sample
    ? '<p class="sample-banner">Example data. You can delete this trip.</p>'
    : "";
  const switcher = `<div class="segmented" role="tablist" aria-label="Trip view"><button type="button" role="tab" aria-selected="${ui.view === "overview"}" data-action="set-view" data-view="overview">Overview</button><button type="button" role="tab" aria-selected="${ui.view === "board"}" data-action="set-view" data-view="board">Board</button></div>`;
  const itemCount = state.items.filter((item) => item.tripId === trip.id).length;
  const tip = itemCount
    ? ""
    : `<p class="trip-tip">Add activities with + on each day. Tap a day's location line to set where you are. Use Board &gt; Arrange to reorder.</p>`;
  const head = `<div class="wrap trip-head"><h1 class="trip-title">${escapeHtml(trip.name)}</h1>${tip}<p class="trip-dates">${escapeHtml(formatRange(trip.startDate, trip.endDate))}</p>${banner}${switcher}</div>`;
  if (tooLong) {
    return `<main data-screen="trip" data-view="${ui.view}" data-trip-id="${escapeHtml(trip.id)}">${head}<p class="wrap empty">This trip is longer than ${MAX_RENDER_DAYS} days, so the days are not drawn. Shorten it from More.</p></main>`;
  }
  const body = ui.view === "board" ? boardHtml(trip) : `<div class="wrap overview">${overviewHtml(trip)}</div>`;
  return `<main data-screen="trip" data-view="${ui.view}" data-trip-id="${escapeHtml(trip.id)}">${head}${body}</main>`;
}

function overviewHtml(trip) {
  const today = todayISO();
  const days = eachDay(trip.startDate, trip.endDate).map((day) => daySection(trip, day, day === today));
  days.push(daySection(trip, null, false));
  return days.join("");
}

function daySection(trip, day, isToday) {
  const key = day || "ideas";
  const expanded = ui.expanded === key;
  const items = itemsOnDay(trip, state.items, day);
  const label = day ? formatDayHeading(day) : "Ideas";
  const meta = day ? `Day ${dayNumber(trip.startDate, day)}` : "Parking lot";
  const todayPill = isToday ? '<span class="today-pill">Today</span>' : "";
  const location = day ? String(trip.dayLocations?.[day] || "").trim() : "";
  const locationLine = !expanded && location ? `<span class="day-location">${escapeHtml(location)}</span>` : "";
  const openLocation = expanded && day
    ? `<button type="button" class="overview-loc${location ? "" : " is-empty"}" data-action="edit-day-location" data-day="${key}">${escapeHtml(location || "Add location")}</button>`
    : "";
  const summaries = items.length
    ? items.map((item) => summaryLine(trip, item)).join("")
    : `<span class="summary-empty">${day ? "Nothing planned · tap + to add" : "Nothing parked · tap + to add"}</span>`;
  const details = expanded ? detailBlock(trip, day, items) : `<button type="button" class="summaries" data-action="toggle-day" data-day="${key}">${summaries}</button>`;
  return `<section class="day${isToday ? " is-today" : ""}${expanded ? " is-expanded" : ""}${day ? "" : " is-ideas"}" data-day="${key}" data-today="${isToday ? "1" : "0"}" data-expanded="${expanded ? "1" : "0"}"><div class="day-head-row"><button type="button" class="day-toggle" data-action="toggle-day" data-day="${key}" aria-expanded="${expanded}"><span class="day-label-row"><span class="day-label">${escapeHtml(label)}</span><span class="day-num">${escapeHtml(meta)}</span>${todayPill}<span class="chevron">${ICONS.chevron}</span></span>${locationLine}</button><button type="button" class="add-btn" data-action="add-item" data-day="${key}" aria-label="Add item on ${escapeHtml(label)}">+</button>${openLocation}</div>${details}</section>`;
}

function summaryLine(trip, item) {
  const time = formatTimeSpan(item);
  const clock = `<span class="summary-time">${escapeHtml(time)}</span>`;
  return `<span class="summary-line">${clock}<span class="summary-title">${escapeHtml(item.title)}</span></span>`;
}

function detailBlock(trip, day, items) {
  const key = day || "ideas";
  const rows = items.length
    ? items.map(detailCard).join("")
    : `<p class="empty-inline">${day ? "Nothing planned · tap + to add" : "Nothing parked · tap + to add"}</p>`;
  const editLocation = day
    ? `<button type="button" class="text-btn" data-action="edit-day-location" data-day="${key}">Edit location</button>`
    : "";
  return `<div class="day-body"><div class="day-tools">${editLocation}<button type="button" class="icon-btn" data-action="copy-day" data-day="${key}" aria-label="Copy day as text">${ICONS.share}</button></div>${rows}</div>`;
}

function detailCard(item) {
  const category = categoryById(item.category);
  const time = formatTimeSpan(item);
  const bits = [];
  if (item.place) bits.push(`<p class="detail-place">${escapeHtml(item.place)}</p>`);
  if (item.address) bits.push(`<p class="detail-address">${escapeHtml(item.address)}</p>`);
  if (item.bookingRef) bits.push(`<p class="ref">${escapeHtml(item.bookingRef)}</p>`);
  if (item.notes) bits.push(`<p class="notes">${escapeHtml(item.notes).replace(/\n/g, "<br>")}</p>`);
  const links = mapLinks(item).map((link) => `<a class="btn" href="${escapeHtml(link.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)}</a>`).join("");
  return `<article class="detail" data-item-id="${escapeHtml(item.id)}" data-cat="${category.id}"><div class="detail-top"><span class="cat-tile" data-cat="${category.id}">${ICONS[category.id]}</span><span class="detail-kicker">${time ? `${escapeHtml(time)} · ` : ""}${escapeHtml(category.label)}</span><button type="button" class="text-btn" data-action="edit-item" data-item-id="${escapeHtml(item.id)}">Edit</button></div><h3>${escapeHtml(item.title)}</h3>${bits.join("")}${links ? `<div class="map-row">${links}</div>` : ""}</article>`;
}

function boardHtml(trip) {
  const today = todayISO();
  const columns = eachDay(trip.startDate, trip.endDate).map((day) => columnHtml(trip, day, day === today));
  columns.push(columnHtml(trip, null, false));
  const arranging = ui.arrange;
  const hint = arranging ? `<p class="arrange-hint">Hold a card to drag</p>` : "";
  const tip = `<div class="arrange-tip" hidden><p>Tap Arrange, then hold and drag a card to move it. Tap Done when finished. Undo is on the message right after a move, and the latest move can also be undone from More.</p><button type="button" data-action="close-tip">OK</button></div>`;
  return `<div class="board-wrap"><div class="board-bar wrap"><button type="button" class="arrange-pill" data-action="toggle-arrange" aria-pressed="${arranging ? "true" : "false"}">${arranging ? "✓ Done" : `${ICONS.reorder} Arrange`}</button><button type="button" class="info-btn" data-action="arrange-help" aria-label="How to arrange">${ICONS.info}</button>${hint}${tip}</div><div class="board-scroll${arranging ? " is-arranging" : ""}" data-board-scroll data-board data-arrange="${arranging ? "1" : "0"}">${columns.join("")}</div></div>`;
}

function columnHtml(trip, day, isToday) {
  const key = day || "ideas";
  const items = itemsOnDay(trip, state.items, day);
  const title = day ? formatDayHeading(day) : "Ideas";
  const meta = day ? `Day ${dayNumber(trip.startDate, day)}` : "Parking lot";
  const location = day ? String(trip.dayLocations?.[day] || "").trim() : "";
  const cards = items.length
    ? items.map(cardHtml).join("")
    : `<p class="column-empty">${day ? "Nothing planned · tap + to add" : "Nothing parked · tap + to add"}</p>`;
  const todayBit = isToday ? " · Today" : "";
  const titleBtn = day
    ? `<button type="button" class="col-title-btn" data-action="edit-day-location" data-day="${key}"><span class="col-date">${escapeHtml(title)}</span><span class="col-num">${escapeHtml(meta)}${todayBit}</span></button>`
    : `<div class="col-title-btn"><h2 class="col-date">${escapeHtml(title)}</h2><p class="col-num">${escapeHtml(meta)}</p></div>`;
  const locBtn = day
    ? `<button type="button" class="col-loc${location ? "" : " is-empty"}" data-action="edit-day-location" data-day="${key}" aria-label="Edit location for ${escapeHtml(title)}">${escapeHtml(location || "Add location")}</button>`
    : "";
  const copyBtn = `<button type="button" class="icon-btn" data-action="copy-day" data-day="${key}" aria-label="Copy day as text">${ICONS.share}</button>`;
  return `<section class="column${isToday ? " is-today" : ""}${day ? "" : " is-ideas"}" data-column data-day="${key}" data-today="${isToday ? "1" : "0"}"><header class="col-head">${titleBtn}<div class="col-actions">${copyBtn}<button type="button" class="add-btn" data-action="add-item" data-day="${key}" aria-label="Add item on ${escapeHtml(title)}">+</button></div>${locBtn}</header><div class="column-body" data-column-body>${cards}</div></section>`;
}

function cardHtml(item) {
  const category = categoryById(item.category);
  const time = formatTimeSpan(item);
  const place = item.place ? `<span class="card-place">${escapeHtml(item.place)}</span>` : "";
  return `<article class="card" data-item-id="${escapeHtml(item.id)}" data-cat="${category.id}" draggable="false"><button type="button" class="drag-handle" data-drag-handle aria-label="Drag ${escapeHtml(item.title)}">${ICONS.grip}</button><button type="button" class="card-main" data-action="edit-item"><span class="card-kicker"><span class="cat-tile" data-cat="${category.id}">${ICONS[category.id]}</span>${time ? `<span class="card-time">${escapeHtml(time)}</span>` : ""}<span class="card-cat">${escapeHtml(category.label)}</span></span><span class="card-title">${escapeHtml(item.title)}</span>${place}</button></article>`;
}

const CONTACT_WORDS = new Set([
  "name", "names", "address", "addresses", "location", "locations", "place", "places",
  "city", "phone", "email", "contact", "contacts", "title", "street", "country", "postal", "zip",
]);

function shieldText(text) {
  return String(text).split(/(\s+)/).map((part) => {
    if (/^\s+$/.test(part)) return `<span class="field-space">${escapeHtml(part)}</span>`;
    if (!CONTACT_WORDS.has(part.toLowerCase())) return escapeHtml(part);
    return part.split("").map((ch) => `<span>${escapeHtml(ch)}</span>`).join("\u200d");
  }).join("");
}

let editableKind = "";

function plainEditableKind() {
  if (!editableKind) {
    const probe = document.createElement("div");
    probe.contentEditable = "plaintext-only";
    editableKind = probe.contentEditable === "plaintext-only" ? "plaintext-only" : "true";
  }
  return editableKind;
}

function textField(token, value, max, options = {}) {
  const note = Boolean(options.note);
  const cap = options.cap || "sentences";
  const spell = options.spell !== false;
  const hint = options.hint ? ` data-hint="${escapeHtml(options.hint)}"` : "";
  return `<div id="${token}" class="${note ? "text-note" : "text-line"}" contenteditable="${plainEditableKind()}" data-field="${token}" data-max="${max}" enterkeyhint="${note ? "enter" : "done"}" autocapitalize="${cap}" autocorrect="on" spellcheck="${spell ? "true" : "false"}" autocomplete="off"${hint}>${escapeHtml(value || "")}</div>`;
}

function labeled(label, control) {
  return `<div class="field"><div class="field-label">${shieldText(label)}</div>${control}</div>`;
}

function nativeField(token, label, type, value, extra = "") {
  return labeled(label, `<input id="${token}" data-field="${token}" type="${type}" autocomplete="off"${extra ? ` ${extra}` : ""} value="${escapeHtml(value || "")}">`);
}

function readControl(el) {
  if (!el) return "";
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return el.value;
  let text = el.innerText || "";
  text = text.replace(/\u00a0/g, " ");
  if (el.classList.contains("text-line")) text = text.replace(/[\r\n]+/g, " ");
  return text;
}

function controlValue(token) {
  return readControl(document.querySelector(`#sheet-root [data-field="${token}"]`));
}

function sheetRecord() {
  return document.querySelector("#sheet-root .sheet-form")?.dataset.record || "";
}

let savingSheet = false;

function setSaveButtonsDisabled(disabled) {
  document.querySelectorAll('[data-action="save-item"], [data-action="save-trip"], [data-action="save-location"]').forEach((button) => {
    button.disabled = disabled;
  });
}

async function saveOpenSheet() {
  if (savingSheet) return;
  const kind = document.querySelector("#sheet-root .sheet-form")?.dataset.sheet;
  if (!kind) return;
  savingSheet = true;
  setSaveButtonsDisabled(true);
  try {
    if (kind === "trip") await saveTrip();
    else if (kind === "item") await saveItem();
    else if (kind === "location") await saveDayLocation();
  } finally {
    savingSheet = false;
    if (document.querySelector("#sheet-root .sheet-form")) setSaveButtonsDisabled(false);
  }
}

function onSheetBeforeInput(event) {
  const el = event.target?.closest?.("[contenteditable]");
  if (!el || !el.closest("#sheet-root")) return;
  if (el.classList.contains("text-line") && (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak")) {
    event.preventDefault();
    if (!el.closest("[data-sheet='item']")) saveOpenSheet();
    return;
  }
  if (event.inputType === "insertFromPaste" || !event.inputType?.startsWith("insert")) return;
  const max = Number(el.dataset.max) || 0;
  const extra = event.data ? event.data.length : 0;
  if (max && extra && readControl(el).length + extra > max) event.preventDefault();
}

function onSheetPaste(event) {
  const el = event.target?.closest?.("[contenteditable]");
  if (!el || !el.closest("#sheet-root")) return;
  event.preventDefault();
  let text = event.clipboardData?.getData("text/plain") ?? "";
  if (el.classList.contains("text-line")) text = text.replace(/[\r\n]+/g, " ");
  const max = Number(el.dataset.max) || 0;
  if (max) {
    const room = max - readControl(el).length;
    if (room <= 0) return;
    text = text.slice(0, room);
  }
  if (!text) return;
  if (!document.execCommand("insertText", false, text)) {
    el.textContent = `${readControl(el)}${text}`;
  }
}

function openSheet(html, focusSelector, options = {}) {
  const editor = Boolean(options.editor);
  const more = Boolean(options.more);
  document.body.classList.add("sheet-open");
  const root = document.getElementById("sheet-root");
  const handle = editor || more ? "" : `<div class="sheet-handle" aria-hidden="true"></div>`;
  const klass = editor ? "sheet is-editor" : more ? "sheet is-more" : "sheet";
  root.innerHTML = `<div class="backdrop" data-action="close-sheet"></div><div class="${klass}" role="dialog" aria-modal="true" aria-labelledby="sheet-title">${handle}${html}</div>`;
  if (editor) pinEditorSheet();
  else if (!more && focusSelector !== false) {
    const focus = root.querySelector(focusSelector || "[contenteditable], input, select, button");
    focus?.focus();
  }
}

function pinEditorSheet() {
  const sheet = document.querySelector(".sheet.is-editor");
  if (!sheet || !window.visualViewport) return;
  const view = window.visualViewport;
  sheet.style.top = `${view.offsetTop + 64}px`;
  sheet.style.bottom = `${Math.max(0, window.innerHeight - view.offsetTop - view.height)}px`;
}

function closeSheet() {
  pendingImport = null;
  itemBaseline = "";
  document.body.classList.remove("sheet-open");
  const root = document.getElementById("sheet-root");
  if (root) root.innerHTML = "";
  setTimeout(flushAppUpdate, 0);
}

function confirmSignOut() {
  openSheet(`<h2 id="sheet-title">Sign out?</h2><p>Cancel and you stay signed in.</p><button type="button" class="btn btn-danger btn-block" data-action="confirm-sign-out">Sign out</button><button type="button" class="btn btn-primary btn-block" data-action="close-sheet">Cancel</button>`, "[data-action='close-sheet']");
}

function openTripForm(trip) {
  const start = trip?.startDate || todayISO();
  const end = trip?.endDate || start;
  const record = trip ? escapeHtml(trip.id) : "";
  openSheet(`<h2 id="sheet-title">${trip ? "Edit trip" : "New trip"}</h2><div class="sheet-form" data-sheet="trip" data-record="${record}">${labeled("Name", textField("q7n", trip?.name || "", 140))}<div class="time-row">${nativeField("q7s", "Starts", "date", start)}${nativeField("q7e", "Ends", "date", end)}</div><button type="button" class="btn btn-primary btn-block" data-action="save-trip">Save trip</button></div><button type="button" class="btn btn-block" data-action="close-sheet">Close</button>`, "#q7n");
}

let itemBaseline = "";

function stackRow(label, control) {
  return `<div class="ios-row ios-stack"><div class="field-label">${shieldText(label)}</div>${control}</div>`;
}

function timeRow(label, token, value) {
  return `<div class="ios-row"><div class="field-label">${shieldText(label)}</div><div class="time-slot${value ? "" : " is-empty"}" data-time-slot="${token}"><input id="${token}" data-field="${token}" class="time-native" type="time" step="60" autocomplete="off" value="${escapeHtml(value)}"><button type="button" class="time-clear" data-action="clear-time" data-target="${token}" aria-label="Clear time">×</button></div></div>`;
}

function categoryMenu(selected) {
  return CATEGORIES.map((entry) => {
    const current = entry.id === selected ? ` aria-current="true"` : "";
    return `<button type="button" data-action="pick-category" data-cat="${entry.id}"${current}><span class="cat-tile" data-cat="${entry.id}">${ICONS[entry.id]}</span><span>${entry.label}</span></button>`;
  }).join("");
}

function detailRow(key, label, control, shown) {
  return `<div class="ios-row ios-stack" data-detail-row="${key}"${shown ? "" : " hidden"}><div class="detail-row-top"><div class="field-label">${shieldText(label)}</div><button type="button" class="detail-remove" data-action="remove-detail" data-detail="${key}" aria-label="Remove this row">×</button></div>${control}</div>`;
}

function openItemForm(trip, item, presetDay) {
  const selected = item ? (bucketDay(trip, item.day) || "") : (presetDay || "");
  const cat = item?.category || "activity";
  const category = categoryById(cat);
  const options = [`<option value=""${selected ? "" : " selected"}>Ideas</option>`]
    .concat(eachDay(trip.startDate, trip.endDate).map((day) => {
      const picked = day === selected ? " selected" : "";
      return `<option value="${day}"${picked}>${escapeHtml(formatDayHeading(day))} · Day ${dayNumber(trip.startDate, day)}</option>`;
    }))
    .join("");
  const record = item ? escapeHtml(item.id) : "";
  const showAddress = Boolean(String(item?.address || "").trim());
  const showMap = Boolean(String(item?.mapLink || "").trim());
  const showRef = Boolean(String(item?.bookingRef || "").trim());
  const remove = item
    ? `<button type="button" class="delete-link" data-action="ask-delete-item" data-item-id="${escapeHtml(item.id)}">Delete item</button>`
    : "";
  const choices = [
    ["address", "Address"],
    ["map", "Map link"],
    ["ref", "Booking ref"],
  ].map(([key, label]) => `<button type="button" data-action="add-detail" data-detail="${key}">${label}</button>`).join("");
  const html = `<div class="editor-bar"><button type="button" class="editor-cancel" data-action="cancel-item">Cancel</button><h2 id="sheet-title" class="editor-title">${item ? "Edit item" : "New item"}</h2><button type="button" class="editor-save" data-action="save-item">Save</button></div><div class="editor-body"><div class="sheet-form" data-sheet="item" data-record="${record}" data-cat="${escapeHtml(cat)}"><div class="ios-group">${stackRow("Title", textField("q4t", item?.title || "", 140))}${stackRow("Place", textField("q4p", item?.place || "", 200, { cap: "off", spell: false }))}<div class="ios-row"><div class="field-label">${shieldText("Day")}</div><div class="ios-value"><select id="q4d" data-field="q4d" class="ios-select" autocomplete="off">${options}</select><span class="ios-chevron" aria-hidden="true">${ICONS.updown}</span></div></div>${timeRow("Start", "q4a", item?.time || "")}${timeRow("End", "q4b", item?.endTime || "")}<div class="ios-row"><div class="field-label">${shieldText("Category")}</div><button type="button" class="ios-value" data-action="toggle-category"><span class="cat-tile" data-cat="${category.id}" data-cat-tile>${ICONS[category.id]}</span><span data-cat-name>${escapeHtml(category.label)}</span><span class="ios-chevron" aria-hidden="true">${ICONS.chevron}</span></button><div class="cat-menu" hidden>${categoryMenu(cat)}</div></div>${stackRow("Notes", textField("q4o", item?.notes || "", 2000, { note: true }))}</div><button type="button" class="add-detail" data-action="toggle-details">+ Add detail</button><p class="detail-hint">Address, map link, booking ref</p><div class="detail-menu" hidden>${choices}</div><div class="ios-group" data-extra-group${showAddress || showMap || showRef ? "" : " hidden"}>${detailRow("address", "Address", textField("q4r", item?.address || "", 300, { cap: "off", spell: false }), showAddress)}${detailRow("map", "Map link", textField("q4m", item?.mapLink || "", 2000, { cap: "off", spell: false, hint: "https://" }), showMap)}${detailRow("ref", "Booking ref", textField("q4k", item?.bookingRef || "", 80, { cap: "characters", spell: false }), showRef)}</div>${remove}<div class="discard-ask" hidden><p>Discard changes?</p><button type="button" class="btn btn-danger btn-block" data-action="discard-item">Discard</button><button type="button" class="btn btn-primary btn-block" data-action="keep-editing">Keep editing</button></div></div></div>`;
  openSheet(html, false, { editor: true });
  refreshAddDetail();
  itemBaseline = snapshotItem();
}

function snapshotItem() {
  const sheet = document.querySelector("[data-sheet='item']");
  if (!sheet) return "";
  return JSON.stringify({
    title: controlValue("q4t"),
    place: controlValue("q4p"),
    day: controlValue("q4d"),
    start: controlValue("q4a"),
    end: controlValue("q4b"),
    cat: sheet.dataset.cat || "",
    notes: controlValue("q4o"),
    address: controlValue("q4r"),
    map: controlValue("q4m"),
    ref: controlValue("q4k"),
  });
}

function itemDirty() {
  return Boolean(itemBaseline) && snapshotItem() !== itemBaseline;
}

function hideDiscard() {
  const ask = document.querySelector(".discard-ask");
  if (ask) ask.hidden = true;
}

function cancelItem() {
  if (!document.querySelector(".sheet.is-editor")) {
    closeSheet();
    return;
  }
  if (!itemDirty()) {
    itemBaseline = "";
    closeSheet();
    return;
  }
  const ask = document.querySelector(".discard-ask");
  if (ask) ask.hidden = false;
}

function toggleHidden(selector) {
  const el = document.querySelector(selector);
  if (el) el.hidden = !el.hidden;
}

function pickCategory(id) {
  const sheet = document.querySelector("[data-sheet='item']");
  if (!sheet || !CATEGORIES.some((entry) => entry.id === id)) return;
  sheet.dataset.cat = id;
  const category = categoryById(id);
  const tile = sheet.querySelector("[data-cat-tile]");
  const name = sheet.querySelector("[data-cat-name]");
  if (tile) {
    tile.dataset.cat = category.id;
    tile.innerHTML = ICONS[category.id];
  }
  if (name) name.textContent = category.label;
  const menu = sheet.querySelector(".cat-menu");
  if (menu) menu.hidden = true;
}

function refreshTimeSlot(token) {
  const slot = document.querySelector(`[data-time-slot="${token}"]`);
  const input = document.getElementById(token);
  if (!slot || !(input instanceof HTMLInputElement)) return;
  slot.classList.toggle("is-empty", !input.value);
}

function refreshAddDetail() {
  const sheet = document.querySelector("[data-sheet='item']");
  if (!sheet) return;
  let shown = 0;
  let hidden = 0;
  sheet.querySelectorAll("[data-detail-row]").forEach((row) => {
    const key = row.dataset.detailRow;
    const choice = sheet.querySelector(`[data-action="add-detail"][data-detail="${key}"]`);
    if (choice) choice.hidden = !row.hidden;
    if (row.hidden) hidden += 1;
    else shown += 1;
  });
  const group = sheet.querySelector("[data-extra-group]");
  if (group) group.hidden = shown === 0;
  const add = sheet.querySelector("[data-action='toggle-details']");
  const hint = sheet.querySelector(".detail-hint");
  if (add) add.hidden = hidden === 0;
  if (hint) hint.hidden = hidden === 0;
  if (hidden === 0) {
    const menu = sheet.querySelector(".detail-menu");
    if (menu) menu.hidden = true;
  }
}

function addDetailRow(key) {
  const sheet = document.querySelector("[data-sheet='item']");
  const row = sheet?.querySelector(`[data-detail-row="${key}"]`);
  if (!row) return;
  row.hidden = false;
  const menu = sheet.querySelector(".detail-menu");
  if (menu) menu.hidden = true;
  refreshAddDetail();
  row.querySelector("[contenteditable]")?.focus();
}

function removeDetailRow(key) {
  const row = document.querySelector(`[data-detail-row="${key}"]`);
  if (!row) return;
  const field = row.querySelector("[contenteditable]");
  if (field) field.textContent = "";
  row.hidden = true;
  refreshAddDetail();
}

function clearTime(token) {
  const input = document.getElementById(token);
  if (!(input instanceof HTMLInputElement)) return;
  input.value = "";
  refreshTimeSlot(token);
}

function onItemFieldChange(event) {
  const target = event.target;
  if (!(target instanceof HTMLElement) || !target.closest("[data-sheet='item']")) return;
  if (target.id === "q4a" || target.id === "q4b") refreshTimeSlot(target.id);
}

function openLocationForm(trip, day) {
  const current = String(trip.dayLocations?.[day] || "");
  const label = `${formatDayHeading(day)} · Day ${dayNumber(trip.startDate, day)}`;
  const clear = current
    ? `<button type="button" class="btn btn-block" data-action="clear-day-location" data-day="${escapeHtml(day)}">Clear location</button>`
    : "";
  openSheet(`<h2 id="sheet-title">Day location</h2><p>${escapeHtml(label)}</p><div class="sheet-form" data-sheet="location" data-record="${escapeHtml(day)}">${labeled("Location", textField("q8w", current, 80, { hint: "Hotel, neighbourhood, or area" }))}<button type="button" class="btn btn-primary btn-block" data-action="save-location">Save location</button></div>${clear}<button type="button" class="btn btn-block" data-action="close-sheet">Close</button>`, "#q8w");
}

async function saveDayLocation() {
  const trip = currentTrip();
  if (!trip) return;
  const day = sheetRecord();
  if (!isDate(day)) return;
  await commitDayLocation(trip, day, controlValue("q8w"));
}

async function commitDayLocation(trip, day, text) {
  const before = String(trip.dayLocations?.[day] || "");
  setDayLocation(trip, day, text);
  const after = String(trip.dayLocations?.[day] || "");
  if (before === after) return;
  recordChange({
    action: "edited",
    title: `Location: ${formatDayHeading(day)}`,
    itemId: "",
    tripId: trip.id,
    fromDay: day,
    toDay: day,
  });
  await commit("Saved");
}

function setDayLocation(trip, day, text) {
  const clean = String(text || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!trip.dayLocations || typeof trip.dayLocations !== "object" || Array.isArray(trip.dayLocations)) {
    trip.dayLocations = {};
  }
  if (!clean) delete trip.dayLocations[day];
  else trip.dayLocations[day] = clean;
  trip.updatedAt = Date.now();
}

function openItemEditor(id) {
  const item = state.items.find((entry) => entry.id === id);
  const trip = item && state.trips.find((entry) => entry.id === item.tripId);
  if (!item || !trip) return;
  openItemForm(trip, item);
}

function openMoreMenu() {
  const trip = currentTrip();
  if (!trip) return;
  const unseenIds = new Set(unseenForTrip(trip.id).map((entry) => entry.id));
  acknowledgeTrip(trip.id);
  const who = ui.account
    ? `<p class="signed-in-as">Signed in as ${escapeHtml(ui.account.name || ui.account.email)}</p><button type="button" class="btn btn-block menu-btn" data-action="sign-out">Sign out</button>`
    : "";
  openSheet(`<div class="more-bar"><h2 id="sheet-title">${escapeHtml(trip.name)}</h2><button type="button" class="more-done" data-action="close-sheet">Done</button></div><div class="more-body">${who}<button type="button" class="btn btn-block menu-btn" data-action="edit-trip">Edit trip</button><button type="button" class="btn btn-block menu-btn" data-action="copy-trip">Copy trip as text</button><button type="button" class="btn btn-block menu-btn" data-action="export">Export backup</button><button type="button" class="btn btn-block menu-btn" data-action="import">Import backup</button><button type="button" class="btn btn-danger btn-block" data-action="ask-delete-trip">Delete trip</button>${changesHtml(unseenIds)}${syncDetailsBlock()}</div>`, false, { more: true });
  render();
}

function syncDetailsBlock() {
  if (adapter?.kind !== "firebase") return "";
  return `<h3 class="change-heading">Sync details</h3><p class="sync-detail" data-sync-detail>${syncDetailHtml(false)}</p>`;
}

function syncDetailHtml() {
  const detail = ui.syncDetail || {};
  const lines = ["trips", "items", "changes"].map((name) => {
    const entry = detail[name];
    if (!entry?.seen) return `${name}: fromCache — · pending —`;
    return `${name}: fromCache ${entry.fromCache ? "true" : "false"} · pending ${entry.pending ? "true" : "false"}`;
  });
  lines.push(`last error: ${escapeHtml(detail.lastError || "none")}`);
  return lines.join("<br>");
}

function changesHtml(unseenIds = new Set()) {
  const preview = 15;
  const entries = [...(state.changeLog || [])].reverse();
  const undoable = latestUndoableChange(state.changeLog, state.items);
  const rows = entries.map((entry, index) => {
    const unseen = unseenIds.has(entry.id);
    const undo = undoable && undoable.id === entry.id
      ? `<button type="button" class="text-btn" data-action="undo-change" data-change-id="${escapeHtml(entry.id)}">Undo</button>`
      : "";
    const mark = unseen ? '<span class="unseen-dot" aria-hidden="true"></span>' : "";
    const extra = index >= preview;
    return `<li class="${unseen ? "is-unseen" : ""}${extra ? " is-extra" : ""}"${extra ? " hidden" : ""}>${mark}<span class="change-text">${escapeHtml(formatChange(entry))}</span>${undo}</li>`;
  }).join("");
  const body = rows
    ? `<ul class="change-log">${rows}</ul>`
    : `<p class="muted">No changes yet.</p>`;
  const showAll = entries.length > preview
    ? `<button type="button" class="text-btn show-all-changes" data-action="show-all-changes">Show all (${entries.length})</button>`
    : "";
  return `<div class="change-head"><h3 class="change-heading">Recent changes</h3><button type="button" class="text-btn" data-action="mark-seen">Mark all seen</button></div>${body}${showAll}`;
}

function formatChange(entry) {
  return formatChangeLine(entry);
}

function dayLabel(day) {
  return day ? formatDayHeading(day) : "Ideas";
}

function confirmDeleteTrip(trip) {
  const shared = adapter?.kind === "firebase";
  const detail = shared
    ? `${escapeHtml(trip.name)} and every item on it will be removed for everyone in the household.`
    : `${escapeHtml(trip.name)} and every item on it will be removed from this device.`;
  openSheet(`<h2 id="sheet-title">Delete this trip?</h2><p>${detail}</p><button type="button" class="btn btn-danger btn-block" data-action="confirm-delete-trip" data-trip-id="${escapeHtml(trip.id)}">Delete trip</button><button type="button" class="btn btn-primary btn-block" data-action="close-sheet">Keep trip</button>`, "[data-action='close-sheet']");
}

function confirmDeleteItem(id) {
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;
  openSheet(`<h2 id="sheet-title">Delete this item?</h2><p>${escapeHtml(item.title)}</p><button type="button" class="btn btn-danger btn-block" data-action="confirm-delete-item" data-item-id="${escapeHtml(id)}">Delete item</button><button type="button" class="btn btn-primary btn-block" data-action="close-sheet">Keep item</button>`, "[data-action='close-sheet']");
}

async function saveTrip() {
  const name = controlValue("q7n").trim();
  const startDate = controlValue("q7s");
  const endDate = controlValue("q7e");
  if (!name) {
    toast("Add a trip name.");
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    toast("Add a start and end date.");
    return;
  }
  if (endDate < startDate) {
    toast("The end date is before the start date.");
    return;
  }
  const span = inclusiveDays(startDate, endDate);
  if (!span) {
    toast("Those dates are not valid.");
    return;
  }
  if (span > MAX_TRIP_DAYS) {
    toast(`Trips can be up to ${MAX_TRIP_DAYS} days. Split a longer journey.`);
    return;
  }
  const id = sheetRecord();
  const creating = !id;
  let trip = state.trips.find((entry) => entry.id === id);
  if (!trip) {
    trip = {
      id: uid(),
      name,
      startDate,
      endDate,
      sample: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.trips.push(trip);
  } else {
    trip.name = name;
    trip.startDate = startDate;
    trip.endDate = endDate;
    trip.updatedAt = Date.now();
  }
  const moved = parkItemsOutsideTrip(trip);
  const saved = await commit(
    moved ? `${moved} ${moved === 1 ? "item" : "items"} moved to Ideas` : "Trip saved",
  );
  if (saved && creating) openTrip(trip.id);
}

function parkItemsOutsideTrip(trip) {
  let moved = 0;
  for (const item of state.items) {
    if (item.tripId !== trip.id || !item.day) continue;
    if (item.day < trip.startDate || item.day > trip.endDate) {
      item.day = null;
      item.updatedAt = Date.now();
      moved += 1;
    }
  }
  if (moved) {
    itemsOnDay(trip, state.items, null).forEach((item, index) => {
      item.sortIndex = index;
    });
  }
  return moved;
}

async function saveItem() {
  const trip = currentTrip();
  if (!trip) return;
  const title = controlValue("q4t").trim();
  if (!title) {
    toast("Add a title.");
    return;
  }
  const mapRaw = controlValue("q4m").trim();
  const mapLink = sanitizeUrl(mapRaw);
  if (mapRaw && !mapLink) {
    toast("Map link needs to be a web address.");
    return;
  }
  const picked = document.querySelector("[data-sheet='item']")?.dataset.cat;
  const fields = {
    title,
    time: normalizeTime(controlValue("q4a")),
    endTime: normalizeTime(controlValue("q4b")),
    category: CATEGORIES.some((category) => category.id === picked) ? String(picked) : "note",
    place: controlValue("q4p").trim(),
    address: controlValue("q4r").trim(),
    mapLink,
    bookingRef: controlValue("q4k").trim(),
    notes: controlValue("q4o").trim(),
    day: controlValue("q4d") || null,
  };
  const id = sheetRecord();
  if (!id) {
    const item = {
      id: uid(),
      tripId: trip.id,
      ...fields,
      day: bucketDay(trip, fields.day),
      sortIndex: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.items.push(item);
    placeByTime(trip, item);
    ui.expanded = item.day || "ideas";
    recordChange({
      action: "added",
      title: item.title,
      itemId: item.id,
      tripId: trip.id,
      fromDay: null,
      toDay: item.day,
    });
    await commit("Item added");
    return;
  }
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;
  const previous = bucketDay(trip, item.day);
  const previousTime = item.time;
  Object.assign(item, fields, { updatedAt: Date.now() });
  item.day = bucketDay(trip, fields.day);
  if (previous !== item.day || previousTime !== item.time) {
    if (previous !== item.day) {
      itemsOnDay(trip, state.items, previous)
        .filter((entry) => entry.id !== item.id)
        .forEach((entry, index) => {
          entry.sortIndex = index;
        });
    }
    placeByTime(trip, item);
  }
  ui.expanded = item.day || "ideas";
  recordChange({
    action: "edited",
    title: item.title,
    itemId: item.id,
    tripId: trip.id,
    fromDay: previous,
    toDay: item.day,
  });
  await commit("Item saved");
}

function placeByTime(trip, item) {
  const list = itemsOnDay(trip, state.items, item.day).filter((entry) => entry.id !== item.id);
  let index = list.length;
  if (item.time) {
    const at = list.findIndex((other) => !other.time || other.time > item.time);
    if (at !== -1) index = at;
  }
  list.splice(index, 0, item);
  list.forEach((entry, position) => {
    entry.sortIndex = position;
  });
}

function applyDrop({ itemId, day, index }) {
  const item = state.items.find((entry) => entry.id === itemId);
  const trip = item && state.trips.find((entry) => entry.id === item.tripId);
  if (!item || !trip) return false;
  const from = bucketDay(trip, item.day);
  const to = bucketDay(trip, day);
  const source = itemsOnDay(trip, state.items, from).filter((entry) => entry.id !== item.id);
  const dest = from === to ? source : itemsOnDay(trip, state.items, to).filter((entry) => entry.id !== item.id);
  const at = Math.max(0, Math.min(Number(index) || 0, dest.length));
  const currentIndex = itemsOnDay(trip, state.items, from).findIndex((entry) => entry.id === item.id);
  if (from === to && currentIndex === at) return false;
  item.day = to;
  item.updatedAt = Date.now();
  dest.splice(at, 0, item);
  source.forEach((entry, position) => {
    entry.sortIndex = position;
  });
  if (dest !== source) {
    dest.forEach((entry, position) => {
      entry.sortIndex = position;
    });
  }
  return true;
}

async function commitMove(item, trip, fromDay, positionsBefore) {
  const toDay = bucketDay(trip, item.day);
  recordChange({
    action: "moved",
    title: item.title,
    itemId: item.id,
    tripId: trip.id,
    fromDay,
    toDay,
    positionsBefore,
    positionsAfter: itemPositions(state.items, trip.id),
  });
  const saved = await commit();
  if (saved) showMoveToast(item.title, toDay);
  return saved;
}

async function deleteItem(id) {
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;
  const trip = state.trips.find((entry) => entry.id === item.tripId);
  const key = trip ? bucketDay(trip, item.day) : null;
  const snapshot = JSON.parse(JSON.stringify(item));
  const positionsBefore = trip ? itemPositions(state.items, trip.id) : [];
  state.items = state.items.filter((entry) => entry.id !== id);
  if (trip) {
    itemsOnDay(trip, state.items, key).forEach((entry, index) => {
      entry.sortIndex = index;
    });
  }
  const change = recordChange({
    action: "deleted",
    title: snapshot.title,
    itemId: id,
    tripId: trip?.id || "",
    fromDay: key,
    toDay: null,
  });
  if (change) recentDeletes.set(change.id, { item: snapshot, positionsBefore });
  const saved = await commit();
  if (saved && change) showDeleteToast(snapshot.title, change.id);
  else if (change) recentDeletes.delete(change.id);
}

async function deleteTrip(id) {
  state.trips = state.trips.filter((trip) => trip.id !== id);
  state.items = state.items.filter((item) => item.tripId !== id);
  releaseArrange();
  ui.screen = "trips";
  ui.tripId = null;
  ui.forceTop = true;
  await commit("Trip deleted");
}

function exportBackup() {
  const payload = buildBackup(state);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `daybook-backup-${todayISO()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast("Backup downloaded");
}

async function onImportFile(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  let text = "";
  try {
    text = await file.text();
  } catch {
    toast("Could not read that file.");
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    toast("That file is not valid JSON.");
    return;
  }
  if (!parsed || !Array.isArray(parsed.trips) || !Array.isArray(parsed.items)) {
    toast("That file is not a Daybook backup.");
    return;
  }
  pendingImport = parsed;
  const count = parsed.trips.length;
  const shared = adapter?.kind === "firebase";
  const title = shared ? "Replace household trips for everyone?" : "Replace trips on this device?";
  const detail = shared
    ? `This backup has ${count} ${count === 1 ? "trip" : "trips"}. Importing replaces the shared trips for the whole household.`
    : `This backup has ${count} ${count === 1 ? "trip" : "trips"}. Importing replaces everything currently saved on this device.`;
  openSheet(`<h2 id="sheet-title">${title}</h2><p>${detail}</p><button type="button" class="btn btn-primary btn-block" data-action="confirm-import">Import backup</button><button type="button" class="btn btn-block" data-action="close-sheet">Cancel</button>`, "[data-action='confirm-import']");
}

async function applyImport() {
  if (!pendingImport) return;
  const next = normalize({ ...pendingImport, schemaVersion: 1, seeded: true });
  if (!next.trips.length && pendingImport.trips.length) {
    toast("Nothing in that backup could be read.");
    return;
  }
  state = next;
  pendingImport = null;
  ui.screen = "trips";
  ui.tripId = null;
  ui.forceTop = true;
  await commit("Backup imported");
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast("Copied");
      return;
    }
  } catch {
    /* Some browsers reject clipboard without a fallback. */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  toast(ok ? "Copied" : "Could not copy");
}

async function commit(message) {
  applyingLocal = true;
  try {
    state = normalize(state);
    const saved = await adapter.save(state);
    if (saved) state = normalize(saved);
  } catch (error) {
    if (error?.code === "not-allowed") {
      showGate("not-allowed");
      return false;
    }
    toast(error?.code === "auth-required" ? "Sign in to save to the household." : "Could not save on this device.");
    return false;
  } finally {
    applyingLocal = false;
  }
  closeSheet();
  render();
  if (message) toast(savePhrase(), { force: true });
  return true;
}

async function signIn() {
  if (!cloudAdapter || typeof cloudAdapter.signIn !== "function") {
    toast("Sign-in is not set up on this copy.");
    return;
  }
  adapter = cloudAdapter;
  try {
    await adapter.signIn();
    forgetLocalMode();
    bindAdapter();
    await enterShared();
  } catch (error) {
    if (error?.code === "not-allowed") {
      showGate("not-allowed");
      return;
    }
    toast(error?.message || "Could not sign in.");
  }
}

function openUploadSheet(upload) {
  const count = upload.trips.length;
  openSheet(`<h2 id="sheet-title">Upload this phone's trips to the household?</h2><p>This phone has ${count} ${count === 1 ? "trip" : "trips"} that are not on the shared plan yet. Uploading adds them for everyone. The copy on this phone stays either way.</p><button type="button" class="btn btn-primary btn-block" data-action="confirm-upload">Upload trips</button><button type="button" class="btn btn-block" data-action="skip-upload">Not now</button>`, "[data-action='skip-upload']");
}

function toast(message, options = {}) {
  const sheet = document.querySelector(".sheet");
  if (sheet && document.body.classList.contains("sheet-open") && !options.force) {
    const host = sheet.querySelector(".editor-body") || sheet;
    let note = host.querySelector(".form-error");
    if (!note) {
      note = document.createElement("p");
      note.className = "form-error";
      if (host.classList.contains("editor-body")) host.prepend(note);
      else sheet.querySelector("h2")?.insertAdjacentElement("afterend", note);
    }
    note.textContent = message;
    return;
  }
  const el = document.getElementById("toast");
  el.replaceChildren();
  const text = document.createElement("span");
  text.className = "toast-text";
  text.textContent = message;
  el.appendChild(text);
  el.classList.toggle("has-undo", Boolean(options.undoId));
  if (options.undoId) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toast-undo";
    button.dataset.action = "undo-change";
    button.dataset.changeId = options.undoId;
    button.textContent = "Undo";
    el.appendChild(button);
  }
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("show", "has-undo");
    el.replaceChildren();
  }, options.duration || 2600);
}

function showMoveToast(title, day) {
  const entry = latestUndoableChange(state.changeLog, state.items);
  const phrase = adapter?.kind === "firebase" ? ` · ${savePhrase()}` : "";
  toast(`Moved ${title} to ${dayLabel(day)}${phrase} · `, {
    duration: 6000,
    undoId: entry?.id || "",
    force: true,
  });
}

function showDeleteToast(title, changeId) {
  const phrase = adapter?.kind === "firebase" ? ` · ${savePhrase()}` : "";
  toast(`Deleted ${title}${phrase} · `, {
    duration: 6000,
    undoId: changeId,
    force: true,
  });
}

function seenStorageKey() {
  return `daybook-seen:${ui.account?.uid || "local"}`;
}

function readSeen() {
  try {
    const raw = JSON.parse(localStorage.getItem(seenStorageKey()) || "{}");
    return {
      trips: raw?.trips && typeof raw.trips === "object" ? raw.trips : {},
      items: raw?.items && typeof raw.items === "object" ? raw.items : {},
    };
  } catch {
    return { trips: {}, items: {} };
  }
}

function writeSeen(seen) {
  ui.seen = seen;
  try {
    localStorage.setItem(seenStorageKey(), JSON.stringify(seen));
  } catch {
    /* Private mode can refuse storage. Indicators still work until reload. */
  }
}

function viewer() {
  return { uid: ui.account?.uid || "", firstName: ui.account?.firstName || "" };
}

function unseenForTrip(tripId) {
  const trip = state.trips.find((entry) => entry.id === tripId);
  if (!trip) return [];
  return unseenChangesForTrip(state.changeLog, trip, state.items, ui.seen, viewer());
}

function unseenCount(tripId) {
  return unseenForTrip(tripId).length;
}

function acknowledgeTrip(tripId) {
  writeSeen(markTripSeenState(ui.seen, tripId, Date.now()));
}

function acknowledgeItem(tripId, itemId) {
  writeSeen(markItemSeenState(ui.seen, tripId, itemId));
}

function savePhrase() {
  if (adapter?.kind !== "firebase") return "Saved";
  if (navigator.onLine === false || adapter.saveSynced === false) return "Saved · will sync when online";
  return "Saved · synced to family";
}

function recordChange(entry) {
  if (!Array.isArray(state.changeLog)) state.changeLog = [];
  const change = {
    id: uid(),
    at: Date.now(),
    title: entry.title,
    fromDay: entry.fromDay ?? null,
    toDay: entry.toDay ?? null,
    action: entry.action,
    itemId: entry.itemId || "",
    tripId: entry.tripId || currentTrip()?.id || "",
    byName: entry.byName ?? (ui.account?.firstName || ""),
    byUid: entry.byUid ?? (ui.account?.uid || ""),
    positionsBefore: entry.positionsBefore || [],
    positionsAfter: entry.positionsAfter || [],
  };
  state.changeLog.push(change);
  if (state.changeLog.length > 50) state.changeLog = state.changeLog.slice(-50);
  return state.changeLog.includes(change) ? change : null;
}

async function undoDelete(id) {
  const pending = recentDeletes.get(id);
  if (!pending || state.items.some((item) => item.id === pending.item.id)) {
    recentDeletes.delete(id);
    toast("That delete can't be undone.", { force: true });
    return;
  }
  const restored = JSON.parse(JSON.stringify(pending.item));
  restored.updatedAt = Date.now();
  state.items.push(restored);
  for (const pos of pending.positionsBefore) {
    const item = state.items.find((candidate) => candidate.id === pos.id);
    if (!item) continue;
    item.day = pos.day ?? null;
    item.sortIndex = Number(pos.sortIndex);
  }
  recentDeletes.delete(id);
  const trip = state.trips.find((candidate) => candidate.id === restored.tripId);
  recordChange({
    action: "added",
    title: restored.title,
    itemId: restored.id,
    tripId: restored.tripId,
    fromDay: null,
    toDay: trip ? bucketDay(trip, restored.day) : restored.day,
  });
  const saved = await commit();
  if (saved) toast(`Restored ${restored.title}`, { force: true });
}

async function undoChange(id) {
  if (recentDeletes.has(id)) {
    await undoDelete(id);
    return;
  }
  const entry = (state.changeLog || []).find((change) => change.id === id);
  const latest = latestUndoableChange(state.changeLog, state.items);
  const item = entry && state.items.find((candidate) => candidate.id === entry.itemId);
  const trip = item && state.trips.find((candidate) => candidate.id === item.tripId);
  if (!entry || !latest || latest.id !== entry.id || !item || !trip || !undoMove(state.items, entry)) {
    toast("That move can't be undone.", { force: true });
    return;
  }
  const toDay = bucketDay(trip, item.day);
  item.updatedAt = Date.now();
  recordChange({
    action: "moved",
    title: item.title,
    itemId: item.id,
    tripId: trip.id,
    fromDay: entry.toDay ?? null,
    toDay: entry.fromDay ?? null,
    positionsBefore: entry.positionsAfter,
    positionsAfter: itemPositions(state.items, trip.id),
  });
  const saved = await commit();
  if (saved) showMoveToast(item.title, toDay);
}

function releaseArrange() {
  if (document.body.dataset.dragging === "1") {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  }
  ui.arrange = false;
}

function saveSession() {
  try {
    sessionStorage.setItem("daybook-ui", JSON.stringify({
      screen: ui.screen,
      tripId: ui.tripId,
      view: ui.view,
    }));
  } catch {
    /* Ignore private-mode storage failures. */
  }
}

function restoreSession() {
  try {
    const raw = sessionStorage.getItem("daybook-ui");
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.screen !== "trip") return;
    const trip = state.trips.find((entry) => entry.id === saved.tripId);
    if (!trip) return;
    ui.screen = "trip";
    ui.tripId = trip.id;
    ui.view = saved.view === "board" ? "board" : "overview";
    const onToday = tripIncludesToday(trip);
    if (ui.view === "overview" && onToday) {
      ui.expanded = todayISO();
      ui.openOnToday = true;
      ui.scrollToday = false;
      ui.forceTop = false;
    } else {
      ui.expanded = null;
      ui.openOnToday = false;
      ui.scrollToday = onToday;
      ui.forceTop = !onToday;
    }
  } catch {
    /* Ignore a broken session value. */
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
