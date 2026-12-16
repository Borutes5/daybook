# Daybook

A small travel itinerary for Denn, Mitch, Mika, and Maxine. It is a static site: open it in Safari, add it to the iPhone home screen, and edit the plan when something changes. There is no build step and no account.

Daybook replaces a cluttered itinerary app and the old OneNote lists. The overview is one row per date. The board is one column per day when you want to move things around.

## Use it

Serve the folder over HTTP. The service worker does not install from `file://`.

```bash
python3 -m http.server 8080
```

Open `http://127.0.0.1:8080` on the phone, or host the folder on GitHub Pages. A project site such as `https://borutes5.github.io/daybook/` works: styles, scripts, icons, the manifest `start_url` and `scope`, and the service worker are all relative, with no absolute `/` paths.

On iPhone: Safari → Share → Add to Home Screen. The name is Daybook, the icon is the pine notebook, and the app opens full screen. The same files work on iPad.

Text fields (trip name, item title, place, address, map link, booking ref, notes, day place) are `contenteditable="plaintext-only"` blocks, not `<input>` or `<textarea>`. iOS Safari attaches AutoFill Contact and contact QuickType to real text inputs, and it ignores `autocomplete="off"` when the label says Name, Place, Address, or Location. Renaming those inputs to `db-f1` in v0.6.0 did not stop it. There is no `<form>`, and the fields have no `name` attribute. Only the field label text is split with a zero-width joiner, so it still reads as Name or Location. Buttons and sheet titles are ordinary text, with their spaces left intact. Return on a single-line field still saves. Dates and times stay native inputs. The keyboard's previous / next / done bar cannot be removed. Dictionary suggestions can still appear. On iPhone, AutoFill Contact is gone.

The header shows `v0.8` and `Synced`, `Syncing...`, `Offline - changes will sync`, or `Signed out`.

### Trips

A trip has a name, a start date, and an end date. Daybook builds one day per date, up to 92 days. Shorten a trip and any item that no longer has a day moves to Ideas. Delete a trip to remove its items. Signed in, that removal is for the whole household. On this device only, it stays on this phone.

The trip named **Sample trip (example data)** is fake. It is there so the screens are not empty. Delete it when you add a real trip. It does not come back unless you clear the site data or import a backup that still contains it.

### Overview and board

Overview is the default. A row looks like `Sat 19 Dec` with `Day 1` beside it, and lists each item as a time and a title. The time column stays reserved when an item has no time, so the titles line up. If that day has a place, it sits on the next line in grey. Open the day and tap that line, or Edit location, to change it. Tap the date to open the notes, booking ref, and map buttons. Tap the date again to close it. The open day has a green edge and a slightly different card colour, and its heading sticks under the app header while you scroll, inside the rounded edge. Today, while closed, keeps the Today pill and a bar along the left, on the usual card colour. An open day that is also today keeps the pill and uses the open-day edge, without the left bar. Opening a trip while today falls inside its dates expands today and scrolls that day to sit just under the top bar. Opening or closing a day still keeps that day under the top bar. Outside the trip dates, the list opens at the top. A long-press on a day or an item row does not select the text. Notes inside an open day still do.

Board is one column per day, plus **Ideas / Parking lot** for items with no day. The board starts locked, so a long-press or a sideways swipe does not pick up a card. A tap still opens the item. Tap **Arrange**, then hold a card to drag it. Tap **Done** when finished. The (i) button explains that. Undo is on the message right after a move, and the latest move can also be undone from More.

**Arrange** unlocks dragging. The button then reads **Done**, the cards pick up a highlight, and the banner says `Arranging - hold a card to drag`. Hold a card still for about half a second. It lifts, and you can drop it on any day or on Ideas, including between other cards. Holding near the left or right edge scrolls the board. Holding near the top or bottom of a column scrolls that column. The page itself does not scroll while a card is lifted. If your finger moves before the hold finishes, the board scrolls and the card stays put. **Done**, leaving the board, or leaving the trip locks it again. To move an item without dragging, open it and change the day.

After a drop, a toast stays for about six seconds: `Moved <title> to <day> · Undo`. Undo puts that card back on the same day, in the same order. Deleting a card shows the same kind of Undo. It puts the card back on that day, in the same position, and the restore is saved with the other recent changes.

