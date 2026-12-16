/**
 * Headless checks for Daybook. The site itself has no build step.
 * Run: NODE_PATH=<dir containing playwright> node tests/verify.mjs
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { normalize as normalizeState } from "../js/storage.js";
import {
  applyNorthernLightsLocations,
  diffById,
  fillMissingDayLocations,
  firstNameFromAccount,
  householdPaths,
  isUnseenChange,
  itemUpdateLabel,
  markItemSeenState,
  markTripSeenState,
  itemWriteWins,
  keptNewerEditTrace,
  mergeById,
  NORTHERN_LIGHTS_2026_LOCATIONS,
  overlayOfflineItems,
  resolveItemWrites,
  syncMode,
  unseenChangesForTrip,
} from "../js/sync.js";
import {
  buildBackup,
  eachDay,
  formatChangeLine,
  formatClock,
  formatDayHeading,
  inclusiveDays,
  itemPositions,
  latestUndoableChange,
  moveIsUndoable,
  sanitizeUrl,
  tripToText,
  undoMove,
} from "../js/util.js";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
let publishedBuild = "";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

function assertUnit(condition, message) {
  if (!condition) throw new Error(message);
}

function checkDates() {
  assertUnit(formatDayHeading("2026-12-06") === "Sun 6 Dec", "6 Dec 2026 is a Sunday");
  assertUnit(formatDayHeading("2026-12-05") === "Sat 5 Dec", "5 Dec 2026 is a Saturday");
  assertUnit(formatDayHeading("2027-01-14") === "Thu 14 Jan", "14 Jan 2027 is a Thursday");
  assertUnit(inclusiveDays("2026-12-05", "2026-12-07") === 3, "sample span is 3 days");
  assertUnit(eachDay("2027-01-14", "2027-01-16").length === 3, "three generated days");
  assertUnit(sanitizeUrl("javascript:alert(1)") === "", "script URLs are dropped");
  assertUnit(sanitizeUrl("https://maps.apple.com/?q=Sample") .startsWith("https://"), "https links stay");
  const text = tripToText(
    { id: "t", name: "Sample trip (example data)", startDate: "2026-12-05", endDate: "2026-12-05" },
    [{
      id: "a",
      tripId: "t",
      day: "2026-12-05",
      time: "09:30",
      endTime: "",
      title: "Example flight to Sample City",
      category: "flight",
      place: "Sample Airport",
      address: "",
      bookingRef: "DEMO-1001",
      notes: "Window seat",
      sortIndex: 0,
      createdAt: 1,
    }],
  );
  assertUnit(text.includes("Sample trip (example data)"), "trip text has the name");
  assertUnit(text.includes("Sat 5 Dec · Day 1"), "trip text has the day heading");
  assertUnit(text.includes("09:30  Example flight to Sample City  [Flight]  DEMO-1001"), "trip text has the item");
  assertUnit(text.includes("Ideas"), "trip text has the parking lot");
  assertUnit(!text.includes("<"), "trip text is plain");
}

function checkModel() {
  const long = "x".repeat(120);
  const trips = [{
    id: "t",
    name: "Normandy",
    startDate: "2026-12-19",
    endDate: "2026-12-23",
    dayLocations: {
      "2026-12-19": "  Rouen  ",
      "2026-12-20": long,
      nope: "drop me",
      "2026-02-31": "bad date",
      "2026-12-21": "   ",
    },
  }];
  const changes = [];
  for (let i = 0; i < 60; i += 1) {
    changes.push({
      id: `c${i}`,
      at: i + 1,
      title: `Item ${i}`,
      fromDay: "2026-12-19",
      toDay: "2026-12-20",
      action: "moved",
      itemId: "a",
      positionsBefore: [{ id: "a", day: "2026-12-19", sortIndex: i }],
      positionsAfter: [{ id: "a", day: "2026-12-20", sortIndex: 0 }],
    });
  }
  changes.push({ action: "nope", title: "no" });
  const state = normalizeState({ schemaVersion: 1, trips, items: [], changeLog: changes });
  assertUnit(state.trips[0].dayLocations["2026-12-19"] === "Rouen", "location trimmed");
  assertUnit(state.trips[0].dayLocations["2026-12-20"].length === 80, "location capped at 80");
  assertUnit(
    Object.keys(state.trips[0].dayLocations).join() === "2026-12-19,2026-12-20",
    "invalid day locations dropped",
  );
  assertUnit(state.changeLog.length === 50, "change log keeps the last 50");
  assertUnit(state.changeLog[0].id === "c10", "oldest changes dropped");
  assertUnit(state.changeLog.at(-1).action === "moved", "move action kept");
  const bare = normalizeState({ schemaVersion: 1, trips: state.trips, items: [] });
  assertUnit(Array.isArray(bare.changeLog) && bare.changeLog.length === 0, "missing change log becomes []");
  assertUnit(bare.trips[0].dayLocations["2026-12-19"] === "Rouen", "day locations survive normalize");
  const roundTrip = normalizeState({
    schemaVersion: 1,
    trips,
    items: [],
    changeLog: [{
      id: "m1",
      at: 10,
      title: "Reine",
      fromDay: "2026-12-19",
      toDay: null,
      action: "moved",
      itemId: "a",
      positionsBefore: [{ id: "a", day: "2026-12-19", sortIndex: 3 }],
      positionsAfter: [{ id: "a", day: null, sortIndex: 1 }, { id: "", sortIndex: 0 }],
    }],
  });
  assertUnit(roundTrip.changeLog[0].toDay === null, "ideas day stays null");
  assertUnit(roundTrip.changeLog[0].positionsBefore[0].sortIndex === 3, "undo snapshot kept");
  assertUnit(roundTrip.changeLog[0].positionsAfter.length === 1, "blank position dropped");
  assertUnit(roundTrip.changeLog[0].positionsAfter[0].day === null, "null day kept on snapshot");
  const backup = buildBackup(state);
  assertUnit(Array.isArray(backup.changeLog) && backup.changeLog.length === 50, "backup includes the change log");
  assertUnit(backup.trips[0].dayLocations["2026-12-19"] === "Rouen", "backup includes day locations");

  const items = [
    { id: "a", tripId: "t", day: "2026-12-22", sortIndex: 2, title: "Reine" },
    { id: "b", tripId: "t", day: "2026-12-22", sortIndex: 5, title: "Other" },
  ];
  const before = itemPositions(items, "t");
  items[0].day = "2026-12-23";
  items[0].sortIndex = 0;
  items[1].sortIndex = 0;
  const after = itemPositions(items, "t");
  const entry = {
    id: "move-1",
    action: "moved",
    itemId: "a",
    title: "Reine",
    fromDay: "2026-12-22",
    toDay: "2026-12-23",
    positionsBefore: before,
    positionsAfter: after,
  };
  assertUnit(moveIsUndoable(items, entry), "fresh move can be undone");
  assertUnit(latestUndoableChange([entry], items)?.id === "move-1", "latest undoable move");
  assertUnit(undoMove(items, entry), "undo applies");
  assertUnit(items[0].day === "2026-12-22" && items[0].sortIndex === 2, "undo restores day and sortIndex");
  assertUnit(items[1].day === "2026-12-22" && items[1].sortIndex === 5, "undo restores the other card exactly");
  assertUnit(!moveIsUndoable(items, entry), "spent move is not undoable");
  assertUnit(formatClock(new Date(2026, 11, 22, 13, 22).getTime()) === "1:22 PM", "afternoon clock");
  assertUnit(formatClock(new Date(2026, 11, 22, 0, 5).getTime()) === "12:05 AM", "midnight clock");
  const named = normalizeState({
    schemaVersion: 1,
    trips: [{ id: "t", name: "Normandy", startDate: "2026-12-22", endDate: "2026-12-23" }],
    items: [],
    changeLog: [{
      id: "named",
      at: new Date(2026, 11, 22, 15, 40).getTime(),
      title: "Reine",
      fromDay: "2026-12-22",
      toDay: "2026-12-23",
      action: "moved",
      itemId: "a",
      byName: "  Mitch  ",
    }],
  });
  assertUnit(named.changeLog[0].byName === "Mitch", "byName is trimmed");
  const fiveMin = named.changeLog[0].at + 5 * 60000;
  assertUnit(
    formatChangeLine(named.changeLog[0], fiveMin) === "Mitch moved Reine from Tue 22 to Wed 23 · 5 min ago",
    `named change line was ${formatChangeLine(named.changeLog[0], fiveMin)}`,
  );
  const edited = {
    ...named.changeLog[0],
    action: "edited",
    title: "King Crab Safari",
    byName: "Mitch",
  };
  assertUnit(
    formatChangeLine(edited, fiveMin) === "Mitch edited King Crab Safari · 5 min ago",
    `edited line was ${formatChangeLine(edited, fiveMin)}`,
  );
  const unnamed = { ...named.changeLog[0], byName: "" };
  assertUnit(formatChangeLine(unnamed, unnamed.at).startsWith("Moved Reine from Tue 22 to Wed 23"), "local change line has no name");
  const denn = { uid: "denn", firstName: "Denn" };
  const mitchEdit = { id: "c1", at: 200, action: "edited", title: "King Crab Safari", itemId: "crab", tripId: "t", byName: "Mitch", byUid: "mitch" };
  const dennEdit = { id: "c2", at: 300, action: "edited", title: "Mine", itemId: "mine", tripId: "t", byName: "Denn", byUid: "denn" };
  const oldMitch = { ...mitchEdit, id: "c0", at: 50, itemId: "old" };
  assertUnit(!isUnseenChange(dennEdit, { lastSeenAt: 0, viewer: denn }), "own change is not unseen");
  assertUnit(isUnseenChange(mitchEdit, { lastSeenAt: 100, viewer: denn }), "other change after lastSeenAt is unseen");
  assertUnit(!isUnseenChange(oldMitch, { lastSeenAt: 100, viewer: denn }), "other change before lastSeenAt is seen");
  assertUnit(!isUnseenChange(mitchEdit, { lastSeenAt: 100, seenItemIds: ["crab"], viewer: denn }), "dismissing one item clears only that item");
  const trip = { id: "t" };
  const tripItems = [{ id: "crab", tripId: "t" }, { id: "mine", tripId: "t" }, { id: "old", tripId: "t" }];
  let seen = { trips: { t: 100 }, items: {} };
  let unseen = unseenChangesForTrip([oldMitch, mitchEdit, dennEdit], trip, tripItems, seen, denn);
  assertUnit(unseen.map((entry) => entry.id).join() === "c1", `unseen set was ${unseen.map((entry) => entry.id).join()}`);
  assertUnit(itemUpdateLabel(unseen) === "Updated by Mitch", "item tag uses the latest other edit");
  seen = markItemSeenState(seen, "t", "crab");
  unseen = unseenChangesForTrip([oldMitch, mitchEdit, dennEdit], trip, tripItems, seen, denn);
  assertUnit(unseen.length === 0, "item seen set clears that tag");
  seen = markTripSeenState({ trips: {}, items: { t: { crab: true } } }, "t", 1000);
  assertUnit(seen.trips.t === 1000 && Object.keys(seen.items.t).length === 0, "mark all seen resets the trip");
  assertUnit(unseenChangesForTrip([mitchEdit], trip, tripItems, seen, denn).length === 0, "lastSeenAt hides older updates");
  const paths = householdPaths("reyes");
  assertUnit(paths.trips === "households/reyes/trips", "trip path");
  assertUnit(paths.items === "households/reyes/items", "item path");
  assertUnit(paths.changes === "households/reyes/changes", "change path");
  assertUnit(firstNameFromAccount({ displayName: "Mitch Reyes" }) === "Mitch", "display name");
  assertUnit(firstNameFromAccount({ email: "mitch@example.com" }) === "mitch", "email local-part");
  const diff = diffById(
    [{ id: "a", title: "Old" }, { id: "b", title: "Stay" }],
    [{ id: "a", title: "New" }, { id: "c", title: "Add" }],
  );
  assertUnit(diff.deletes.join() === "b", "diff deletes the missing doc");
  assertUnit(diff.upserts.map((entry) => entry.id).join() === "a,c", "diff writes changed docs");
  const merged = mergeById(
    [{ id: "a", title: "Remote" }, { id: "b", title: "Stay" }, { id: "d", title: "Other" }],
    [{ id: "a", title: "Old" }, { id: "b", title: "Stay" }],
    [{ id: "a", title: "New" }, { id: "c", title: "Add" }],
  );
  const mergedIds = merged.map((entry) => `${entry.id}:${entry.title}`).sort().join();
  assertUnit(mergedIds === "a:New,c:Add,d:Other", `merge kept the other edit: ${mergedIds}`);
  const heard = (fromCache, pending) => ({ seen: true, fromCache, pending });
  const listeners = {
    trips: heard(false, false),
    items: heard(false, false),
    changes: heard(false, false),
  };
  assertUnit(syncMode({ online: true, listeners }) === "synced", "empty server snapshots count as synced");
  assertUnit(syncMode({ online: true, listeners: { ...listeners, changes: heard(true, false) } }) === "syncing", "cache-only listener stays syncing");
  assertUnit(syncMode({ online: true, listeners: { ...listeners, items: heard(false, true) } }) === "syncing", "pending write stays syncing");
  assertUnit(syncMode({ online: false, listeners }) === "offline", "offline wins");
  assertUnit(syncMode({ online: true, listeners: { trips: { seen: false, fromCache: true, pending: false } } }) === "syncing", "unseen listener stays syncing");
  const freshLights = [{
    id: "northern-lights-2026",
    name: "Northern Lights 2026",
    startDate: "2026-12-19",
    endDate: "2026-12-31",
    dayLocations: {},
  }];
  assertUnit(applyNorthernLightsLocations(freshLights), "fills a copy that has no places yet");
  assertUnit(freshLights[0].dayLocations["2026-12-26"] === "Lapland (glass cabin)", "26 Dec agreed place");
  assertUnit(freshLights[0].dayLocations["2026-12-27"] === "Ranua → Kuusamo", "27 Dec agreed place");
  assertUnit(freshLights[0].dayLocations["2026-12-19"] === "Singapore → Helsinki (overnight flight)", "missing place is filled");
  const retired = Object.values(NORTHERN_LIGHTS_2026_LOCATIONS).filter((text) => (
    text === "Lapland, Rovaniemi area" || text === "Ranua (glass igloo)"
  ));
  assertUnit(retired.length === 0, "old built-in places are gone");
  assertUnit(!applyNorthernLightsLocations(freshLights), "second fill is a no-op");
  const kept = normalizeState({ schemaVersion: 1, trips: freshLights, items: [] });
  assertUnit(kept.trips[0].dayLocations["2026-12-19"] === "Singapore → Helsinki (overnight flight)", "filled places survive normalize");
  delete kept.trips[0].dayLocations["2026-12-26"];
  delete kept.trips[0].dayLocations["2026-12-27"];
  const cleared = normalizeState({ schemaVersion: 1, trips: JSON.parse(JSON.stringify(kept.trips)), items: [] });
  assertUnit(!applyNorthernLightsLocations(cleared.trips), "a cleared place is not filled again");
  assertUnit(!cleared.trips[0].dayLocations["2026-12-26"] && !cleared.trips[0].dayLocations["2026-12-27"], "cleared days stay empty");
  const partial = [{
    id: "northern-lights-2026",
    dayLocations: { "2026-12-29": "Custom Helsinki" },
  }];
  assertUnit(!applyNorthernLightsLocations(partial), "a stored place means the one-time fill already happened");
  assertUnit(partial[0].dayLocations["2026-12-29"] === "Custom Helsinki" && !partial[0].dayLocations["2026-12-19"], "custom place stays and blanks stay blank");
  const baseItems = [
    { id: "a", title: "Old", updatedAt: 100, tripId: "t" },
    { id: "b", title: "Stay", updatedAt: 100, tripId: "t" },
  ];
  const conflicted = resolveItemWrites(
    baseItems,
    [
      { id: "a", title: "Remote newer", updatedAt: 300, tripId: "t" },
      { id: "b", title: "Stay", updatedAt: 100, tripId: "t" },
    ],
    [
      { id: "a", title: "Local older", updatedAt: 200, tripId: "t" },
      { id: "b", title: "Local other", updatedAt: 250, tripId: "t" },
    ],
  );
  assertUnit(conflicted.lost.map((entry) => entry.id).join() === "a", "same-item older edit loses");
  assertUnit(conflicted.items.find((item) => item.id === "a").title === "Remote newer", "newer remote item is kept");
  assertUnit(conflicted.items.find((item) => item.id === "b").title === "Local other", "a different item still applies");
  const mergedConflict = mergeById(
    [
      { id: "a", title: "Remote newer", updatedAt: 300, tripId: "t" },
      { id: "b", title: "Stay", updatedAt: 100, tripId: "t" },
    ],
    baseItems,
    conflicted.items,
  );
  const mergedTitles = mergedConflict.map((item) => `${item.id}:${item.title}`).sort().join();
  assertUnit(mergedTitles === "a:Remote newer,b:Local other", `same-item merge was ${mergedTitles}`);
  const split = resolveItemWrites(
    baseItems,
    [
      { id: "a", title: "Remote newer", updatedAt: 300, tripId: "t" },
      { id: "b", title: "Stay", updatedAt: 100, tripId: "t" },
    ],
    [
      { id: "a", title: "Old", updatedAt: 100, tripId: "t" },
      { id: "b", title: "Local other", updatedAt: 250, tripId: "t" },
    ],
  );
  assertUnit(split.lost.length === 0, "editing a different item is not a loss");
  const splitMerged = mergeById(
    [
      { id: "a", title: "Remote newer", updatedAt: 300, tripId: "t" },
      { id: "b", title: "Stay", updatedAt: 100, tripId: "t" },
    ],
    baseItems,
    split.items,
  );
  const splitTitles = splitMerged.map((item) => `${item.id}:${item.title}`).sort().join();
  assertUnit(splitTitles === "a:Remote newer,b:Local other", `different items merged ${splitTitles}`);
  const localNewer = resolveItemWrites(
    [{ id: "a", title: "Old", updatedAt: 100, tripId: "t" }],
    [{ id: "a", title: "Remote older", updatedAt: 150, tripId: "t" }],
    [{ id: "a", title: "Local newer", updatedAt: 400, tripId: "t" }],
  );
  assertUnit(localNewer.lost.length === 0 && localNewer.items[0].title === "Local newer", "newer local edit wins");
  assertUnit(itemWriteWins(
    { id: "a", title: "Old", updatedAt: 100 },
    { id: "a", title: "Remote", updatedAt: 500 },
    { id: "a", title: "Local", updatedAt: 200 },
  ) === "remote", "newer remote wins the write");
  const trace = keptNewerEditTrace(conflicted.lost[0], 1000, 1);
  const traceLine = formatChangeLine(trace, 1000);
  assertUnit(traceLine === "Edited Local older (newer edit kept) · just now", `trace was ${traceLine}`);
  const overlaid = overlayOfflineItems(
    { items: [{ id: "a", title: "Remote newer", updatedAt: 300 }], changeLog: [] },
    {
      items: { a: { id: "a", title: "Offline", updatedAt: 200 } },
      changes: [{ id: "c-off", itemId: "a", title: "Offline", action: "edited", at: 200 }],
    },
  );
  assertUnit(overlaid.dropped.length === 1 && overlaid.state.items[0].title === "Remote newer", "offline edit does not cover a newer remote item");
  const overlaidWin = overlayOfflineItems(
    { items: [{ id: "a", title: "Old", updatedAt: 100 }, { id: "b", title: "Other", updatedAt: 100 }], changeLog: [] },
    { items: { a: { id: "a", title: "Offline", updatedAt: 200 } }, changes: [] },
  );
  assertUnit(overlaidWin.state.items.find((item) => item.id === "a").title === "Offline", "offline edit stays when it is newer");
  assertUnit(overlaidWin.state.items.find((item) => item.id === "b").title === "Other", "offline overlay leaves other items");
  const blank = { dayLocations: { "2026-12-22": "   " } };
  assertUnit(fillMissingDayLocations(blank, { "2026-12-22": "Lofoten Islands", "2026-12-30": "Helsinki" }), "blank place is missing");
  assertUnit(blank.dayLocations["2026-12-22"] === "Lofoten Islands" && blank.dayLocations["2026-12-30"] === "Helsinki", "blank key filled");
}

function startServer() {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        const requested = decodeURIComponent(url.pathname);
        const relative = requested === "/" ? "/index.html" : requested;
        const full = normalize(join(root, relative));
        if (full !== root && !full.startsWith(`${root}/`)) {
          res.writeHead(403).end();
          return;
        }
        let body = await readFile(full);
        if (publishedBuild && [".js", ".html"].includes(extname(full))) {
          let text = body.toString("utf8");
          if (full.endsWith("/sw.js")) text = text.replaceAll("daybook-v0.8", `daybook-v${publishedBuild}`);
          if (full.endsWith("/js/util.js")) text = text.replace('APP_VERSION = "0.8"', `APP_VERSION = "${publishedBuild}"`);
          if (full.endsWith("/index.html")) text = text.replaceAll(">v0.8<", `>v${publishedBuild}<`);
          body = Buffer.from(text);
        }
        const cacheControl = full.endsWith("/sw.js") ? "max-age=600" : "no-cache";
        res.writeHead(200, {
          "content-type": MIME[extname(full)] || "application/octet-stream",
          "cache-control": cacheControl,
        });
        res.end(body);
      } catch {
        res.writeHead(404).end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}/` });
    });
  });
}

function track(page, errors, external) {
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("request", (request) => {
    const host = new URL(request.url()).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") external.push(request.url());
  });
}

async function waitForApp(page) {
  const gate = page.locator("[data-screen='gate']");
  await gate.waitFor();
  await page.getByRole("button", { name: "Sign in with Google" }).waitFor();
  if ((await page.locator("[data-net] .net-label").innerText()) !== "Signed out") {
    throw new Error(`expected Signed out, saw ${await page.locator("[data-net] .net-label").innerText()}`);
  }
  await page.getByRole("button", { name: "Use on this device only" }).click();
  await page.getByRole("heading", { name: "Trips" }).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker?.controller);
  await page.waitForFunction(async () => {
    const keys = await caches.keys();
    if (!keys.length) return false;
    const cache = await caches.open(keys[0]);
    const cached = await cache.keys();
    const urls = cached.map((request) => request.url);
    return urls.some((url) => url.includes("js/app.js"))
      && urls.some((url) => url.includes("vendor/firebase/firebase-app.js"))
      && urls.some((url) => url.includes("vendor/firebase/firebase-auth.js"))
      && urls.some((url) => url.includes("vendor/firebase/firebase-firestore.js"));
  });
  const vendor = await page.evaluate(async () => {
    const names = ["firebase-app.js", "firebase-auth.js", "firebase-firestore.js"];
    for (const name of names) {
      const response = await fetch(`vendor/firebase/${name}`);
      if (!response.ok) return `missing ${name}`;
      const text = await response.text();
      if (!text.includes("export")) return `empty ${name}`;
    }
    const adapter = await import("./js/firebase-adapter.js");
    if (typeof adapter.createFirebaseAdapter !== "function") return "adapter";
    const sync = await import("./js/sync.js");
    if (sync.householdPaths("reyes").changes !== "households/reyes/changes") return "paths";
    return "";
  });
  if (vendor) throw new Error(vendor);
}

async function holdCard(page, card) {
  const box = await card.boundingBox();
  if (!box) throw new Error("card has no box");
  const startX = box.x + Math.min(40, box.width / 2);
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.waitForFunction(() => document.body.dataset.dragging === "1");
  return { startX, startY };
}

async function drag(page, from, toX, toY) {
  await holdCard(page, from);
  await page.mouse.move(toX, toY, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(() => document.body.dataset.dragging !== "1");
  await page.waitForTimeout(450);
}

async function dragToColumn(page, card, column, { requireScroll = false } = {}) {
  await holdCard(page, card);
  const scroller = page.locator("[data-board-scroll]");
  const before = await scroller.evaluate((el) => el.scrollLeft);
  const deadline = Date.now() + 5000;
  let scrolled = before;
  while (Date.now() < deadline) {
    const target = await column.boundingBox();
    const viewport = page.viewportSize();
    const showsEnough = target
      && target.x >= 8
      && target.x + Math.min(target.width * 0.7, 220) <= viewport.width - 8;
    if (showsEnough) break;
    const host = await scroller.boundingBox();
    const edgeX = target && target.x < 0 ? host.x + 6 : host.x + host.width - 6;
    await page.mouse.move(edgeX, host.y + 150);
    await page.waitForTimeout(90);
    scrolled = await scroller.evaluate((el) => el.scrollLeft);
  }
  if (requireScroll && scrolled <= before + 20) {
    throw new Error(`board did not auto-scroll (${before} -> ${scrolled})`);
  }
  const target = await column.boundingBox();
  if (!target) throw new Error("target column is not visible");
  await page.mouse.move(target.x + Math.min(120, target.width / 2), target.y + 170, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => document.body.dataset.dragging !== "1");
  await page.waitForTimeout(450);
}

async function columnOf(page, itemId) {
  return page.locator(`article[data-item-id="${itemId}"]`).evaluate((el) => el.closest("[data-column]")?.dataset.day || "");
}

async function assertSheetCopy(page, expected) {
  const bits = await page.evaluate(() => {
    const tidy = (value) => String(value || "").replace(/\u200d/g, "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const out = [];
    const title = document.querySelector("#sheet-title");
    if (title) out.push({ kind: "title", text: tidy(title.innerText), joiner: (title.textContent || "").includes("\u200d") });
    document.querySelectorAll(".sheet button").forEach((node) => {
      out.push({ kind: "button", text: tidy(node.innerText), joiner: (node.textContent || "").includes("\u200d") });
    });
    document.querySelectorAll(".sheet .field-label, .sheet legend").forEach((node) => {
      out.push({ kind: "label", text: tidy(node.innerText), joiner: false });
    });
    document.querySelectorAll(".sheet [data-hint]").forEach((node) => {
      out.push({ kind: "hint", text: tidy(node.getAttribute("data-hint")), joiner: false });
    });
    return out;
  });
  const texts = bits.map((bit) => bit.text);
  for (const phrase of expected) {
    if (!texts.includes(phrase)) throw new Error(`missing “${phrase}” in ${texts.join(" | ")}`);
  }
  for (const bit of bits) {
    if (bit.joiner) throw new Error(`${bit.kind} still has a zero-width joiner: ${bit.text}`);
    if (/\s{2,}/.test(bit.text)) throw new Error(`doubled space in ${bit.text}`);
    const compact = bit.text.replace(/\s/g, "").toLowerCase();
    const glued = new Set([
      "savelocation", "clearlocation", "saveitem", "savetrip", "deleteitem", "deletetrip",
      "edittrip", "editlocation", "edititem", "addlocation", "additem", "copytrip",
      "keepitem", "importbackup", "exportbackup", "uploadtrips", "markallseen",
      "daylocation", "maplink", "bookingref",
    ]);
    if (!bit.text.includes(" ") && glued.has(compact)) throw new Error(`missing space in ${bit.kind}: ${bit.text}`);
  }
}

async function runPhone(page) {
  await page.goto(page.url() === "about:blank" ? "/" : page.url());
  await waitForApp(page);
  await page.screenshot({ path: "/tmp/daybook-phone-trips.png" });

  const version = await page.locator(".version").innerText();
  if (version !== "v0.8") throw new Error(`version label is ${version}`);
  if (await page.locator("[data-net]").getAttribute("data-online") !== "1") throw new Error("expected online");
  if (await page.locator('meta[name="apple-mobile-web-app-capable"]').getAttribute("content") !== "yes") {
    throw new Error("missing apple-mobile-web-app-capable");
  }
  if (!(await page.locator('meta[name="apple-mobile-web-app-title"]').getAttribute("content"))) {
    throw new Error("missing apple-mobile-web-app-title");
  }
  if (!(await page.locator('link[rel="apple-touch-icon"]').getAttribute("href"))) {
    throw new Error("missing apple-touch-icon");
  }
  const manifest = await page.evaluate(async () => {
    const response = await fetch("manifest.webmanifest");
    return response.json();
  });
  if (manifest.display !== "standalone") throw new Error("manifest is not standalone");
  if (!manifest.icons?.length) throw new Error("manifest has no icons");

  await page.getByRole("button", { name: /Sample trip \(example data\)/ }).click();
  const sampleDay = page.locator('section[data-day="2026-12-06"]');
  await sampleDay.waitFor();
  const today = page.locator('[data-today="1"]');
  if (await today.count()) {
    const todayText = await today.innerText();
    if (!/today/i.test(todayText)) throw new Error(`today row is wrong: ${todayText}`);
    const todayBox = await today.boundingBox();
    const viewport = page.viewportSize();
    if (!todayBox || todayBox.y > viewport.height || todayBox.y + todayBox.height < 0) {
      throw new Error("today row was not scrolled into view");
    }
  }
  if (await sampleDay.getAttribute("data-expanded") !== "0") {
    throw new Error("sample day starts expanded");
  }
  if (await page.locator('[data-day="ideas"] .summary-time').count() < 1) {
    throw new Error("untimed ideas do not reserve a time column");
  }
  await page.screenshot({ path: "/tmp/daybook-phone-overview.png" });
  await sampleDay.locator(".day-toggle").click();
  if (await sampleDay.getAttribute("data-expanded") !== "1") {
    throw new Error("sample day did not expand");
  }
  await page.getByText("5 Gallery Lane, Sample City").waitFor();
  const apple = sampleDay.locator("a", { hasText: "Apple Maps" }).first();
  const google = sampleDay.locator("a", { hasText: "Google Maps" }).first();
  if (!String(await apple.getAttribute("href")).includes("maps.apple.com")) throw new Error("Apple Maps link missing");
  if (!String(await google.getAttribute("href")).includes("google.com/maps")) throw new Error("Google Maps link missing");
  await page.screenshot({ path: "/tmp/daybook-phone-expanded.png" });
  await sampleDay.locator(".day-toggle").click();
  if (await sampleDay.getAttribute("data-expanded") !== "0") {
    throw new Error("sample day did not collapse");
  }
  if (await page.getByText("5 Gallery Lane, Sample City").count()) {
    throw new Error("details stayed visible after collapse");
  }

  await page.locator('[data-day="2026-12-05"] [data-action="add-item"]').click();
  const sheetShape = await page.locator("[data-sheet='item']").evaluate((root) => {
    const names = [...root.querySelectorAll("[name], [id], [data-field]")].map((node) => `${node.getAttribute("name") || ""} ${node.id || ""} ${node.dataset.field || ""}`);
    const labels = [...root.querySelectorAll(".field-label")].map((node) => node.innerText.replace(/\u200d/g, "").trim());
    const textInputs = root.querySelectorAll('input[type="text"], input:not([type]), textarea').length;
    const editable = root.querySelectorAll("[contenteditable]").length;
    return {
      form: Boolean(root.closest(".sheet")?.querySelector("form")),
      labelTag: root.querySelectorAll("label.field").length,
      names,
      labels,
      textInputs,
      editable,
    };
  });
  if (sheetShape.form || sheetShape.labelTag || sheetShape.textInputs) {
    throw new Error(`item sheet still looks like a contact form: ${JSON.stringify(sheetShape)}`);
  }
  if (sheetShape.editable < 5) throw new Error("item text fields are not contenteditable");
  if (sheetShape.names.some((name) => /name|title|address|place|location|contact|city|phone|email/i.test(name))) {
    throw new Error(`item fields look like contacts: ${sheetShape.names.join(",")}`);
  }
  if (!sheetShape.labels.includes("Title") || !sheetShape.labels.includes("Place") || !sheetShape.labels.includes("Notes")) {
    throw new Error(`visible labels changed: ${sheetShape.labels.join("|")}`);
  }
  await assertSheetCopy(page, [
    "New item", "Title", "Start", "End", "Category", "Day", "Place", "Notes", "Save", "Cancel", "+ Add detail",
  ]);
  if (await page.locator(".sheet-handle").count()) throw new Error("edit sheet still has a grab handle");
  if (await page.locator("[data-sheet='item']").evaluate((node) => document.activeElement === node.querySelector("#q4t"))) {
    throw new Error("edit sheet focused a field on open");
  }
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  if ((await page.locator("[data-sheet='item']").count()) === 0) throw new Error("empty item was saved");
  await page.locator("#q4t").fill("Sentinel <walk>");
  await page.locator("#q4a").fill("16:00");
  await page.locator("#q4p").fill("Example Park");
  await page.locator("#q4o").fill("Bring water");
  await page.getByRole("button", { name: "Add detail" }).click();
  await page.getByRole("button", { name: "Booking ref", exact: true }).click();
  await page.locator("#q4k").fill("DEMO-ADD");
  await page.getByRole("button", { name: "Add detail" }).click();
  await page.getByRole("button", { name: "Map link", exact: true }).click();
  await page.locator("#q4m").fill("javascript:alert(1)");
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  await page.getByText("Map link needs to be a web address.").waitFor();
  await page.locator("#q4m").fill("");
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  const detail = page.locator(".detail", { hasText: "Sentinel <walk>" });
  await detail.waitFor();
  const detailHtml = await detail.locator("h3").innerHTML();
  if (detailHtml.includes("<walk>") || detailHtml.includes("<b")) throw new Error(`title was parsed as HTML: ${detailHtml}`);
  await detail.getByText("Bring water").waitFor();
  await detail.getByRole("button", { name: "Edit" }).click();
  await assertSheetCopy(page, ["Edit item", "Save", "Delete item", "Cancel", "Booking ref"]);
  await page.locator("#q4t").fill("Sentinel walk edited");
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  await page.getByText("Sentinel walk edited").waitFor();
  await page.locator(".detail", { hasText: "Sentinel walk edited" }).getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Delete item" }).click();
  await page.locator("[data-action='confirm-delete-item']").click();
  await page.getByRole("heading", { name: "Sentinel walk edited" }).waitFor({ state: "detached" });

  await page.locator('[data-day="2026-12-05"] [data-action="add-item"]').click();
  await page.locator("#q4t").fill("Double tap marker");
  await page.evaluate(() => {
    const button = document.querySelector(".sheet.is-editor [data-action='save-item']");
    button.click();
    button.click();
  });
  await page.locator(".sheet.is-editor").waitFor({ state: "detached" });
  if (await page.locator(".detail h3", { hasText: "Double tap marker" }).count() !== 1) {
    throw new Error("double tap created duplicate items");
  }

  await page.context().setOffline(true);
  await page.locator('[data-day="2026-12-05"] [data-action="add-item"]').click();
  await page.locator("#q4t").fill("Offline marker");
  const offlineStarted = Date.now();
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  await page.locator(".sheet.is-editor").waitFor({ state: "detached", timeout: 3000 });
  if (Date.now() - offlineStarted > 2500) throw new Error("offline save hung");
  await page.locator(".detail h3", { hasText: "Offline marker" }).waitFor();
  await page.context().setOffline(false);

  await page.getByRole("tab", { name: "Board" }).click();
  await page.locator("[data-board]").waitFor();
  await page.screenshot({ path: "/tmp/daybook-phone-board.png" });
  if (await page.getByRole("button", { name: "Place", exact: true }).count()) {
    throw new Error("Place button is still on the board");
  }
  const share = page.locator('[data-column][data-day="2026-12-05"] [data-action="copy-day"]');
  const shareBox = await share.boundingBox();
  if (!shareBox || shareBox.width < 43 || shareBox.height < 43) {
    throw new Error(`copy control is ${shareBox?.width}x${shareBox?.height}`);
  }
  if ((await share.getAttribute("aria-label")) !== "Copy day as text") throw new Error("copy label changed");
  const headLayout = await page.locator('[data-column][data-day="2026-12-05"] .col-head').evaluate((el) => {
    const style = getComputedStyle(el);
    const date = el.querySelector(".col-date");
    const dateStyle = date ? getComputedStyle(date) : null;
    return {
      areas: style.gridTemplateAreas.replaceAll('"', ""),
      dateSize: dateStyle?.fontSize || "",
      dateWeight: dateStyle?.fontWeight || "",
      wrap: dateStyle?.whiteSpace || "",
    };
  });
  if (!headLayout.areas.includes("title actions") || !headLayout.areas.includes("loc loc")) {
    throw new Error(`column header areas are ${headLayout.areas}`);
  }
  if (headLayout.dateSize !== "20px" || headLayout.dateWeight !== "700" || headLayout.wrap !== "nowrap") {
    throw new Error(`date style ${JSON.stringify(headLayout)}`);
  }
  if (await page.locator('[data-column][data-day="ideas"] .col-loc').count()) {
    throw new Error("Ideas column has a location row");
  }
  const infoBtn = await page.locator("[data-action='arrange-help']").boundingBox();
  if (!infoBtn || infoBtn.width < 36 || infoBtn.height < 36) throw new Error(`arrange help is ${infoBtn?.width}x${infoBtn?.height}`);
  const sidePad = await page.locator(".board-bar").evaluate((el) => getComputedStyle(el).paddingLeft);
  if (sidePad !== "16px") throw new Error(`board bar padding is ${sidePad}`);
  const scrollPad = await page.locator("[data-board-scroll]").evaluate((el) => getComputedStyle(el).scrollPaddingInline);
  if (!String(scrollPad).includes("16px")) throw new Error(`board scroll padding is ${scrollPad}`);
  await page.locator("[data-action='arrange-help']").click();
  await page.getByText("Tap Arrange, then hold and drag a card to move it.").waitFor();
  await page.getByRole("button", { name: "OK" }).click();
  if (await page.locator("[data-action='move-menu'], .move-btn").count()) {
    throw new Error("board cards still have a Move button");
  }
  if (await page.getByRole("button", { name: "Move up" }).count()) {
    throw new Error("Move up is still available");
  }
  if (await page.locator("[data-board]").getAttribute("data-arrange") !== "0") {
    throw new Error("board is not locked by default");
  }
  const cardShrink = await page.locator("[data-board] .card").first().evaluate((el) => getComputedStyle(el).flexShrink);
  if (cardShrink !== "0") throw new Error(`board cards can shrink (${cardShrink})`);
  if ((await page.getByRole("button", { name: "Arrange", exact: true }).count()) !== 1) {
    throw new Error("Arrange toggle is missing");
  }

  const lockedDrag = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const card = document.querySelector('article[data-item-id="sample-flight"]');
    const rect = card.getBoundingClientRect();
    const pointerId = 11;
    const fire = (type, x, y) => {
      const target = type === "pointerdown" ? card : window;
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId,
        pointerType: "touch",
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
      }));
    };
    const x = Math.min(Math.max(rect.left + 80, 24), window.innerWidth - 24);
    const y = Math.min(Math.max(rect.top + rect.height / 2, 80), window.innerHeight - 40);
    fire("pointerdown", x, y);
    await sleep(800);
    const dragging = document.body.dataset.dragging === "1";
    fire("pointerup", x, y);
    return dragging;
  });
  if (lockedDrag) throw new Error("locked board started a drag");

  const placedBefore = await page.locator("[data-board] article[data-item-id]").evaluateAll((nodes) => nodes.map((node) => `${node.closest("[data-column]").dataset.day}:${node.dataset.itemId}`));
  await page.locator("[data-board-scroll]").evaluate((el) => { el.scrollLeft = 180; });
  const scrolled = await page.locator("[data-board-scroll]").evaluate((el) => el.scrollLeft);
  if (scrolled < 100) throw new Error(`locked board did not scroll (${scrolled})`);
  const placedAfter = await page.locator("[data-board] article[data-item-id]").evaluateAll((nodes) => nodes.map((node) => `${node.closest("[data-column]").dataset.day}:${node.dataset.itemId}`));
  if (placedBefore.join("|") !== placedAfter.join("|")) {
    throw new Error("horizontal scroll moved cards");
  }

  await page.getByRole("button", { name: "Edit location for Sat 5 Dec" }).click();
  const locationShape = await page.locator("[data-sheet='location']").evaluate((root) => ({
    form: Boolean(root.closest(".sheet")?.querySelector("form")),
    textInputs: root.querySelectorAll('input[type="text"], input:not([type]), textarea').length,
    editable: root.querySelector("[contenteditable]")?.getAttribute("contenteditable") || "",
    label: (root.querySelector(".field-label")?.innerText || "").replace(/\u200d/g, "").trim(),
    hint: root.querySelector("[data-hint]")?.dataset.hint || "",
  }));
  if (locationShape.form || locationShape.textInputs || locationShape.label !== "Location") {
    throw new Error(`location sheet still looks like a contact form: ${JSON.stringify(locationShape)}`);
  }
  if (!/plaintext-only|true/.test(locationShape.editable)) throw new Error("day place is not contenteditable");
  if (/city|name|address|place|contact/i.test(locationShape.hint)) throw new Error(`hint looks like a contact: ${locationShape.hint}`);
  await assertSheetCopy(page, ["Day location", "Location", "Save location", "Close", "Hotel, neighbourhood, or area"]);
  await page.locator("#q8w").fill("Sample City Centre");
  await page.locator("[data-sheet='location'] [data-action='save-location']").click();
  const boardLoc = page.locator('[data-column][data-day="2026-12-05"] .col-loc');
  await boardLoc.filter({ hasText: "Sample City Centre" }).waitFor();
  const boardLocation = (await boardLoc.innerText()).trim();
  if (boardLocation !== "Sample City Centre") throw new Error(`board location is ${boardLocation}`);
  if ((await page.locator('[data-column][data-day="2026-12-06"] .col-loc').innerText()).trim() !== "Add location") {
    throw new Error("empty board day should offer Add location");
  }
  await page.getByRole("button", { name: "Edit location for Sat 5 Dec" }).click();
  await assertSheetCopy(page, ["Day location", "Location", "Save location", "Clear location", "Close", "Hotel, neighbourhood, or area"]);
  await page.getByRole("button", { name: "Close" }).click();

  await page.getByRole("tab", { name: "Overview" }).click();
  const overviewLocation = (await page.locator('section[data-day="2026-12-05"] .day-location, section[data-day="2026-12-05"] .overview-loc').innerText()).trim();
  if (overviewLocation !== "Sample City Centre") throw new Error(`overview location is ${overviewLocation}`);
  if (await page.locator('[data-day="2026-12-06"] .day-location').count()) {
    throw new Error("empty day location was shown on the overview");
  }
  const rowSelect = await page.locator('[data-day="2026-12-06"] .summary-line').first().evaluate((el) => getComputedStyle(el).userSelect);
  const headerSelect = await page.locator('[data-day="2026-12-06"] .day-toggle').evaluate((el) => getComputedStyle(el).userSelect);
  if (rowSelect !== "none" || headerSelect !== "none") {
    throw new Error(`overview text can be selected (row ${rowSelect}, header ${headerSelect})`);
  }
  const selectionCss = await page.evaluate(async () => (await fetch("./css/app.css")).text());
  if (!selectionCss.includes("-webkit-user-select: none") || !selectionCss.includes("-webkit-touch-callout: none")) {
    throw new Error("overview rows are missing the iOS selection lock");
  }
  if (!selectionCss.includes("position: -webkit-sticky")) throw new Error("sticky head is missing the WebKit prefix");
  if (await page.locator('section[data-day="2026-12-05"]').getAttribute("data-expanded") !== "1") {
    await page.locator('section[data-day="2026-12-05"] .day-toggle').click();
  }
  await page.locator('[data-day="2026-12-05"] .notes').waitFor();
  if (await page.locator('[data-day="2026-12-05"] .detail[data-cat="flight"] a', { hasText: "Apple Maps" }).count()) {
    throw new Error("flights should not show Maps buttons");
  }
  const notesSelect = await page.locator('[data-day="2026-12-05"] .notes').evaluate((el) => getComputedStyle(el).userSelect);
  if (notesSelect === "none") throw new Error("notes inside an open day are not selectable");
  await page.locator('[data-day="2026-12-05"]').getByRole("button", { name: "Edit location" }).waitFor();
  if ((await page.locator('[data-day="2026-12-05"] .overview-loc').innerText()).trim() !== "Sample City Centre") {
    throw new Error("expanded location line is not tappable text");
  }
  const overviewCopy = await page.locator('[data-day="2026-12-05"] [data-action="copy-day"]').boundingBox();
  if (!overviewCopy || overviewCopy.width < 43 || overviewCopy.height < 43) {
    throw new Error("overview copy icon is not 44px");
  }
  await page.evaluate(() => {
    const row = document.querySelector(".day.is-expanded .day-head-row");
    const header = document.querySelector("header.top").getBoundingClientRect().height;
    window.scrollBy(0, row.getBoundingClientRect().top - header + 80);
  });
  await page.waitForFunction(() => document.querySelector(".day.is-expanded .day-head-row")?.classList.contains("is-stuck"));
  const stuck = await page.evaluate(() => {
    const row = document.querySelector(".day.is-expanded .day-head-row");
    const day = row.closest(".day");
    const other = document.querySelector(".day:not(.is-expanded)");
    return {
      position: getComputedStyle(row).position,
      top: row.getBoundingClientRect().top,
      header: document.querySelector("header.top").getBoundingClientRect().height,
      border: getComputedStyle(day).borderTopWidth,
      different: getComputedStyle(day).backgroundColor !== getComputedStyle(other).backgroundColor,
    };
  });
  if (stuck.position !== "sticky") throw new Error("expanded day head is not sticky");
  if (Math.abs(stuck.top - stuck.header) > 3) throw new Error(`sticky head at ${stuck.top}, header ${stuck.header}`);
  if (stuck.border !== "2px") throw new Error(`open day border is ${stuck.border}`);
  if (!stuck.different) throw new Error("open day background matches the other cards");
  await page.evaluate(() => window.scrollTo(0, 0));

  await page.getByRole("tab", { name: "Board" }).click();
  await page.getByRole("button", { name: "Arrange", exact: true }).click();
  await page.getByRole("button", { name: /Done/ }).waitFor();
  await page.getByText("Hold a card to drag", { exact: true }).waitFor();
  if (await page.locator("[data-board]").getAttribute("data-arrange") !== "1") {
    throw new Error("Arrange did not unlock the board");
  }
  await page.locator("[data-board-scroll]").evaluate((el) => { el.scrollLeft = 0; });
  const swipeDrag = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const card = document.querySelector('article[data-item-id="sample-flight"]');
    const start = card.getBoundingClientRect();
    const pointerId = 9;
    const fire = (type, x, y) => {
      const target = type === "pointerdown" ? card : window;
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId,
        pointerType: "touch",
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
      }));
    };
    const x = Math.min(start.left + start.width / 2, window.innerWidth - 30);
    const y = start.top + start.height / 2;
    fire("pointerdown", x, y);
    await sleep(40);
    fire("pointermove", x + 36, y);
    await sleep(700);
    const dragging = document.body.dataset.dragging === "1";
    fire("pointerup", x + 36, y);
    return dragging;
  });
  if (swipeDrag) throw new Error("a sideways swipe in Arrange started a drag");
  if (await columnOf(page, "sample-flight") !== "2026-12-05") throw new Error("a sideways swipe moved the flight");

  await page.locator("[data-board-scroll]").evaluate((el) => { el.scrollLeft = 0; });
  const flightBox = await page.locator('article[data-item-id="sample-flight"]').boundingBox();
  await drag(page, page.locator('article[data-item-id="sample-hotel"]'), flightBox.x + flightBox.width / 2, flightBox.y + 8);
  const dayOne = await page.locator('[data-column][data-day="2026-12-05"] article[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.itemId));
  if (dayOne[0] !== "sample-hotel") throw new Error(`within-day drag failed: ${dayOne.join(",")}`);
  await page.getByRole("status").getByText("Moved Check in at Example Hotel to Sat 5 Dec").waitFor();
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await page.waitForFunction(() => {
    const ids = [...document.querySelectorAll('[data-column][data-day="2026-12-05"] article[data-item-id]')].map((node) => node.dataset.itemId);
    return ids[0] === "sample-flight" && ids[1] === "sample-hotel";
  });
  const dragUndone = await page.locator('[data-column][data-day="2026-12-05"] article[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.itemId));
  if (dragUndone[0] !== "sample-flight" || dragUndone[1] !== "sample-hotel") {
    throw new Error(`drag undo did not restore order: ${dragUndone.join(",")}`);
  }

  await dragToColumn(
    page,
    page.locator('article[data-item-id="sample-hotel"]'),
    page.locator('[data-column][data-day="2026-12-06"]'),
    { requireScroll: true },
  );
  if (await columnOf(page, "sample-hotel") !== "2026-12-06") {
    throw new Error(`hotel did not move to 6 Dec, it is on ${await columnOf(page, "sample-hotel")}`);
  }
  await page.getByRole("status").getByText("Moved Check in at Example Hotel to Sun 6 Dec").waitFor();
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await page.waitForFunction(() => {
    const card = document.querySelector('article[data-item-id="sample-hotel"]');
    return card?.closest("[data-column]")?.dataset.day === "2026-12-05";
  });
  if (await columnOf(page, "sample-hotel") !== "2026-12-05") {
    throw new Error(`cross-day undo did not restore the hotel, it is on ${await columnOf(page, "sample-hotel")}`);
  }
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("heading", { name: "Recent changes" }).waitFor();
  await page.getByText(/Moved Check in at Example Hotel from Sat 5 to Sun 6/).waitFor();
  if ((await page.locator(".change-log [data-action='undo-change']").count()) !== 1) {
    throw new Error("recent changes should offer undo for the latest move only");
  }
  await page.getByRole("button", { name: "Done", exact: true }).click();

  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const card = document.querySelector('article[data-item-id="sample-train"]');
    const ideas = document.querySelector('[data-column][data-day="ideas"]');
    const scroller = document.querySelector("[data-board-scroll]");
    const columnLeft = card.closest("[data-column]").getBoundingClientRect().left;
    scroller.scrollLeft += columnLeft - 24;
    await sleep(50);
    const start = card.getBoundingClientRect();
    const pointerId = 3;
    const fire = (type, x, y, target) => {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId,
        pointerType: "touch",
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
      }));
    };
    const downX = Math.min(start.left + start.width / 2, 180);
    fire("pointerdown", downX, start.top + start.height / 2, card);
    await sleep(800);
    const landed = ideas.getBoundingClientRect();
    const dropX = landed.left + 48;
    const dropY = landed.top + 180;
    fire("pointermove", dropX, dropY, window);
    fire("pointerup", dropX, dropY, window);
  });
  await page.waitForFunction(() => {
    const card = document.querySelector('article[data-item-id="sample-train"]');
    return card?.closest("[data-column]")?.dataset.day === "ideas";
  });
  await page.waitForTimeout(500);

  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Copy trip as text" }).click();
  await page.getByText("Copied").waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  if (!copied.includes("Example flight to Sample City") || !copied.includes("Ideas")) {
    throw new Error(`clipboard text was unexpected: ${copied.slice(0, 180)}`);
  }

  await page.getByRole("button", { name: "Trips" }).click();
  await page.getByRole("button", { name: "New trip" }).click();
  await page.locator("#q7n").fill("Round trip marker");
  await page.locator("#q7s").fill("2027-02-01");
  await page.locator("#q7e").fill("2027-01-01");
  await page.locator("[data-sheet='trip'] [data-action='save-trip']").click();
  await page.getByText("The end date is before the start date.").waitFor();
  await page.locator("#q7e").fill("2027-02-03");
  await page.locator("[data-sheet='trip'] [data-action='save-trip']").click();
  await page.getByRole("heading", { name: "Round trip marker" }).waitFor();
  if ((await page.locator("[data-screen='trip']").count()) !== 1) throw new Error("new trip did not open");
  await page.getByText("Add activities with + on each day.").waitFor();
  await page.getByText("Nothing planned · tap + to add").first().waitFor();
  await page.getByRole("tab", { name: "Board" }).click();
  if ((await page.locator(".column-empty").first().innerText()).trim() !== "Nothing planned · tap + to add") {
    throw new Error("empty board column hint is wrong");
  }
  await page.getByRole("tab", { name: "Overview" }).click();

  await page.getByRole("button", { name: "Trips" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export backup" }).click(),
  ]);
  const backupPath = await download.path();
  const backup = JSON.parse(await readFile(backupPath, "utf8"));
  if (!backup.trips.some((trip) => trip.name === "Round trip marker")) throw new Error("export missed the marker trip");
  if (!Array.isArray(backup.changeLog) || !backup.changeLog.length) throw new Error("export missed the change log");
  const exportedSample = backup.trips.find((trip) => trip.sample);
  if (exportedSample?.dayLocations?.["2026-12-05"] !== "Sample City Centre") {
    throw new Error("export missed the day location");
  }

  await page.getByRole("button", { name: /Round trip marker/ }).click();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Delete trip" }).click();
  await page.locator("[data-action='confirm-delete-trip']").click();
  if (await page.getByRole("button", { name: /Round trip marker/ }).count()) {
    throw new Error("marker trip was not deleted");
  }
  await page.locator("#import-file").setInputFiles(backupPath);
  await page.locator("[data-action='confirm-import']").click();
  await page.getByRole("button", { name: /Round trip marker/ }).waitFor();

  await page.getByRole("button", { name: "New trip" }).click();
  await assertSheetCopy(page, ["New trip", "Name", "Starts", "Ends", "Save trip", "Close"]);
  await page.locator("#q7n").fill("LA test");
  await page.locator("#q7s").fill("2027-01-14");
  await page.locator("#q7e").fill("2027-01-16");
  await page.locator("[data-sheet='trip'] [data-action='save-trip']").click();
  await page.getByText("Thu 14 Jan").waitFor();
  if (await page.locator("section.day.is-expanded").count()) throw new Error("a trip outside today opened a day");
  if (await page.evaluate(() => window.scrollY) > 2) throw new Error("a trip outside today did not open at the top");
  await page.getByText("Sat 16 Jan").waitFor();
  await page.getByText("Day 3").waitFor();
  if (await page.getByText("Day 4").count()) throw new Error("an extra day was generated");
  await page.locator('[data-day="2027-01-16"] [data-action="add-item"]').click();
  await page.locator("#q4t").fill("Parked later");
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  await page.locator("[data-sheet='item']").waitFor({ state: "detached" });
  await page.getByText("Parked later").waitFor();
  if (await page.locator(".trip-tip").count()) throw new Error("tip stayed after the first item");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Edit trip" }).click();
  await page.locator("#q7n").fill("LA test renamed");
  await page.locator("#q7e").fill("2027-01-14");
  await page.locator("[data-sheet='trip'] [data-action='save-trip']").click();
  await page.getByRole("heading", { name: "LA test renamed" }).waitFor();
  await page.locator('[data-day="ideas"]').getByText("Parked later").waitFor();
  if (await page.locator('[data-day="2027-01-16"]').count()) throw new Error("shrunk day is still shown");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Delete trip" }).click();
  await page.locator("[data-action='confirm-delete-trip']").click();
  await page.getByRole("heading", { name: "Trips" }).waitFor();

  await page.getByRole("button", { name: /Sample trip \(example data\)/ }).click();
  await page.locator('[data-day="2026-12-05"] [data-action="add-item"]').click();
  await page.locator("#q4t").fill("Offline note");
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  await page.locator("[data-sheet='item']").waitFor({ state: "detached" });
  await page.getByText("Offline note").waitFor();
  await page.context().setOffline(true);
  await page.reload();
  await page.getByText("Offline note").waitFor();
  if ((await page.locator('[data-day="2026-12-05"] .day-location').innerText()).trim() !== "Sample City Centre") {
    throw new Error("day location did not survive reload");
  }
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("heading", { name: "Recent changes" }).waitFor();
  if ((await page.locator(".change-log li").count()) < 1) throw new Error("change log did not survive reload");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  if (await page.locator("[data-net]").getAttribute("data-online") !== "0") throw new Error("offline indicator did not flip");
  await page.getByRole("button", { name: "Trips" }).click();
  await page.getByText("Sample trip (example data)").waitFor();
  await page.reload();
  await page.getByText("Sample trip (example data)").waitFor();
  await page.context().setOffline(false);

  await page.getByRole("button", { name: "New trip" }).click();
  for (const width of [430, 390, 375]) {
    await page.setViewportSize({ width, height: 932 });
    for (const scale of [1, 1.2, 1.35]) {
      await page.evaluate((zoom) => {
        document.documentElement.style.fontSize = `${zoom * 100}%`;
        document.documentElement.style.zoom = String(zoom);
      }, scale);
      const fit = await page.evaluate(() => {
        const sheet = document.querySelector(".sheet").getBoundingClientRect();
        const ends = document.querySelector("#q7e").getBoundingClientRect();
        const starts = document.querySelector("#q7s").getBoundingClientRect();
        return { endsRight: ends.right, startsRight: starts.right, sheetRight: sheet.right, sheetLeft: sheet.left };
      });
      if (fit.endsRight > fit.sheetRight + 1 || fit.startsRight > fit.sheetRight + 1 || fit.startsRight < fit.sheetLeft - 1) {
        throw new Error(`date fields overflow at ${width}px scale ${scale}: ${JSON.stringify(fit)}`);
      }
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; document.documentElement.style.zoom = ""; });
  await page.locator("#q7n").fill("Today header");
  const aroundToday = await page.evaluate(() => {
    const iso = (offset) => {
      const next = new Date();
      next.setDate(next.getDate() + offset);
      const month = String(next.getMonth() + 1).padStart(2, "0");
      const day = String(next.getDate()).padStart(2, "0");
      return `${next.getFullYear()}-${month}-${day}`;
    };
    return { start: iso(-1), end: iso(1) };
  });
  await page.locator("#q7s").fill(aroundToday.start);
  await page.locator("#q7e").fill(aroundToday.end);
  await page.locator("[data-sheet='trip'] [data-action='save-trip']").click();
  await page.getByRole("heading", { name: "Today header" }).waitFor();
  await page.getByRole("tab", { name: "Board" }).click();
  await page.locator('[data-column][data-today="1"]').waitFor();
  for (const width of [430, 390, 375]) {
    await page.setViewportSize({ width, height: 932 });
    for (const scale of [1, 1.2, 1.35]) {
      await page.evaluate((zoom) => { document.documentElement.style.zoom = String(zoom); }, scale);
      const headerFit = await page.evaluate(() => {
        const col = document.querySelector('[data-column][data-today="1"]');
        const date = col.querySelector(".col-date");
        const num = col.querySelector(".col-num");
        const actions = col.querySelector(".col-actions");
        const d = date.getBoundingClientRect();
        const n = num.getBoundingClientRect();
        const a = actions.getBoundingClientRect();
        const hits = (r) => r.right > a.left + 0.5 && r.bottom > a.top + 0.5 && r.top < a.bottom - 0.5;
        return {
          dateHit: hits(d),
          numHit: hits(n),
          nowrap: getComputedStyle(date).whiteSpace,
          dateH: d.height,
          text: `${date.textContent} / ${num.textContent.trim()}`,
        };
      });
      if (headerFit.dateHit || headerFit.numHit || headerFit.nowrap !== "nowrap" || headerFit.dateH > 56) {
        throw new Error(`header overlap at ${width}px zoom ${scale}: ${JSON.stringify(headerFit)}`);
      }
    }
  }
  await page.evaluate(() => { document.documentElement.style.zoom = ""; document.documentElement.style.fontSize = ""; });
  await page.setViewportSize({ width: 430, height: 932 });
  const columnTint = await page.evaluate(() => {
    const today = document.querySelector('[data-column][data-today="1"]');
    const other = document.querySelector('[data-column][data-today="0"]:not(.is-ideas)');
    return {
      today: getComputedStyle(today).backgroundColor,
      other: getComputedStyle(other).backgroundColor,
    };
  });
  if (columnTint.today !== columnTint.other) throw new Error(`today column is tinted: ${columnTint.today} vs ${columnTint.other}`);
  await page.getByRole("tab", { name: "Overview" }).click();
  const todayCard = page.locator('section.day[data-today="1"]');
  if (await todayCard.getAttribute("data-expanded") === "1") {
    await todayCard.locator(".day-toggle").click();
  }
  const otherCard = page.locator('section.day[data-today="0"]').first();
  const closed = await page.evaluate(() => {
    const today = document.querySelector('section.day[data-today="1"]');
    const other = document.querySelector('section.day[data-today="0"]:not(.is-ideas)');
    const columnToday = document.querySelector('[data-column][data-today="1"]');
    const columnOther = document.querySelector('[data-column][data-today="0"]:not(.is-ideas)');
    return {
      today: getComputedStyle(today).backgroundColor,
      other: getComputedStyle(other).backgroundColor,
      shadow: getComputedStyle(today).boxShadow,
      columnToday: columnToday ? getComputedStyle(columnToday).backgroundColor : "",
      columnOther: columnOther ? getComputedStyle(columnOther).backgroundColor : "",
    };
  });
  if (closed.today !== closed.other) throw new Error(`today card is tinted: ${closed.today} vs ${closed.other}`);
  if (!closed.shadow || closed.shadow === "none") throw new Error("today card is missing the side bar");
  if (closed.columnToday && closed.columnToday !== closed.columnOther) {
    throw new Error(`today column is tinted: ${closed.columnToday} vs ${closed.columnOther}`);
  }
  await otherCard.locator(".day-toggle").click();
  const opened = await page.evaluate(() => {
    const today = document.querySelector('section.day[data-today="1"]');
    const other = document.querySelector("section.day.is-expanded");
    return {
      today: getComputedStyle(today).backgroundColor,
      opened: getComputedStyle(other).backgroundColor,
      border: getComputedStyle(other).borderTopWidth,
    };
  });
  if (opened.opened === opened.today) throw new Error("opened day is not distinct from today");
  if (opened.border !== "2px") throw new Error(`opened border is ${opened.border}`);
  await todayCard.locator(".day-toggle").click();
  const both = await page.evaluate(() => {
    const today = document.querySelector('section.day.is-today.is-expanded');
    return {
      bg: getComputedStyle(today).backgroundColor,
      border: getComputedStyle(today).borderTopWidth,
      shadow: getComputedStyle(today).boxShadow,
      pill: Boolean(today.querySelector(".today-pill")),
    };
  });
  if (both.bg !== opened.opened || both.border !== "2px" || !both.pill) {
    throw new Error(`today+open styling is wrong: ${JSON.stringify(both)}`);
  }
  if (both.shadow && both.shadow !== "none") {
    throw new Error(`today+open still has a side bar: ${both.shadow}`);
  }
  const headFit = await page.evaluate(() => {
    const card = document.querySelector("section.day.is-expanded");
    const head = card.querySelector(".day-head-row");
    const cardBox = card.getBoundingClientRect();
    const headBox = head.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(card).borderTopWidth);
    return {
      radius: getComputedStyle(head).borderTopLeftRadius,
      inside: headBox.left >= cardBox.left + border - 0.5
        && headBox.right <= cardBox.right - border + 0.5
        && headBox.top >= cardBox.top + border - 0.5,
    };
  });
  if (headFit.radius !== "14px") throw new Error(`open head radius is ${headFit.radius}`);
  if (!headFit.inside) throw new Error("open head paints outside the card border");

  await page.getByRole("button", { name: "Trips" }).click();
  await page.getByRole("button", { name: "New trip" }).click();
  await page.locator("#q7n").fill("Scroll marker");
  await page.locator("#q7s").fill("2027-03-01");
  await page.locator("#q7e").fill("2027-03-14");
  await page.locator("[data-sheet='trip'] [data-action='save-trip']").click();
  await page.getByRole("heading", { name: "Scroll marker" }).waitFor();
  for (let index = 1; index <= 10; index += 1) {
    await page.locator('[data-day="2027-03-01"] [data-action="add-item"]').click();
    await page.locator("#q4t").fill(`Tall day item ${index} with a long title`);
    await page.locator("#q4p").fill("Place line");
    await page.locator(".sheet.is-editor [data-action='save-item']").click();
    await page.locator(".sheet.is-editor").waitFor({ state: "detached" });
  }
  await page.locator('section[data-day="2027-03-01"]').evaluate((section) => {
    const rect = section.getBoundingClientRect();
    window.scrollTo(0, window.scrollY + rect.bottom - window.innerHeight + 8);
  });
  await page.locator('section[data-day="2027-03-02"] .day-toggle').evaluate((button) => button.click());
  const landed = await page.evaluate(() => {
    const top = document.querySelector(".top").getBoundingClientRect().height;
    const section = Array.from(document.querySelectorAll("section.day")).find((node) => node.dataset.day === "2027-03-02");
    return { top, y: section.getBoundingClientRect().top, expanded: section.dataset.expanded };
  });
  if (landed.expanded !== "1") throw new Error("next day did not open");
  if (landed.y < landed.top || landed.y > landed.top + 24) {
    throw new Error(`opened day scrolled to ${landed.y}, header is ${landed.top}`);
  }

  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("daybook");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const state = await new Promise((resolve, reject) => {
      const request = db.transaction("kv", "readonly").objectStore("kv").get("state");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const trip = state.trips.find((entry) => entry.sample) || state.trips[0];
    const item = state.items.find((entry) => entry.tripId === trip.id);
    const changes = [];
    for (let index = 0; index < 52; index += 1) {
      changes.push({
        id: `seed-change-${index}`,
        at: Date.now() - (52 - index) * 1000,
        title: `Seeded change ${index + 1}`,
        fromDay: null,
        toDay: item.day,
        action: "edited",
        itemId: item.id,
        tripId: trip.id,
        byName: "Mitch",
        byUid: "mitch-uid",
        positionsBefore: [],
        positionsAfter: [],
      });
    }
    state.changeLog = changes;
    await new Promise((resolve, reject) => {
      const request = db.transaction("kv", "readwrite").objectStore("kv").put(state, "state");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  });
  await page.reload();
  await page.locator("[data-screen]").waitFor();
  if (await page.locator("[data-screen='trip']").count()) {
    await page.getByRole("button", { name: "Trips" }).click();
  }
  await page.getByRole("button", { name: /Sample trip \(example data\)/ }).click();
  if (await page.locator(".update-tag, .updates-banner").count()) {
    throw new Error("update pills or the updates banner are still shown");
  }
  if (await page.getByText(/Updated by/).count()) throw new Error("Updated by text is still on the cards");
  if (await page.locator(".more-btn .unseen-dot").count() !== 1) throw new Error("More dot is missing");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("heading", { name: "Recent changes" }).waitFor();
  const done = await page.getByRole("button", { name: "Done", exact: true }).boundingBox();
  const sheet = await page.locator(".sheet.is-more").boundingBox();
  const viewport = page.viewportSize();
  if (!done || done.y < 0 || done.y + done.height > viewport.height || done.y > sheet.y + 8) {
    throw new Error(`Done is not at the top of More: ${JSON.stringify(done)}`);
  }
  if (done.height < 44) throw new Error(`Done tap target is ${done.height}px`);
  if (await page.locator(".more-body").evaluate((el) => el.scrollTop) !== 0) {
    throw new Error("More body was scrolled before Done was checked");
  }
  if (await page.locator(".change-log li:visible").count() !== 15) {
    throw new Error("Recent changes should show 15 entries first");
  }
  await page.getByRole("button", { name: "Show all (50)" }).click();
  if (await page.locator(".change-log li:visible").count() !== 50) {
    throw new Error("Show all did not reveal the saved changes");
  }
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.locator(".sheet.is-more").waitFor({ state: "detached" });

  await page.getByRole("button", { name: "Trips" }).click();
  await page.getByRole("heading", { name: "Trips" }).waitFor();
  await checkV08(page, true);
}

async function runTablet(page) {
  await waitForApp(page);
  await page.getByRole("button", { name: /Sample trip \(example data\)/ }).click();
  await page.locator('section[data-day="2026-12-06"] .day-toggle').click();
  await page.getByText("5 Gallery Lane, Sample City").waitFor();
  await page.screenshot({ path: "/tmp/daybook-ipad-overview.png" });
  await page.getByRole("tab", { name: "Board" }).click();
  await page.getByRole("button", { name: "Arrange", exact: true }).click();
  const columns = await page.locator("[data-column]").count();
  if (columns < 4) throw new Error(`expected 4 columns, saw ${columns}`);
  const first = await page.locator("[data-column]").nth(0).boundingBox();
  const second = await page.locator("[data-column]").nth(1).boundingBox();
  if (!first || !second || second.x >= page.viewportSize().width) {
    throw new Error("two day columns should be visible on the iPad");
  }
  await page.screenshot({ path: "/tmp/daybook-ipad-board.png" });
  await dragToColumn(page, page.locator('article[data-item-id="sample-flight"]'), page.locator('[data-column][data-day="2026-12-07"]'));
  if (await columnOf(page, "sample-flight") !== "2026-12-07") {
    throw new Error(`iPad drag failed, flight is on ${await columnOf(page, "sample-flight")}`);
  }
  await checkV08(page, false);
}

function isoOffset(offset) {
  const next = new Date();
  next.setDate(next.getDate() + offset);
  const month = String(next.getMonth() + 1).padStart(2, "0");
  const day = String(next.getDate()).padStart(2, "0");
  return `${next.getFullYear()}-${month}-${day}`;
}

async function checkV08(page, shots) {
  if (await page.locator("[data-screen='trip']").count()) {
    await page.getByRole("button", { name: "Trips" }).click();
  }
  await page.getByRole("heading", { name: "Trips" }).waitFor();
  await page.getByRole("button", { name: "New trip" }).click();
  await page.locator("#q7n").fill("Open on today");
  const today = isoOffset(0);
  await page.locator("#q7s").fill(isoOffset(-12));
  await page.locator("#q7e").fill(isoOffset(25));
  await page.locator("[data-sheet='trip'] [data-action='save-trip']").click();
  await page.getByRole("heading", { name: "Open on today" }).waitFor();
  const placed = await page.evaluate((day) => {
    const header = document.querySelector(".top").getBoundingClientRect().height;
    const section = document.querySelector(`section.day[data-day="${day}"]`);
    const first = document.querySelector("section.day");
    return {
      expanded: section?.dataset.expanded || "",
      todayFlag: section?.dataset.today || "",
      y: section ? section.getBoundingClientRect().top : -1,
      header,
      firstDay: first?.dataset.day || "",
      firstY: first ? first.getBoundingClientRect().top : 0,
      days: document.querySelectorAll("section.day").length,
      scrollY: window.scrollY,
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
    };
  }, today);
  if (placed.expanded !== "1" || placed.todayFlag !== "1") {
    throw new Error(`today did not open expanded: ${JSON.stringify(placed)}`);
  }
  if (placed.y < placed.header - 1 || placed.y > placed.header + 24) {
    throw new Error(`today opened at ${placed.y}, header is ${placed.header}, detail ${JSON.stringify(placed)}`);
  }
  if (placed.firstDay === today) throw new Error("the fixture starts on today, so past days are not covered");
  if (placed.firstY > -20) throw new Error("past days are still on screen");
  if (shots) {
    await page.waitForFunction(() => !document.getElementById("toast")?.classList.contains("show"));
    await page.screenshot({ path: "/opt/cursor/artifacts/daybook-open-today.png" });
  }

  const other = isoOffset(-1);
  await page.locator(`section[data-day="${other}"] .day-toggle`).click();
  const toggled = await page.evaluate((day) => {
    const header = document.querySelector(".top").getBoundingClientRect().height;
    const section = document.querySelector(`section.day[data-day="${day}"]`);
    return { expanded: section?.dataset.expanded, y: section.getBoundingClientRect().top, header };
  }, other);
  if (toggled.expanded !== "1" || toggled.y < toggled.header - 1 || toggled.y > toggled.header + 24) {
    throw new Error(`opening a day no longer sits under the bar: ${JSON.stringify(toggled)}`);
  }
  await page.locator(`section[data-day="${today}"] .day-toggle`).click();

  await page.locator(`section[data-day="${today}"] [data-action="add-item"]`).click();
  await page.locator("#q4t").fill("First stop");
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  await page.locator(".sheet.is-editor").waitFor({ state: "detached" });
  await page.locator(`section[data-day="${today}"] [data-action="add-item"]`).click();
  await page.locator("#q4t").fill("Second stop");
  await page.locator(".sheet.is-editor [data-action='save-item']").click();
  await page.locator(".sheet.is-editor").waitFor({ state: "detached" });
  const before = await page.locator(`section[data-day="${today}"] .detail h3`).allInnerTexts();
  if (before.join("|") !== "First stop|Second stop") throw new Error(`day order before delete was ${before.join("|")}`);
  await page.locator(`section[data-day="${today}"] .detail`, { hasText: "First stop" }).getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Delete item" }).click();
  await page.locator("[data-action='confirm-delete-item']").click();
  await page.getByRole("heading", { name: "First stop" }).waitFor({ state: "detached" });
  await page.getByRole("status").getByRole("button", { name: "Undo" }).waitFor();
  if (shots) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: "/opt/cursor/artifacts/daybook-delete-undo.png" });
  }
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await page.getByRole("heading", { name: "First stop" }).waitFor();
  const after = await page.locator(`section[data-day="${today}"] .detail h3`).allInnerTexts();
  if (after.join("|") !== "First stop|Second stop") throw new Error(`undo did not restore order: ${after.join("|")}`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByText(/Deleted First stop/).first().waitFor();
  await page.getByText(/Added First stop/).first().waitFor();
  await page.getByRole("button", { name: "Done", exact: true }).click();

  await page.evaluate(() => {
    const button = document.createElement("button");
    button.id = "test-sign-out";
    button.dataset.action = "sign-out";
    button.textContent = "Sign out";
    document.body.appendChild(button);
  });
  await page.waitForFunction(() => !document.getElementById("toast")?.classList.contains("show"));
  await page.locator("#test-sign-out").click();
  await page.getByRole("heading", { name: "Sign out?" }).waitFor();
  await assertSheetCopy(page, ["Sign out?", "Sign out", "Cancel"]);
  if (shots) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: "/opt/cursor/artifacts/daybook-sign-out.png" });
  }
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.locator(".sheet").waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Open on today" }).waitFor();
  if (shots) {
    await page.locator("#test-sign-out").click();
    await page.locator("[data-action='confirm-sign-out']").click();
    await page.locator("[data-screen='gate']").waitFor();
    await page.getByRole("button", { name: "Use on this device only" }).click();
    await page.locator("[data-screen='gate']").waitFor({ state: "detached" });
  }
  if (await page.locator("[data-screen='trip']").count()) {
    await page.getByRole("button", { name: "Trips" }).click();
  }
  await page.getByRole("heading", { name: "Trips" }).waitFor();
  await page.locator("#test-sign-out").evaluate((node) => node.remove()).catch(() => {});
}

async function settleVersion(page, label) {
  await page.waitForFunction((expected) => {
    const badge = document.querySelector(".version");
    return badge && badge.textContent === expected && document.querySelector("[data-screen]");
  }, label, { timeout: 20000 });
}

async function checkAppUpdate(page) {
  await waitForApp(page);
  if ((await page.locator(".version").innerText()) !== "v0.8") {
    throw new Error(`update fixture did not start on v0.8 (${await page.locator(".version").innerText()})`);
  }
  publishedBuild = "0.8.1";
  let navs = 0;
  const countNav = () => { navs += 1; };
  page.on("framenavigated", countNav);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await settleVersion(page, "v0.8.1");
  page.off("framenavigated", countNav);
  if (navs !== 1) throw new Error(`opening onto a new build reloaded ${navs} times`);

  await page.getByRole("button", { name: /Sample trip \(example data\)/ }).click();
  await page.locator('[data-day="2026-12-05"] [data-action="add-item"]').click();
  await page.locator("#q4t").fill("Unsaved update");
  publishedBuild = "0.8.2";
  navs = 0;
  page.on("framenavigated", countNav);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForFunction(async () => {
    const controller = navigator.serviceWorker.controller;
    if (!controller) return false;
    const cache = await new Promise((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(""), 800);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        resolve(event.data?.cache || "");
      };
      try {
        controller.postMessage({ type: "daybook-version" }, [channel.port2]);
      } catch {
        clearTimeout(timer);
        resolve("");
      }
    });
    return cache === "daybook-v0.8.2";
  }, null, { timeout: 20000 });
  if (navs !== 0) throw new Error("the app reloaded while an edit was open");
  if ((await page.locator(".version").innerText()) !== "v0.8.1") {
    throw new Error("the visible build changed while an edit was open");
  }
  if ((await page.locator("#q4t").innerText()) !== "Unsaved update") {
    throw new Error("unsaved text was cleared while an update waited");
  }
  await page.locator("[data-action='cancel-item']").click();
  await page.locator("[data-action='discard-item']").click();
  await settleVersion(page, "v0.8.2");
  page.off("framenavigated", countNav);
  if (navs !== 1) throw new Error(`reload after the edit closed ran ${navs} times`);
  publishedBuild = "";
}

async function main() {
  checkDates();
  checkModel();
  const { server, origin } = await startServer();
  const browser = await chromium.launch({
    headless: true,
    channel: "chrome",
    args: ["--disable-dev-shm-usage"],
  });
  const errors = [];
  const external = [];
  try {
    const phone = await browser.newContext({
      viewport: { width: 430, height: 932 },
      deviceScaleFactor: 2,
      hasTouch: true,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const phonePage = await phone.newPage();
    track(phonePage, errors, external);
    await phonePage.goto(origin);
    await runPhone(phonePage);
    await phonePage.emulateMedia({ colorScheme: "dark" });
    await phonePage.reload();
    await phonePage.getByRole("heading", { name: "Trips" }).waitFor({ timeout: 15000 }).catch(async (error) => {
      const text = await phonePage.locator("body").innerText().catch(() => "");
      throw new Error(`${error.message}\nPAGE:\n${text.slice(0, 900)}`);
    });
    await phonePage.screenshot({ path: "/tmp/daybook-phone-dark.png" });
    await phone.close();

    const tablet = await browser.newContext({
      viewport: { width: 820, height: 1180 },
      deviceScaleFactor: 2,
      hasTouch: true,
    });
    const tabletPage = await tablet.newPage();
    track(tabletPage, errors, external);
    await tabletPage.goto(origin);
    await runTablet(tabletPage);
    await tablet.close();

    for (const size of [{ width: 430, height: 932 }, { width: 820, height: 1180 }]) {
      publishedBuild = "";
      const updateContext = await browser.newContext({
        viewport: size,
        deviceScaleFactor: 2,
        hasTouch: true,
      });
      const updatePage = await updateContext.newPage();
      track(updatePage, errors, external);
      await updatePage.goto(origin);
      await checkAppUpdate(updatePage);
      await updateContext.close();
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  if (external.length) throw new Error(`external requests: ${external.join(", ")}`);
  if (errors.length) throw new Error(`console errors:\n${errors.join("\n")}`);
  console.log("Daybook checks passed at 430x932 and 820x1180.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
