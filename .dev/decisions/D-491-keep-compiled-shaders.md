# D-491: A native app keeps its compiled shaders, behind a guard against bad drivers

Status: decided by the owner; built for Android and accepted by reading. The phone measurements of the first start, the guard and the proof pairs are pending.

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
  lists its rules.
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