The column heading is the date and day number, then that day's place on its own line (`Add location` when it is empty). Tap the date or that line to set or clear it. The share icon copies the day. A place can be about 80 characters. A new trip with nothing on it shows a short tip under the title until the first item is added. An empty day says to tap + .

### Recent changes

**More → Recent changes** lists the last 50 adds, edits, deletes, moves, and day-place edits. The sheet shows the latest 15, then **Show all**. A line looks like `Mitch edited King Crab Safari · 5 min ago` or `Mitch moved Reine from Sun 20 to Mon 21 · 5 min ago`. Your own changes are not marked as new. Someone else's changes since you last opened More show a dot on More and a count on the trip. Opening More, or **Mark all seen**, clears them on this phone only. **Done** at the top of More closes it. The list is included in Export backup and is still there after a reload.

### Items

Title is required. Time, end time, category, place, address, map link, booking ref, and notes are optional. Categories are Flight, Hotel, Activity, Food, Transport, and Note. A new item with a time is inserted in time order. After that, dragging or Move decides the order; editing the title does not reshuffle the day.

Apple Maps and Google Maps show when an item has a place or a map link, except on flights. A map link you paste is kept as Saved map. Those buttons need a network when you tap them. The rest of the app does not.

### Backup and OneNote

Export backup downloads all trips, day places, and recent changes as JSON. Import backup replaces what is on this device. Signed in, it asks before it replaces the household trips for everyone. Copy day as text and Copy trip as text put a plain-text list on the clipboard for OneNote or a message. A day's place is included in that text when it has one.

Dates in the app are the phone’s local calendar dates.

## How data is stored

The screens never import Firebase. `js/app.js` calls a storage adapter:

| Method | Role |
| --- | --- |
| `load()` | Return the whole household state. |
| `save(state)` | Persist that state after every change. The cloud adapter writes only the trips, items, and changes that differ, in batches. |
| `subscribe(listener)` | Call the listener when data changes somewhere else. Return an unsubscribe function. |
| `onSync(listener)` | Optional. Report `synced`, `syncing`, `offline`, or `signed-out`, plus the Google account. |
| `signIn()` | Optional. Firebase only. |
| `signOut()` | Optional. Firebase only. |

`load()` may reject with `error.code === "auth-required"` (nobody is signed in) or `"not-allowed"` (Firestore returned permission-denied). The local adapter never does that. There is no email list in this repository.

State shape:

```js
{
  schemaVersion: 1,
  seeded: true,
  trips: [{
    id, name, startDate, endDate, // YYYY-MM-DD
    dayLocations, // { "YYYY-MM-DD": "text" }, each text up to 80 characters
    sample, createdAt, updatedAt
  }],
  items: [{
    id, tripId,
    day,          // YYYY-MM-DD or null (Ideas)
    time, endTime, // "HH:MM" or ""
    title, category, // flight | hotel | activity | food | transport | note
    place, address, mapLink, bookingRef, notes,
    sortIndex, createdAt, updatedAt
  }],
  changeLog: [{
    id, at,       // timestamp in ms
    title,        // item title
    fromDay, toDay, // YYYY-MM-DD or null (Ideas)
    action,       // moved | edited | added | deleted
    itemId,
    byName,       // first name, or "" on this device only
    positionsBefore, positionsAfter // moved only: [{ id, day, sortIndex }]
  }]
}
```

`js/storage.js` exports `createLocalAdapter()` and `normalize()`. The local adapter writes one record: IndexedDB database `daybook`, object store `kv`, key `state`. If IndexedDB cannot open, it uses `localStorage` key `daybook-state-v1`. `subscribe()` does nothing, because only this device writes the data.

Pass state through `normalize()` before rendering it and before saving it. That keeps a bad record from breaking the screens. A missing `changeLog` becomes `[]`, and a missing `dayLocations` becomes `{}`. A missing `byName` becomes `""`. Dates that are not `YYYY-MM-DD`, and blank places, are dropped. The log keeps the latest 50 entries.

## Household sync

