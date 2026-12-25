---
id: api/store
title: Saved games
summary: "openStore from @null3d/engine/store: saves a game's progress as text or bytes, with its limits, its errors and when a browser deletes it."
---

# Saved games

`openStore` keeps small named values after the page closes, such as a game's progress, its settings and its best scores. It works in the sketch, in a worker of your own and on the page. It comes from `@null3d/engine/store`, so a page that saves nothing downloads none of it.

```ts
import { openStore } from '@null3d/engine/store';

const store = await openStore('my-game');
const saved = await store.get('progress');
const progress = typeof saved === 'string' ? JSON.parse(saved) : { level: 1, coins: 0 };

progress.level++;
await store.set('progress', JSON.stringify(progress));
```

| Call | What it does |
| --- | --- |
| `openStore(name)` | Opens a store, and makes it at the first use |
| `store.get(name)` | Gives the value: text as a string, bytes as a `Uint8Array`. `undefined` means that nothing was saved under the name |
| `store.set(name, value)` | Saves text or bytes in place of the value before. It copies the value at the call |
| `store.delete(name)` | Deletes the value |
| `store.names()` | Lists the names that hold a value, sorted |

The code is in [store.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/store/store.ts) and [indexed-db.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/store/indexed-db.ts).

## When to save

Save when something changes: at the end of a level, or after a purchase. Do not wait until the player leaves. A player can close the tab or swipe the app away, and the game may then get no more time to run.

`set` ends once the value is stored for good. Show "saved" only after that. A game can call `set` often. While one write of a name runs, only the newest of the later values waits, so the store skips the values between.

Keep what belongs together in one value. Writes of one name keep their order. A `get` waits for the writes before it, and may also find the value of a `set` that was called after it. Two names can end in any order. If the game stops between them, one is new and the other is old.

A read, a change and a write are three steps. If two tabs, or the sketch and a worker, do this at the same moment, one change is lost. Let one place in the game do the saving.

## When a save or a load fails

Every call rejects when it fails. A failed read never looks like an empty store, so a game can tell "new player" from "cannot read the save":

```ts
try {
  const saved = await store.get('progress');
  startGame(typeof saved === 'string' ? JSON.parse(saved) : newProgress());
} catch {
  showMessage('Your progress cannot be loaded now.');
}
```

Do not start a new game and save it after a failed read. That would replace progress that may still be there. After a failed `set`, the store holds the value of the last `set` that worked.

| Code | Cause |
| --- | --- |
| [E1601](../errors/E1601.md) | A name that a store cannot have, or a value that is neither whole text nor bytes |
| [E1602](../errors/E1602.md) | The browser refused its storage, or failed at a read or a write |
| [E1603](../errors/E1603.md) | The value that the store holds is damaged |
| [E1604](../errors/E1604.md) | The value is over a limit |
| [E1605](../errors/E1605.md) | The device has no room |

## Limits

- A name has 1 to 64 letters, digits, dots, dashes and underscores. This holds for stores and for values. Capital and small letters differ.
- One value takes at most 4 MB. Text counts as its bytes in UTF-8.
- All stores of a web address together keep at most 20 MB.
- Two games on one web address share their stores, such as two projects of one GitHub Pages user. Give each game's store a name of its own.

## When a browser deletes saved games

A browser keeps the store on the player's device, and nobody else can restore it.

- The player can delete it with the browser's site data. Private windows usually delete it at their end.
- When the device runs short of space, a browser deletes all data of the web address that was used longest ago.
- Safari deletes it after seven days of browsing in which the player did not use the page. A game on the Home Screen counts only the days on which the player uses it.

A page can ask the browser to keep the data when space runs short. Call `navigator.storage.persist()` in the page's own script, because a worker does not have this call and a sketch usually runs in one. Firefox then asks the player. Chrome and Safari decide by themselves. The engine does not ask by itself.

For progress that must survive, also keep a copy on a server of yours.

## In a native app

The same calls work in a native app. The app keeps each value in a file of its own in a private folder, where it stays until the player deletes the app or its data. All stores of the app together keep at most 20 MB in each process that runs the app. If a rejected `set()` or `delete()` came after the file changed, the new value may already be there or the old one gone. Read the name with `get()` again before deciding what to save next.

Android can copy these files to the player's cloud backup and to a new phone. Do not keep a login token or a password in a store, because they travel with them. `android:allowBackup="false"` in the app's manifest stops the copy to the cloud. From Android 12 on, some phones still copy the files when the player moves to a new one. An app with backup rules of its own includes the folder with `<include domain="file" path="null3d-store" />` in cloud backup and in device transfer.

## Related pages

- [Assets](assets.md#caching): the cache for data that the game can make again.
- [API reference: saved games](reference/store.md): every type and its fields.
- [Offline play](../guides/offline-play.md): the files that let a game run with no network.
