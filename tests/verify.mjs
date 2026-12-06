/**
 * Headless checks for Daybook. The site itself has no build step.
 * Run: NODE_PATH=<dir containing playwright> node tests/verify.mjs
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { eachDay, formatDayHeading, inclusiveDays, sanitizeUrl, tripToText } from "../js/util.js";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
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
        const body = await readFile(full);
        res.writeHead(200, {
          "content-type": MIME[extname(full)] || "application/octet-stream",
          "cache-control": "no-cache",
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
  await page.getByRole("heading", { name: "Trips" }).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker?.controller);
  await page.waitForFunction(async () => {
    const keys = await caches.keys();
    if (!keys.length) return false;
    const cache = await caches.open(keys[0]);
    const cached = await cache.keys();
    return cached.some((request) => request.url.includes("js/app.js"));
  });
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

async function runPhone(page) {
  await page.goto(page.url() === "about:blank" ? "/" : page.url());
  await waitForApp(page);
  await page.screenshot({ path: "/tmp/daybook-phone-trips.png" });

  const version = await page.locator(".version").innerText();
  if (version !== "v0.1") throw new Error(`version label is ${version}`);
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
  await page.locator('[data-today="1"]').waitFor();
  const todayText = await page.locator('[data-today="1"]').innerText();
  if (!todayText.includes("Sun 6 Dec") || !/today/i.test(todayText)) {
    throw new Error(`today row is wrong: ${todayText}`);
  }
  const todayBox = await page.locator('[data-today="1"]').boundingBox();
  const viewport = page.viewportSize();
  if (!todayBox || todayBox.y > viewport.height || todayBox.y + todayBox.height < 0) {
    throw new Error("today row was not scrolled into view");
  }
  if (await page.locator('[data-today="1"]').getAttribute("data-expanded") !== "0") {
    throw new Error("today starts expanded");
  }
  await page.screenshot({ path: "/tmp/daybook-phone-overview.png" });
  await page.locator('[data-today="1"] .day-toggle').click();
  if (await page.locator('[data-today="1"]').getAttribute("data-expanded") !== "1") {
    throw new Error("today did not expand");
  }
  await page.getByText("5 Gallery Lane, Sample City").waitFor();
  const apple = page.locator('[data-today="1"] a', { hasText: "Apple Maps" }).first();
  const google = page.locator('[data-today="1"] a', { hasText: "Google Maps" }).first();
  if (!String(await apple.getAttribute("href")).includes("maps.apple.com")) throw new Error("Apple Maps link missing");
  if (!String(await google.getAttribute("href")).includes("google.com/maps")) throw new Error("Google Maps link missing");
  await page.screenshot({ path: "/tmp/daybook-phone-expanded.png" });
  await page.locator('[data-today="1"] .day-toggle').click();
  if (await page.locator('[data-today="1"]').getAttribute("data-expanded") !== "0") {
    throw new Error("today did not collapse");
  }
  if (await page.getByText("5 Gallery Lane, Sample City").count()) {
    throw new Error("details stayed visible after collapse");
  }

  await page.locator('[data-day="2026-12-05"] [data-action="add-item"]').click();
  await page.locator("#item-form button[type='submit']").click();
  if ((await page.locator("#item-form").count()) === 0) throw new Error("empty item was saved");
  await page.locator("#item-title").fill("Sentinel <walk>");
  await page.locator("#item-time").fill("16:00");
  await page.locator("#item-place").fill("Example Park");
  await page.locator("#item-notes").fill("Bring water");
  await page.locator("#item-ref").fill("DEMO-ADD");
  await page.locator("#item-map").fill("javascript:alert(1)");
  await page.locator("#item-form button[type='submit']").click();
  await page.getByText("Map link needs to be a web address.").waitFor();
  await page.locator("#item-map").fill("");
  await page.locator("#item-form button[type='submit']").click();
  const detail = page.locator(".detail", { hasText: "Sentinel <walk>" });
  await detail.waitFor();
  const detailHtml = await detail.locator("h3").innerHTML();
  if (detailHtml.includes("<walk>") || detailHtml.includes("<b")) throw new Error(`title was parsed as HTML: ${detailHtml}`);
  await detail.getByText("Bring water").waitFor();
  await detail.getByRole("button", { name: "Edit" }).click();
  await page.locator("#item-title").fill("Sentinel walk edited");
  await page.locator("#item-form button[type='submit']").click();
  await page.getByText("Sentinel walk edited").waitFor();
  await page.locator(".detail", { hasText: "Sentinel walk edited" }).getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "Delete item" }).click();
  await page.locator("[data-action='confirm-delete-item']").click();
  await page.getByRole("heading", { name: "Sentinel walk edited" }).waitFor({ state: "detached" });

  await page.getByRole("tab", { name: "Board" }).click();
  await page.locator("[data-board]").waitFor();
  await page.screenshot({ path: "/tmp/daybook-phone-board.png" });
  await page.locator('[data-column][data-day="2026-12-06"]').evaluate((el) => el.scrollIntoView({ inline: "center", block: "nearest" }));
  await page.locator('article[data-item-id="sample-lunch"] [data-action="move-menu"]').click();
  await page.getByRole("button", { name: "Move up" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  const lunchOrder = await page.locator('[data-column][data-day="2026-12-06"] article[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.itemId));
  if (lunchOrder[0] !== "sample-lunch") throw new Error(`move up failed: ${lunchOrder.join(",")}`);

  await page.locator("[data-board-scroll]").evaluate((el) => { el.scrollLeft = 0; });
  const flightBox = await page.locator('article[data-item-id="sample-flight"]').boundingBox();
  await drag(page, page.locator('article[data-item-id="sample-hotel"]'), flightBox.x + flightBox.width / 2, flightBox.y + 8);
  const dayOne = await page.locator('[data-column][data-day="2026-12-05"] article[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.itemId));
  if (dayOne[0] !== "sample-hotel") throw new Error(`within-day drag failed: ${dayOne.join(",")}`);

  await dragToColumn(
    page,
    page.locator('article[data-item-id="sample-hotel"]'),
    page.locator('[data-column][data-day="2026-12-06"]'),
    { requireScroll: true },
  );
  if (await columnOf(page, "sample-hotel") !== "2026-12-06") {
    throw new Error(`hotel did not move to 6 Dec, it is on ${await columnOf(page, "sample-hotel")}`);
  }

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
    await sleep(450);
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
  await page.locator("#trip-name").fill("Round trip marker");
  await page.locator("#trip-start").fill("2027-02-01");
  await page.locator("#trip-end").fill("2027-01-01");
  await page.locator("#trip-form button[type='submit']").click();
  await page.getByText("The end date is before the start date.").waitFor();
  await page.locator("#trip-end").fill("2027-02-03");
  await page.locator("#trip-form button[type='submit']").click();
  await page.getByRole("heading", { name: "Round trip marker" }).waitFor();

  await page.getByRole("button", { name: "Trips" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export backup" }).click(),
  ]);
  const backupPath = await download.path();
  const backup = JSON.parse(await readFile(backupPath, "utf8"));
  if (!backup.trips.some((trip) => trip.name === "Round trip marker")) throw new Error("export missed the marker trip");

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
  await page.locator("#trip-name").fill("LA test");
  await page.locator("#trip-start").fill("2027-01-14");
  await page.locator("#trip-end").fill("2027-01-16");
  await page.locator("#trip-form button[type='submit']").click();
  await page.getByText("Thu 14 Jan").waitFor();
  await page.getByText("Sat 16 Jan").waitFor();
  await page.getByText("Day 3").waitFor();
  if (await page.getByText("Day 4").count()) throw new Error("an extra day was generated");
  await page.locator('[data-day="2027-01-16"] [data-action="add-item"]').click();
  await page.locator("#item-title").fill("Parked later");
  await page.locator("#item-form button[type='submit']").click();
  await page.getByText("Parked later").waitFor();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Edit trip" }).click();
  await page.locator("#trip-name").fill("LA test renamed");
  await page.locator("#trip-end").fill("2027-01-14");
  await page.locator("#trip-form button[type='submit']").click();
  await page.getByRole("heading", { name: "LA test renamed" }).waitFor();
  await page.locator('[data-day="ideas"]').getByText("Parked later").waitFor();
  if (await page.locator('[data-day="2027-01-16"]').count()) throw new Error("shrunk day is still shown");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Delete trip" }).click();
  await page.locator("[data-action='confirm-delete-trip']").click();
  await page.getByRole("heading", { name: "Trips" }).waitFor();

  await page.getByRole("button", { name: /Sample trip \(example data\)/ }).click();
  await page.locator('[data-day="2026-12-05"] [data-action="add-item"]').click();
  await page.locator("#item-title").fill("Offline note");
  await page.locator("#item-form button[type='submit']").click();
  await page.getByText("Offline note").waitFor();
  await page.context().setOffline(true);
  await page.reload();
  await page.getByText("Offline note").waitFor();
  if (await page.locator("[data-net]").getAttribute("data-online") !== "0") throw new Error("offline indicator did not flip");
  await page.getByRole("button", { name: "Trips" }).click();
  await page.getByText("Sample trip (example data)").waitFor();
  await page.reload();
  await page.getByText("Sample trip (example data)").waitFor();
  await page.context().setOffline(false);
}

async function runTablet(page) {
  await waitForApp(page);
  await page.getByRole("button", { name: /Sample trip \(example data\)/ }).click();
  await page.locator('[data-today="1"] .day-toggle').click();
  await page.getByText("5 Gallery Lane, Sample City").waitFor();
  await page.screenshot({ path: "/tmp/daybook-ipad-overview.png" });
  await page.getByRole("tab", { name: "Board" }).click();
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
}

async function main() {
  checkDates();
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
    await phonePage.getByRole("heading", { name: "Trips" }).waitFor();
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
