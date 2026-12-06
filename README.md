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

The header shows `v0.2` and whether the device is online.

### Trips

A trip has a name, a start date, and an end date. Daybook builds one day per date, up to 92 days. Shorten a trip and any item that no longer has a day moves to Ideas. Delete a trip to remove its items from this device.

The trip named **Sample trip (example data)** is fake. It is there so the screens are not empty. Delete it when you add a real trip. It does not come back unless you clear the site data or import a backup that still contains it.

### Overview and board

Overview is the default. A row looks like `Sat 19 Dec · Day 1` and lists each item as a time and a title. If that day has a place, it sits on the next line in grey. Tap the date to open the place, notes, booking ref, and map buttons. Tap the date again to close it. While a trip is in progress, today is highlighted and scrolled into view. A long-press on a day or an item row does not select the text. Notes inside an open day still do.

Board is one column per day, plus **Ideas / Parking lot** for items with no day. The board starts locked, so scrolling sideways does not pick up a card. A tap still opens the item. **Move** still works: Move up, Move down, or Move to day….

**Arrange** unlocks dragging. The button then reads **Done**, the cards pick up a highlight, and the banner says `Arranging - hold a card to drag`. Hold a card still for about half a second, then drag it, including onto another day. Holding near the left or right edge scrolls the board. If your finger moves before the hold finishes, the board scrolls and the card stays put. **Done**, leaving the board, or leaving the trip locks it again.

After a drag or Move to a day, a toast stays for about six seconds: `Moved <title> to <day> · Undo`. Undo puts that card back on the same day, in the same order.

The column heading shows that day's place, same as Overview. Tap the heading or **Place** to set or clear it. A place can be about 80 characters.

### Recent changes

**More → Recent changes** lists the last 50 adds, edits, deletes, and moves kept on this device. A move looks like `1:22 PM · Moved Reine: Tue 22 Dec -> Wed 23 Dec`. The newest move has **Undo** when that card is still where the move left it. The list is included in Export backup and is still there after a reload.

### Items

Title is required. Time, end time, category, place, address, map link, booking ref, and notes are optional. Categories are Flight, Hotel, Activity, Food, Transport, and Note. A new item with a time is inserted in time order. After that, dragging or Move decides the order; editing the title does not reshuffle the day.

Apple Maps and Google Maps open from the address or place. A map link you paste is kept as Saved map. Those buttons need a network when you tap them. The rest of the app does not.

### Backup and OneNote

Export backup downloads all trips, day places, and recent changes as JSON. Import backup replaces what is on this device. Copy day as text and Copy trip as text put a plain-text list on the clipboard for OneNote or a message. A day's place is included in that text when it has one.

Dates in the app are the phone’s local calendar dates.

## How data is stored

The screens never talk to IndexedDB, localStorage, or the network. `js/app.js` calls a storage adapter:

| Method | Role |
| --- | --- |
| `load()` | Return the whole household state. |
| `save(state)` | Persist that state after every change. |
| `subscribe(listener)` | Call the listener when data changes somewhere else. Return an unsubscribe function. |
| `signIn()` | Optional. Firebase only. |
| `signOut()` | Optional. Firebase only. |