Opening the site offers **Sign in with Google** or **Use on this device only**. This device only is the v0.2 IndexedDB copy. Export and Import work in both modes.

Signed in, Daybook reads and writes Cloud Firestore. Each record is its own document so two people can edit different items at the same time:

| Path | Document |
| --- | --- |
| `households/reyes/trips/{tripId}` | Trip fields, including `dayLocations`. |
| `households/reyes/items/{itemId}` | One itinerary item. |
| `households/reyes/changes/{changeId}` | One recent-change entry, including `byName`. |

A move updates every item whose day or order changed in one batched write. Listeners are `onSnapshot`. The cache is `persistentLocalCache` in single-tab mode, so the last synced plan opens with no network, edits queue, and they upload when the phone is online again. Multi-tab persistence is not used: it is unreliable in the iOS home-screen web app.

The public client config is `js/firebase-config.js` (`daybook-reyes`, household `reyes`). It is not a secret. Who may read or write is only the Firestore rules, which live in the Firebase console and are not in this repo. Paste this, and replace the four example addresses with the household Gmail accounts. Do not commit those addresses.

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isFamily() {
      return request.auth != null
        && request.auth.token.email_verified == true
        && request.auth.token.email in [
          "person-1@example.com",
          "person-2@example.com",
          "person-3@example.com",
          "person-4@example.com"
        ];
    }
    match /households/reyes/{document=**} {
      allow read, write: if isFamily();
    }
  }
}
```

A Google account that fails those rules sees "This Google account isn't on the Daybook household list" and can sign out. The app does not keep its own copy of the allowlist.

After sign-in, if the household has no trips and this phone has real (non-sample) trips, Daybook asks "Upload this phone's trips to the household?" Saying no keeps the cloud empty and leaves the phone copy in place. If the cloud already has trips, those are what you see. The phone copy is not merged and not deleted. Import while signed in asks "Replace household trips for everyone?" before it overwrites the shared plan.

### Sign in on iPhone

Sign-in uses `signInWithPopup` with `browserPopupRedirectResolver`, and the session is stored in IndexedDB (`indexedDBLocalPersistence`, then `browserLocalPersistence`). A redirect through `daybook-reyes.firebaseapp.com` is not used. Safari partitions storage for that other domain, so a redirect back to `borutes5.github.io` cannot see the result.

In Safari itself, the Google window is the reliable path. If the window is blocked or closed, Daybook asks you to allow pop-ups and try again.

The home-screen icon is a separate app with its own storage. iOS often opens the Google account chooser in Safari, and that window cannot hand the result back to the icon. If the icon stays signed out, open `https://borutes5.github.io/daybook/` in Safari and sign in there. Use the icon only after a sign-in that finishes inside it. Adding the icon does not copy the Firebase session out of Safari, because that session is not a cookie.

**More** shows "Signed in as <name>" and Sign out. Sign out asks first. Cancel leaves you signed in. The name on a change is the Google display name's first word, or the part of the email before `@`.

## Offline shell

`sw.js` caches the app shell (`daybook-v0.8`), including the vendored Firebase scripts in `vendor/firebase/`. After the first online open, Daybook loads with no network. Opening the app, or bringing it back to the front, checks for a published build and reloads onto it. It waits if an edit sheet is open. Signed in, the header says `Synced` only after each of trips, items, and changes has a server snapshot with no pending writes. An empty collection counts. Offline, it says `Offline - changes will sync`. **More → Sync details** lists each listener.

When you change HTML, CSS, or JS, change the `CACHE` name in `sw.js` or the phone can keep the previous shell. GitHub Pages caches `sw.js` for about ten minutes. Daybook revalidates that file when it is opened so a new build is not stuck behind that cache.

## Icons

`icons/` and `favicon.ico` are already generated. `python3 scripts/make-icons.py` redraws them.

## Limits

- On this device only, trips stay on this phone until you export a backup or upload them after signing in.
- The form rejects trips longer than 92 days. A backup can still contain a longer trip; past 400 days the days are not drawn.
- Map links are ordinary web addresses. The app drops anything that is not `http` or `https`.
- The local mode has no account. The shared mode is the household Google allowlist in the Firebase console, and nothing else.
