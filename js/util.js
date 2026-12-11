/**
 * Dates are local calendar dates. Never slice toISOString(), which is UTC
 * and can shift a Singapore evening onto the next day.
 */

export const APP_VERSION = "0.7.0";
export const MAX_TRIP_DAYS = 92;
export const MAX_RENDER_DAYS = 400;

export const CATEGORIES = [
  { id: "flight", label: "Flight" },
  { id: "hotel", label: "Hotel" },
  { id: "activity", label: "Activity" },
  { id: "food", label: "Food" },
  { id: "transport", label: "Transport" },
  { id: "note", label: "Note" },
];

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function categoryById(id) {
  return CATEGORIES.find((category) => category.id === id) || CATEGORIES[5];
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function parseISODate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!match) return new Date(NaN);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return new Date(NaN);
  }
  return date;
}

export function isDate(value) {
  return !Number.isNaN(parseISODate(value).getTime());
}

export function formatISODate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function todayISO(now = new Date()) {
  return formatISODate(now);
}

export function inclusiveDays(startISO, endISO) {
  if (!isDate(startISO) || !isDate(endISO) || endISO < startISO) return 0;
  return Math.round((parseISODate(endISO) - parseISODate(startISO)) / 86400000) + 1;
}

export function eachDay(startISO, endISO) {
  const days = [];
  const total = inclusiveDays(startISO, endISO);
  if (!total) return days;
  const cursor = parseISODate(startISO);
  const count = Math.min(total, MAX_RENDER_DAYS);
  for (let i = 0; i < count; i += 1) {
    days.push(formatISODate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

export function formatDayHeading(iso) {
  const date = parseISODate(iso);
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

export function shortDayLabel(iso) {
  if (!iso) return "Ideas";
  const date = parseISODate(iso);
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()}`;
}

export function formatRelativeTime(at, now = Date.now()) {
  const delta = Math.max(0, Number(now) - Number(at));
  const minutes = Math.floor(delta / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hr ago" : `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** Recent-changes line, e.g. `Mitch edited King Crab Safari · 5 min ago`. */
export function formatChangeLine(entry, now = Date.now()) {
  const name = String(entry.byName || "").trim();
  const rel = formatRelativeTime(entry.at, now);
  if (entry.action === "moved") {
    const verb = name ? `${name} moved` : "Moved";
    return `${verb} ${entry.title} from ${shortDayLabel(entry.fromDay)} to ${shortDayLabel(entry.toDay)} · ${rel}`;
  }
  const verb = entry.action === "added" ? "added" : entry.action === "deleted" ? "deleted" : "edited";
  const lead = name ? `${name} ${verb}` : `${verb.charAt(0).toUpperCase()}${verb.slice(1)}`;
  return `${lead} ${entry.title} · ${rel}`;
}

/** Local time like `1:22 PM`, for the recent-changes list. */
export function formatClock(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const suffix = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return `${hours}:${minutes} ${suffix}`;
}

export function formatLongDate(iso) {
  const date = parseISODate(iso);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

export function formatRange(startISO, endISO) {
  return `${formatLongDate(startISO)} \u2013 ${formatLongDate(endISO)}`;
}

export function dayNumber(startISO, iso) {
  return Math.round((parseISODate(iso) - parseISODate(startISO)) / 86400000) + 1;
}

export function normalizeTime(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || "").trim());
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return "";
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

export function formatTimeSpan(item) {
  if (item.time && item.endTime) return `${item.time}\u2013${item.endTime}`;
  return item.time || item.endTime || "";
}

/** A day inside the trip, or null for the Ideas / Parking lot bucket. */
export function bucketDay(trip, day) {
  if (!isDate(day)) return null;
  if (day < trip.startDate || day > trip.endDate) return null;
  return day;
}

export function itemsOnDay(trip, items, day) {
  const want = day || null;
  return items
    .filter((item) => item.tripId === trip.id && bucketDay(trip, item.day) === want)
    .sort((a, b) => a.sortIndex - b.sortIndex || a.createdAt - b.createdAt);
}

export function sortedTrips(trips) {
  return trips.slice().sort((a, b) => {
    if (Boolean(a.sample) !== Boolean(b.sample)) return a.sample ? 1 : -1;
    return a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name);
  });
}

export function tripIncludesToday(trip, today = todayISO()) {
  return today >= trip.startDate && today <= trip.endDate;
}

export function sanitizeUrl(value) {
  let text = String(value || "").trim();
  if (!text) return "";
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    return "";
  }
  return "";
}

export function mapLinks(item) {
  if (item?.category === "flight") return [];
  const saved = sanitizeUrl(item?.mapLink);
  const query = String(item?.place || "").trim();
  if (!saved && !query) return [];
  const links = [];
  if (saved) links.push({ label: "Saved map", href: saved });
  if (query) {
    const encoded = encodeURIComponent(query);
    links.push({ label: "Apple Maps", href: `https://maps.apple.com/?q=${encoded}` });
    links.push({
      label: "Google Maps",
      href: `https://www.google.com/maps/search/?api=1&query=${encoded}`,
    });
  }
  return links;
}

function itemBlock(item) {
  const time = formatTimeSpan(item);
  const head = [time, item.title, `[${categoryById(item.category).label}]`, item.bookingRef]
    .filter(Boolean)
    .join("  ");
  const lines = [head];
  if (item.place) lines.push(`  ${item.place}`);
  if (item.address && item.address !== item.place) lines.push(`  ${item.address}`);
  if (item.notes) {
    for (const line of String(item.notes).split(/\n/)) lines.push(`  ${line}`);
  }
  return lines;
}

export function dayToText(trip, items, day) {
  const list = itemsOnDay(trip, items, day);
  const heading = day
    ? `${formatDayHeading(day)} \u00b7 Day ${dayNumber(trip.startDate, day)}`
    : "Ideas";
  const lines = [heading];
  const location = day ? String(trip.dayLocations?.[day] || "").trim() : "";
  if (location) lines.push(location);
  if (!list.length) lines.push(day ? "(nothing planned)" : "(none)");
  else for (const item of list) lines.push(...itemBlock(item));
  return lines.join("\n");
}

export function tripToText(trip, items) {
  const lines = [trip.name, formatRange(trip.startDate, trip.endDate), ""];
  for (const day of eachDay(trip.startDate, trip.endDate)) {
    lines.push(dayToText(trip, items, day), "");
  }
  lines.push(dayToText(trip, items, null), "");
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

export function buildBackup(state) {
  return {
    app: "daybook",
    appVersion: APP_VERSION,
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    trips: state.trips,
    items: state.items,
    changeLog: Array.isArray(state.changeLog) ? state.changeLog : [],
  };
}

/** Day and sortIndex for every item on a trip, so a move can be undone exactly. */
export function itemPositions(items, tripId) {
  return items
    .filter((item) => item.tripId === tripId)
    .map((item) => ({
      id: item.id,
      day: item.day ?? null,
      sortIndex: item.sortIndex,
    }));
}

function samePosition(item, pos) {
  return (item.day ?? null) === (pos.day ?? null) && Number(item.sortIndex) === Number(pos.sortIndex);
}

/** A move can be undone when every card it touched is still where that move left it. */
export function moveIsUndoable(items, entry) {
  if (!entry || entry.action !== "moved" || !entry.itemId) return false;
  if (!Array.isArray(entry.positionsBefore) || !entry.positionsBefore.length) return false;
  if (!Array.isArray(entry.positionsAfter) || !entry.positionsAfter.length) return false;
  if (!items.some((item) => item.id === entry.itemId)) return false;
  const missingBefore = entry.positionsBefore.some((pos) => !items.some((item) => item.id === pos.id));
  if (missingBefore) return false;
  return entry.positionsAfter.every((pos) => {
    const item = items.find((candidate) => candidate.id === pos.id);
    return Boolean(item) && samePosition(item, pos);
  });
}

/** The newest move whose cards have not been rearranged since. */
export function latestUndoableChange(changes, items) {
  if (!Array.isArray(changes)) return null;
  for (let index = changes.length - 1; index >= 0; index -= 1) {
    if (moveIsUndoable(items, changes[index])) return changes[index];
  }
  return null;
}

/** Put every card in `positionsBefore` back, including sortIndex. Returns false if it cannot. */
export function undoMove(items, entry) {
  if (!moveIsUndoable(items, entry)) return false;
  for (const pos of entry.positionsBefore) {
    const item = items.find((candidate) => candidate.id === pos.id);
    item.day = pos.day ?? null;
    item.sortIndex = Number(pos.sortIndex);
  }
  return true;
}