`load()` may reject with `error.code === "auth-required"` (nobody is signed in) or `"not-allowed"` (the Google account is not one of the four household emails). The local adapter never does that. The sign-in screen is already in the UI for when a remote adapter throws those codes.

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
    positionsBefore, positionsAfter // moved only: [{ id, day, sortIndex }]
  }]
}
```

`js/storage.js` exports `createLocalAdapter()` and `normalize()`. The local adapter writes one record: IndexedDB database `daybook`, object store `kv`, key `state`. If IndexedDB cannot open, it uses `localStorage` key `daybook-state-v1`. `subscribe()` does nothing, because only this device writes the data.

Pass state through `normalize()` before rendering it and before saving it. That keeps a bad record from breaking the screens. A missing `changeLog` becomes `[]`, and a missing `dayLocations` becomes `{}`. Dates that are not `YYYY-MM-DD`, and blank places, are dropped. The log keeps the latest 50 entries.

## Add Firebase later

Do this yourself in the Firebase console. This repository does not create a project, an account, or any keys.

1. Create a Firebase project and a Firestore database. `asia-southeast1` is the Singapore region.
2. Enable Authentication → Google.
3. Register a web app and copy its config.
4. Put the four household Google emails in the config and in the security rules below. Replace every `person-*@example.com`. The rules are what actually keep other people out.
5. Add `js/config.js` (do not commit real keys) and a script tag before the module in `index.html`:

```html
<script src="js/config.js"></script>
```

```js
window.DAYBOOK_FIREBASE = {
  firebase: {
    apiKey: "YOUR_API_KEY",
    authDomain: "YOUR_PROJECT.firebaseapp.com",
    projectId: "YOUR_PROJECT",
    appId: "YOUR_APP_ID"
  },
  householdId: "home",
  allowedEmails: [
    "person-1@example.com",
    "person-2@example.com",
    "person-3@example.com",
    "person-4@example.com"
  ]
};
```

6. Add `js/firebase-adapter.js` that exports `createFirebaseAdapter(config)`. `js/app.js` already does this when `window.DAYBOOK_FIREBASE` is set:

```js
const remote = await import("./firebase-adapter.js");
return remote.createFirebaseAdapter(config);
```

No other screen should import Firebase. Vendor the Firebase scripts next to the app (so the service worker can cache them) or accept that the first online launch downloads them. Pinned CDN URLs are a network dependency; add every file you load to the `SHELL` list in `sw.js`.

7. Bump `CACHE` in `sw.js` so phones pick up the new shell.

Firestore security rules for a single household document:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function signedInHousehold() {
      return request.auth != null
        && request.auth.token.email in [
          "person-1@example.com",
          "person-2@example.com",
          "person-3@example.com",
          "person-4@example.com"
        ];
    }
    match /households/{householdId} {
      allow read, write: if signedInHousehold();
    }
  }
}
```

Adapter sketch (not shipped — it needs the Firebase SDK and the config above):

```js
import { initializeApp } from "firebase/app";
import {
  GoogleAuthProvider,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithRedirect,
  signOut,
} from "firebase/auth";
import {
  doc,
  getDoc,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  setDoc,
} from "firebase/firestore";
import { normalize } from "./storage.js";

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function createFirebaseAdapter(config) {
  const app = initializeApp(config.firebase);
  const auth = getAuth(app);
  const db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  const ref = doc(db, "households", config.householdId);
  const allowed = config.allowedEmails.map((email) => email.toLowerCase());

  function assertAllowed(user) {
    if (!user) throw fail("auth-required", "Sign in required");
    const email = (user.email || "").toLowerCase();
    if (!allowed.includes(email)) {
      throw fail("not-allowed", "This Daybook is only for the four household Google accounts.");
    }
  }

  async function currentUser() {
    await getRedirectResult(auth).catch(() => {});
    if (auth.currentUser) return auth.currentUser;
    return new Promise((resolve) => {
      const stop = onAuthStateChanged(auth, (user) => {
        stop();
        resolve(user);
      });
    });
  }

  return {
    kind: "firebase",
    async signIn() {
      // Redirect, not a popup: iOS standalone home-screen apps block popups.
      await signInWithRedirect(auth, new GoogleAuthProvider());
    },
    async signOut() {
      await signOut(auth);
    },
    async load() {
      const user = await currentUser();
      assertAllowed(user);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const initial = { schemaVersion: 1, seeded: true, trips: [], items: [] };
        await setDoc(ref, initial);
        return initial;
      }
      return normalize(snap.data());
    },
    async save(state) {
      const user = await currentUser();
      assertAllowed(user);
      await setDoc(ref, normalize({ ...state, schemaVersion: 1, seeded: true }));
    },
    subscribe(listener) {
      return onSnapshot(ref, (snap) => {
        if (snap.exists()) listener(normalize(snap.data()));
      });
    },
  };
}
```

`persistentLocalCache` is what lets Firestore answer from the phone after one successful online load. The client email check is only a courtesy; the security rules are the real lock. A household document stays far under Firestore’s 1MB limit.

## Offline shell

`sw.js` caches the app shell (`daybook-v0.2.0`). After the first online open, Daybook loads and edits with no network. The online/offline dot follows `navigator.onLine`.

When you change HTML, CSS, or JS, change the `CACHE` name in `sw.js` or the phone can keep the previous shell.

## Icons

`icons/` and `favicon.ico` are already generated. `python3 scripts/make-icons.py` redraws them.

## Limits

- Trips stay on this device until you export a backup or add the Firebase adapter.
- The form rejects trips longer than 92 days. A backup can still contain a longer trip; past 400 days the days are not drawn.
- Map links are ordinary web addresses. The app drops anything that is not `http` or `https`.
- There is no sharing, no accounts, and no analytics in the local app.
