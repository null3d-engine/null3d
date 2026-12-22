# D-491: A native app keeps its compiled shaders, behind a guard against bad drivers

Status: decided by the owner; built for Android and accepted by reading. The counted phone results on
final code head `34c4e1d92` are below; the earlier trial results are labelled trial only.

Summary: A native app keeps the shaders that the phone's driver compiled in one file and reads them in
its next start. In a trial, Creek's first picture came after 4 seconds instead of 9 to 10 on a Pixel 9,
and after 10 instead of 36 on a Huawei Nova 11 SE. A guard drops the file after a crash, a hang or a
lost GPU, and it ends the store after the second drop.

## Question

The driver compiles every shader again at each start of the app. May the app keep them, and who decides
whether the old ones are still good?

## Rule

- A start with a filled store must be clearly faster, and one that fills it at most 5 per cent slower
  than one without the store. That holds for the first picture and for the complete scene.
- A driver that fails on its own old code must not stop an app for good.
- The picture is the same with and without the store.

## Data

Creek in the native app at the Low preset, on rented phones. The Huawei drew at a third of the width and
height. Trial code.

| Measure | Without the store | With a filled store | Device |
| --- | --- | --- | --- |
| First picture | 9.2 to 10.4 s | 3.8 to 4.3 s | Pixel 9 |
| Complete scene | 18.6 to 21.5 s | 12.1 to 13.4 s | Pixel 9 |
| First picture | 35.5 and 36.1 s | 10.4 and 10.5 s | Huawei Nova 11 SE |
| Complete scene | 114.5 and 123.7 s | 57.7 and 59.8 s | Huawei Nova 11 SE |

Creek's 336 pieces take 6.1 MB on the Pixel 9 at Low and 7.8 MB at High, and 8.2 MB on the Huawei at Low.

With the real code, at a third of the size, the Pixel 9's file held 239 pieces and 5,756,400 bytes at Low,
296 pieces and 8,790,973 bytes at Medium, and 364 pieces and 10,461,135 bytes at High. The island scene
at Low held 329 pieces and 7,664,587 bytes. The two scenes together are 13.4 MB, below the 16 MB half
limit.

How the data was produced: starts of the live app in one session for each phone, with the store's state
set by a start option. With one byte changed in 114 of 337 pieces, Dawn refused each of them and compiled
it again. After a change in one shader, only its 4 pieces were compiled.

The phone measurements follow a heat rule: before each start the app's process ends and the phone rests
until its battery temperature returns and the system reports no heat limit. The log holds the battery
temperature, the heat state and the rest for each start. A session that reaches the heat limit ends, and
its pairs are listed and not counted.

## Trial phone checks, old build

These results are trial only. They ran the trial app files, built before commits 726b6b170 and
60188e522, at a third of the size unless the text says otherwise: the live app file, SHA-256
`8de1a493749d91014224b6580c6758fbdca9cbf2f90bf93d83e466b049b93283`; the faults app file, SHA-256
`f87528521f0203be12af79dd62806c1b7f26f8b297e9bc834d515a18a484d9ee`; and the island app file, SHA-256
`8babd12e7172316382c9e2d7311412920d613a2a28d0ee56b784a5c28ab09551`. All three carry the same
store code.

- **Pixel 9 pictures, at full size.** Three captures without the store and three with it were equal:
  0 changed pixels and largest step 0. The filling start wrote 206 pieces and 5,537,830 bytes; both
  read starts compiled no new piece.
- **Galaxy S24.** Three starts completed. The first wrote 238 pieces and 3,419,984 bytes. The second read
  238 pieces, compiled one new piece and wrote 239 pieces; the third read 274 pieces and compiled none.
- **OnePlus Nord CE 3 and Vivo T1 5G, the real case at half size.** Neither phone refused a pipeline in
  this build. Each finished three starts with no restart. The kept file had 239 and 240 pieces on the
  OnePlus, and 236 pieces on the Vivo. The second and third starts read the old pieces and compiled one and
  no new piece on the OnePlus, and no new piece on the Vivo. The check that the phone refuses a pipeline
  did not show on either phone.
- **Vivo Y22, half size.** All three starts completed. The first wrote 233 pieces and 6,865,386 bytes.
  The second and third starts read 191 pieces and compiled none. The store logged rest about 10 seconds
  after the first picture, before the scene was complete.
