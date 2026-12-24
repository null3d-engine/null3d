# D-486: One call saves a game's progress

Status: decided. Built for browsers over IndexedDB and for native apps over files: `openStore` from `@null3d/engine/store`.

Summary: `openStore(name)` keeps named text and bytes after the page closes, up to 4 MB a value and 20 MB in all. A failed read is an error and never an empty store, so a game does not save a new start over a player's progress. Browsers and native apps get the same names, limits and errors.

## Question

Games must keep progress, in a browser and in a native app. A sketch usually runs in a worker, which has no `localStorage`, and a native app has none of the browser's stores. Which call does the engine offer?

## Rule

- The same game code runs in both places, with the same limits, names and errors.
- A player never loses progress through a failure that the engine could report.
- A page that saves nothing downloads nothing for it.

## Data

Measured in Chrome 156 on a Mac, by the reviewer of the design:

| Question | Answer |
| --- | --- |
| Durability of a transaction that names none | `default`. With it, a browser may report success before the data is on the disk |
| Saving 100 KB | 0.34 ms with `strict` durability and 0.37 ms without, so the safe way costs nothing that shows |
| Text with half a character pair | IndexedDB keeps it, and a file in UTF-8 cannot |
| `navigator.storage.persist` in a worker | It does not exist |

Android backs up at most 25 MB of an app's data, and stops the whole backup above that. All stores together therefore keep at most 20 MB, which leaves room for the app's other files.

## Look

Nothing is drawn.

## Decision

- **An entry point of its own**, as the cache's IndexedDB store has ([D-407](D-407-host-cache-store.md)).
- **Text and bytes only.** A game turns objects into text itself, so it decides what an old save looks like to a new version.
- **Every failure rejects.** `undefined` means only that nothing was saved. The cache of derived data does the opposite, because it can make its data again. So the store shares no code with it.
- **Success means stored.** The browser's store asks for strict durability and waits for the transaction to complete.
- **The newest value wins.** While a write of a name runs, newer values wait, and then only the newest is written. A smaller value before it waits too, and is saved if the newest is refused for want of room. So a refused save never takes a good one with it.
- **One strict rule for names**, since a native app keeps each value in a file.
- **No request for lasting storage.** Firefox asks the player a question then, and only the game knows when that fits. The guide shows the call.

Rejected:

- `localStorage`: a worker does not have it, and it blocks the thread.
- The origin private file system: the calls that flush a file work only in a worker, so the page would need other code. The store would also need a format of its own for names, sizes and broken writes.
- A store that keeps objects: the app would need the browser's rules for copying objects.

## Consequences

- `packages/engine/src/store/store.ts` holds the names, the limits and the order. `store-db.ts` is what a place that keeps values must offer, and `indexed-db.ts` is the browser's.
- `tests/pages/lib/store-cases.ts` is one list of cases that every such place must pass.
- Two games on one web address share stores of the same name. The guide says so.
- Error codes E1601 to E1605.

## In a native app

The app keeps each value in a file of its own, behind the same `StoreDb` interface. The other choice was one SQLite database. It brings order and whole writes too, but the app would link a library for a handful of small values. A file with a checksum, a second file and a rename give the same promise with less code.

- One writer for the whole process, and not one for each scene. A player can close a game and open it again at once, and the new scene must read what the old one saved.
- A write never depends on the close of a scene. The close waits for it by the clock of [D-490](D-490-one-clock-for-a-close.md). A write that takes longer goes on while the process lives. If the process ends first, the old value stays whole.
- The rename of the new file over the old one is the point of no return. A failure before it keeps the old value. A failure to record the folder after the rename or after a delete rejects the call with `E1602`. The new value may already be in place, or the old one already gone. A game reads the name again before it decides what to save next.
- The 20 MB for all stores together keep the app under the 25 MB of Android's backup. All stores of one process share that total: each process counts the value files it finds at its first save, and then its own writes. A native app here runs one process.
- The library holds backup rules that cover the saved games and nothing else, and the app's own manifest names them. A library that set them by itself would take the backup away from the other files of an app that already exists.
- `allowBackup="false"` does not stop every copy. From Android 12 on, some makers' phones still copy an app's files when the player moves to a new phone.
