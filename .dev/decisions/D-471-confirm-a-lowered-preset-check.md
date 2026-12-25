# D-471: A lowered preset check is confirmed before it is reused

Status: replaced by [D-489](D-489-calibration-at-first-run.md), with the check and its store. As decided and built before that: [D-17](D-17-stored-preset-check.md) stores each sketch's preset check result for a week. A result that held its preset applies at once. A result that lowered the preset applies only after a second start measures the same lowering; until then, the next start checks the preset again. A stored record without that confirmation is ignored, so a browser measures once more after the update. [D-472](D-472-preset-check-trials-and-shadows.md) keeps the second-start confirmation, and reverses this record's rejection of a persisted HUD choice: the visitor's pick is now stamped per sketch, and a start runs it without a check. Task: the Creek preset report. The rule does not cover the calibration of a first run, whose first result holds ([D-489](D-489-calibration-at-first-run.md)).

Summary: A single slow or loaded preset check can lower a capable desktop and keep it lower for a week. On a MacBook Pro M5 Max, Creek's check read High at 45.6 frames per second while a second Creek tab drew, then Medium at 25.3, and stored Low. A lowering now needs a second start to measure the same result before any start reuses it.

## Question

On a fast desktop, Creek started at Medium even though the engine's desktop preset is High and the machine draws it at 100 frames per second or more. Which part of the stored check turned one slow measurement into a week-long result, and how should the store treat it?

## Rule

A stored result may lower the preset for a later start only when the start that measured it and a second start measured the same lowering. A result that held the start preset is safe at once, because no start runs lower than the preset that the device hints. A first lowering is a hint: the next start checks the preset itself. [D-17](D-17-stored-preset-check.md)'s week and conditions stay for a confirmed result, and [D-392](D-392-check-fast-exit-and-governor-target.md)'s rounds of a check that never ended stay, confirmed the same way.

## Data

How the data was produced: the examples page on the development server at `http://localhost:5173/examples/?demo=creek`, on a MacBook Pro M5 Max with 32 GB of memory, a 1440 CSS pixel screen at a pixel ratio of 1, and an Apple metal-3 GPU on WebGPU. Orca's embedded browser reported Chrome 156 (Electron 45.4.1). The page read the engine's own figures from `window.__null3dEngine` with the `?bench` switch: `engine.mode.preset`, `engine.mode.presetCheck`, `engine.mode.crashedStarts` and `engine.report`. The check's rules were 60 frames per second, a 90% hold share, a 250 ms grace and a 500 ms window.

The tier was not the cause. The engine ran core WebGPU, `crashedStarts` read 0, the main pointer was fine, the smaller screen edge read 1440 and the device reported 32 GB. No start was capped.

| Start | Other Creek tabs drawing | Check rounds (presented / completed fps) | Preset after the check |
| --- | --- | --- | --- |
| Normal start, stored result reused | None | None; the start took the stored High result | High |
| `?check=fresh`, one tab | None | High 100.6 / 99.7, target held at 60 | High |
| `?check=fresh`, two tabs | One | High 45.6 / 45.5, Medium 25.3 / 25.2, Low 76 / 76.9 | Low |

The checker lowers at 90% of 60, which is 54 frames per second. The High round in the two-tab run missed by 1.5 frames a second, and the Medium round then read 25.3 while the other tab drew. The Low round read 76, faster than either, so the load was not steady. The same shape appeared in the stored checks on the machine. Brave Profile 1 held a Creek result measured on the day of this record: High 56 / 53.6, which missed 54 by 0.4 frames a second; Medium 5.2 / 5.8, far below a quarter of the target; and Low 27.7 / 27.6. The page stored that result as the preset that the next start would take. Chrome's earlier Creek result read High 59.2 / 58.4 and held, and Orca's result read High 130.5 / 131.6 and held. So the same machine and scene can read 5 to 130 frames per second at the same presets, depending on what else draws.

`page/check-store.ts` stored every result for `STORED_CHECK_MS`, a week, including a result that lowered the preset. Any later start with the same facts took that result and skipped the check. Nothing measured the preset again, so one loaded start held the device lower until the week ended.

## Look

The options look the same during play. Until a second start confirms a lowering, a start shows the preset that the device hints and may lower it during play, as the check already does. After the confirmation, a start runs the lower preset from its setup, as before. No option changes the scene's picture beyond the preset that the engine runs.

## Decision

Confirm a lowering with a second start, as the rule says.

- `CheckStore.save` marks a result as confirmed when it held the start preset. A result that lowered the preset is confirmed when a matching stored record from an earlier start leaves the engine at the same preset. The comparison reads the record that the start found when it began, so a check that lowers the preset more than once still confirms its final preset. A start's own later save cannot confirm its own lowering: each start carries a run token, and a prior record must predate the current start. Two tabs that measure at the same time do not confirm each other.
- `CheckStore.read` returns only a confirmed result. An unconfirmed lowering stays in storage and is replaced by the result of the next check.
- A stored record now has `runId` and `confirmed`. A record from an earlier build has neither, so it is ignored and the browser measures once more. That clears a result that a single transient measurement stored.
- Rejected: store only checks that held their preset. A slow tablet would measure every preset again on every visit, the cost that [D-17](D-17-stored-preset-check.md) and [D-392](D-392-check-fast-exit-and-governor-target.md) removed.
- Rejected: re-check a heavier preset after the scene settles. It raises the preset in front of the viewer, adds GPU work on devices that genuinely hold a lower preset, and needs a new schedule in the check. The next start's check gives the same recovery without a new path through the engine.
- Rejected then, and approved by [D-472](D-472-preset-check-trials-and-shadows.md) now: store an explicit HUD choice as the way to return to High. It still needs the viewer to act, and it is not a cure for a transient measurement; the earlier rejection was right about that. The visitor's choice is now part of the preset policy in its own right, because a deliberate pick must survive the next start, and the check must not override it.
- Rejected: keep the week-long lowering. The data above shows that one loaded start can miss by a fraction of a frame and then read a quarter of the target, so the stored value is not a measurement of the device alone.

## Consequences

- `page/check-store.ts`: `StoredCheck.runId` and `StoredCheck.confirmed`; `matchingStored`, which finds a record whether or not it is confirmed; `reusableCheck` and `CheckStore.read`, which take only a confirmed record; `CheckStore.save`, which confirms a held result at once and a lowering only against an earlier start's matching result.
- `page/engine.ts` needs no change: an unconfirmed result is undefined to `read`, so the start checks its preset and saves the result as before.
- Tests: `page/check-store.test.ts` covers a held result, a first lowering that is measured again, the same start's own save, a second matching start, a second start that holds or lowers elsewhere, a start that lowers High to Medium to Low over two starts, and a record from an earlier build.
- Docs: [Quality presets](../../docs/concepts/quality-presets.md#after-the-calibration) says that a lowering applies after a second start and that the first lowering starts a new check.
- Phones start Low and run no check, so their preset is unchanged. Tablets keep the Medium ceiling and gain one extra check after a first lowering, then reuse the confirmed one for the week. WebGL2 and WebGPU's compatibility mode keep their Medium ceiling, and Ultra is still chosen only when the page or the switch asks for it.