- **Planted faults, Pixel 9.** Five faults started from a filled store (`none`, `lost`, `refused`, `crash`,
  `hang`). A planted crash dropped the file on the next start with the message that named the crash, and
  the following starts wrote 239 pieces again. A planted hang did the same after two starts were left
  before a picture. A planted refused pipeline was named after 22 pieces, and the next device built the
  pipeline without old pieces, so the file was dropped and the start after it filled a new file. The
  script's "starts with an empty store" check did not match the log's wording ("the file was dropped; on
  and empty") for the crash and hang starts. The refusal started before the first picture, so the
  script's check for a complete scene in the same start stopped before the scene finished.
- **Lost GPU on the Pixel 9.** The fault fired after the first picture, after 162 pieces were read and a
  picture of 6,348,600 pixels. The engine then started a new device at its lowest quality level, which
  asked for 238 pieces and drew 3,669,503 pixels. That is below the nine-tenths pixel rule, so the store
  wrote "proves nothing yet" and kept the file. The check that the old pieces were the cause did not show.
- **Proof pairs, Pixel 9 at full size.** 8 pairs passed: the middle ratio of filling divided by no store was
  0.984 for the first picture and 0.978 for the complete scene. Each filling start wrote 235 pieces and
  5,653,711 bytes. Every start rested 62 s at 30.4 C battery and heat state 0.
- **Proof pairs, Huawei Nova 11 SE at a third of the size.** The trial run stopped during the fill of
  pair 3. Pair 1 passed: filling divided by without the store was 1.002 for the first picture and
  0.970 for the complete scene. Pair 2 missed: 1.055 and 1.118. No result is claimed for the Huawei
  here, which needs its 5 pairs with a middle ratio of at most 1.05.

## Counted phone checks on the final app

These ran the app files built from final code head `34c4e1d9245142049f325527ac1539cf3bc1957b`:
the live app file, SHA-256 `bc4d2706877d6e80f575c738b5490d468c678ba73d0a6cb5e9052313a1d6d925`; the
faults app file, SHA-256 `5ec72eb23b0589321999fded147c80f211bad79eba33ca702bf52d146f5b9f17`; and the
island app file, SHA-256 `d4a13a57b2273fe41ce347d075a41a44a7cb23ac773edee2971c150b08c3ff96`. All three
carry the same store code. The private-data search is clean for all three.

- **Pixel 9 pictures, at full size (live app `bc4d2706`).** Six captures (three without the store,
  one filling and two reading) were equal: 0 changed pixels and largest step 0, at 960 x 540 and
  ratio 1. The filling start wrote 206 pieces and 5,537,830 bytes; both read starts read 206 pieces
  and compiled no new piece.
- **Pixel 9 sizes, at a third of the size (live app `bc4d2706`).** Low wrote 239 pieces and
  5,756,400 bytes; Medium wrote 296 pieces and 8,790,973 bytes; High wrote 364 pieces and
  10,461,135 bytes. Each start drew the preset asked for, with no fault.
- **Galaxy S24, none, at a third of the size (live app `bc4d2706`).** Three starts completed. The
  first wrote 238 pieces and 3,487,099 bytes. The second read 273 pieces, compiled 1 new piece and
  wrote 239 pieces and 3,487,227 bytes. The third read 274 pieces and compiled none.
- **Vivo Y22, none, half size (live app `bc4d2706`).** Three starts completed. The first wrote 233
  pieces and 6,864,762 bytes; the second and third read 191 pieces and compiled none.
- **OnePlus Nord CE 3, the real case at half size (live app `bc4d2706`).** Three starts completed
  with no restart by the store. The first wrote 239 pieces and 7,849,461 bytes; the second and
  third read 274 pieces and compiled none. The phone refused no pipeline in this build, so the
  check that it refuses one did not show.
- **Planted faults, Pixel 9 (faults app `5ec72eb2`).** None passed: fill wrote 239 pieces and
  5,756,400 bytes; the second start read 273 pieces and compiled 1 new piece; the third read 274
  pieces and compiled none. A planted refused pipeline was named after 22 pieces, the next device
  built it without old pieces and the store dropped the file (drop 1), and the start after it
  began empty and wrote 239 pieces. A planted crash after 20 pictures: the next start named the
  crash after its first picture ("the last start ended while it loaded, after its first picture,
  by a crash or a hang") and dropped the file (drop 1); it began empty and wrote 239 pieces, and
  the start after it read 273 pieces and compiled 1 new piece. Two planted hangs, where the player
  left before a picture, were named on the next start ("starts one after the other were left
  before any picture"), which dropped the file (drop 1), began empty and wrote 239 pieces. One
  script check is not shown: "the scene is complete in the same start" for the refused fault,
  because the script stops waiting at the drop before the first frame. The lost-GPU fault is not
  included; it is reported as before.
- **Island scene size, at a third of the size (island app `d4a13a57`).** One filling start at Low
  wrote 329 pieces and 7,664,587 bytes, with the scene drawn and no fault.
- **Proof pairs, Pixel 9 at full size (live app `bc4d2706`).** 8 pairs passed: the middle ratio of
  filling divided by no store was 0.978 for the first picture and 0.983 for the complete scene, both
  at most 1.05. The three uncounted starts took 8.32/16.34, 8.34/16.68 and 8.11/16.15 s for the
  first picture and complete scene. The per-pair ratios (first picture/complete) were 0.977/0.982,
  0.989/1.001, 0.978/0.983, 0.998/0.990, 0.991/1.004, 0.950/0.950, 0.944/0.944 and 0.975/0.946.
  All 19 starts rested 62 s at 26 C battery with heat state 0; each filling start wrote 235 pieces
  and 5,653,711 bytes.
- **Proof pairs, Huawei Nova 11 SE at a third of the size (live app `bc4d2706`).** NOT OBTAINED
  on this head. The first session ended before any pair with "five uncounted starts do not agree
  within 5 per cent: the session is not used": its five uncounted starts took 126.69, 146.25,
  127.41, 254.01 and 130.74 s for the complete scene (first picture 33.42, 55.33, 32.80, 52.84
  and 44.79 s), at 31 C battery with heat state 0 and rests of 182 to 183 s. The automatic second
  session was stopped to return the phone to the speed series; no retry is claimed. The old-build
  trial (pair 1 passed 1.002 / 0.970, pair 2 missed 1.055 / 1.118) stays trial only. The 5 per
  cent bound is proven on the Pixel 9; it is not obtained on the Huawei on this head, and is never
  claimed as a pass on both.
- **Filled-store limit, 12 pairs.** NOT RUN on this head: the app has no start option for the
  limit of 2 shader builds at once (`BuildQueue::kAtOnce` is fixed at 2 since `a47b4caf9`, and the
  store does not change the build queue). The design says the test waits until that switch is in
  the app.
- **Leaves on the final app, store off (measuring build `cfa64d987ace`, `gap-reopen-34c4e1d92.apk`).**
  This is a close-path check of the final head, not a store check; the measuring build is not the
  live store app `bc4d2706`. Pixel 9 repeat: PASSED, one process, 5 of 5 leaves hit open builds
  before ready; closes 0.43, 0.67, 0.65, 0.87 and 0.72 s; heard 4 to 32 ms; other threads 26 to
  26; files 137 to 137; memory closes 1 and 2 220.7 MB, closes 4 and 5 233.0 MB, limit 242.8 MB
  (ratio 1.055; 0.986 after heap purge). Galaxy S21: PASSED, one process, 5 of 5; closes 0.41,
  0.67, 0.54, 0.73 and 0.44 s; other threads 30 to 30; files 108 to 108; purged memory 258.9 to
  259.8 MB, limit 271.8 MB; step close 1 to 2 +6.6 MB; 20 s memory ratio 1.036 (1.023 purged). An
  earlier Pixel 9 run failed point 4 with files 128 to 136 (rests 128, 128, 128, 136, 137, 136). A
  scratch fd-listing app (`gap-fd-diag.apk`, `8bd96f50671b`) of the final tree held files=136 at
  all five rests with the same 90 fd target groups summing to 136 at every rest, other threads 25
  to 26 and binder threads 6 to 13 (inside the 16 call-thread limit): one-time lazy system
  descriptors, not a per-leaf leak. The passing repeat stands.
- **Not claimed on this head.** No final-head log exists for a changed shader again with the real
  code, the Huawei back-and-return during load, a planted lost GPU, or closing from behind a call.

## Look

The same. The driver gets back the code that it made itself.

## Decision

The app keeps the pieces in one file in its own cache folder, of at most 32 MB, and it is on by default.
The owner's ruling lets a game switch it off; the live test app keeps it off unless a start option turns
it on, and every app log names the state it ran in.

- **Dawn's own key and check sum** decide for each piece. Dawn does not know our patches to it, and it
  trusts each driver's maker to change the driver's version. So the hash of our library and the system's
  build also stand in the file, and another value in either drops it.
- **A guard file** holds a mark while a start reads old pieces. [The plan](../native-port.md#compiled-shaders-between-two-starts)
  lists its rules. After a mark, Android's end reasons count as harmless only for the app's own end
  (1), signal 9 (2 with status 9), low memory (3), a Java crash (4), a changed permission (8),
  excessive resource use (9), the player (10 and 11), a dependency that died (12), the freezer (14),
  a package state change (15) and a package update (16). A signal other than 9, an unknown reason
  (0), a native crash (5), a hang (6), an initialization failure (7), other (13) or any reason above
  16 counts as a driver fault and drops the file.
- **A build without an error** proves that old pieces were bad only when a later picture on the same
  device is finished. Dawn also ends the open builds of a lost GPU without an error.
- **A pipeline that is always refused** is remembered for this library and system by a hash of its shaders
  and its whole state, with the count of refusals on one device. It costs one restart at most, and the
  engine's two tries mean only a further refusal is doubted.
- **Rejected: no guard.** Android's own shader cache keeps none. But an app that crashes at each start can
  be saved only by clearing its cache, and the player does not know that.
- **Rejected: shaders compiled when the app is built.** The driver's code depends on the phone.
- **Rejected: Dawn's one cache for the whole driver.** One damaged byte would cost all of it.
- **Rejected: read the file through a memory map.** A file that the system deletes or cuts off could then
  end the app.

## Consequences

The counted speed runs against Chrome leave the store off. Start times with the store stand in a table of
their own, which says whether Chrome's store was empty or full. The test pictures come from shaders that
the same start compiled. The same store can serve iOS, whose reasons for the end of an app then need
their own list.
