# Wide round 2 phone results (TestMu AI)

Date: 23 December 2026. These are the round-2 results for the 11 TestMu AI phones of
`bench/native-h2/phones/classes.json`. Seven phones ran and were ruled; four were not run: three
were never listed by TestMu and one was listed once and not taken (see "Phones not run"). The 7 rows, their picture folders, the generated
table and these notes are in this folder (`bench/native-h2/phones/results/`); the table is
`round-2-table.md`.

## Rules, apps and references

- **Rules version:** clean `1bfe37850a`, rulesHash
  `23569ee4e9bdf39d79f69be0617191d302a6e690e574408f891cd8f0aa5303df`. All 7 round-2 rows carry
  this hash in every run. It includes the accepted no-Chrome rules change `d29c1e483` and the ear
  follow-up `ecb232d8b5`. No rule, class or limit changed during the round. `table.mjs` and its
  rule hash ran in a clean `1bfe37850a` tree with the round-2 rows and looks in place. The round-1
  rows were judged at clean `30bc9dcaa` (H3) and the head rules show them as "other rules" in this
  table; that is the recorded consequence of judging each round at its own fixed rules. The seven
  round-2 rows all show their own results under the head rules. Six of the seven new row JSON
  files were normalized by the repository's Biome formatter after generation (whitespace only; no value,
  look or stored rules hash changed), and the table rerun after formatting is byte-identical.
- **Apps:** the same wide-round live apps built clean from
  `34c4e1d9245142049f325527ac1539cf3bc1957b`, engine core
  `f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`, native library
  `c13a11730488bc9073e0a7e056792b3842690f4e678390dbde1189f494674d1d`: `picture.apk`
  `77a003ce972ba64531a23b52a3c172ba64f47059ff11c9fd80d90f42a3a20595`, `creek.apk`
  `e65495aeb0ebdc69e30352f7c879860ca4743b2c11af02e3b3d88cc91ad1c6cc`, `sound.apk`
  `5cc4dda69416cf5f8033706c1163ff749164c111368b7edf87fc9876a17cd1a2`. Their `.apk.json`
  records and `apps.json` stay in the working build folder (not committed); `readApk` accepts all
  three.
- **App upload to TestMu:** TestMu's web firewall refused the direct multipart upload of the apps
  with the exact error "the web firewall in front of TestMu refused the upload; only TestMu's
  support can allow it". Following the head guide, the three apps were uploaded once through
  `bench/native-h2/runner/testmu-link.mjs` with the same bytes, names and custom ids
  (`phones-77a003ce`, `phones-e65495ae`, `phones-5cc4dda6`). TestMu fetched each file from the
  short-lived link and returned its `lt://` app address; the link was closed after each upload.
  `phone.mjs` ran with a local untracked Bun preload that returned those already-uploaded `lt://`
  addresses for its upload call. No tracked file, app or request shape was changed; the uploaded
  files are the same bytes and hashes named above.
- **References:** the tracked head defaults are `pixel9-ci-run.json` (`cf2163cb…`),
  `pixel9-native-creek-run.json` (`68ab4130…`), `pixel9-ci.png` (`263da045…`) and the final-core
  scene sibling `pixel9-native-creek-34c4e1d92.png` (`f36853f4…`), unchanged from round 1. Editing
  either record changes `rulesHash`. Each phone's Chrome record is working-folder evidence (not
  committed). Valid records used in the rows: vivo-y22 `webgpu:false`, offered "only the
  compatibility mode" (Chrome 128, adapter true), so the Pixel 9 scene fallback applies; oppo-a96
  `webgpu:false`, offered "no WebGPU" (Chrome 128, adapter false); moto-g22 `webgpu:false`,
  offered "no WebGPU" (Chrome 95, `gpu:false`, adapter false); moto-g54-5g `webgpu:false`, offered
  "no WebGPU" (Chrome 144, adapter false); oneplus-nord-ce-3 and oppo-reno8 have accepted own
  Chrome 149 records for the 1 s and 3 s frames (two loads identical, class check 0/0/0). Vivo T1
  5G has no accepted Chrome record: both capture attempts were refused as blank (see its section
  and the ruling).
- **Chrome capture findings:** the TestMu tunnel and page loading work for Chrome on this round:
  oneplus-nord-ce-3 (Adreno 642L) and oppo-reno8 (Mali-G77 MC9) captured their own Chrome frames
  successfully. The blank, pure-black loads (`d1a8fb8f…`; read-back `2ad700f1…`, the same bytes as
  the Galaxy Tab A9 Plus blank loads on BrowserStack) belong to the Adreno 619 Chrome path (vivo-t1-5g
  here and Tab A9 Plus in round 1), with the page stuck at loading 0% / Textures 0%. Oppo Reno8's
  first capture stalled before the page hold (`__null3dHold` never set) and timed out after 900 s;
  its retry captured normally. Vivo Y22's picture line is the only invalid-call control miss in
  the round: the full TestMu device log shows the second CiActivity launch reached the phone
  (force-stop 04:59:35.718, new app process pid 944 at 04:59:36.266, ActivityTaskManager Displayed
  `.CiActivity` at 04:59:37.098), but that process logged no Null3DCi/null3d lines and no crash line.
  The same control worked on oppo-a96's TestMu run and on all other rows with a picture pass; this
  is a TestMu/Appium second-launch behaviour on Vivo Y22, not a phone.mjs verdict error.

## Cross-phone notes

- **Table:** 0 of 22 phones pass the whole list. All 7 round-2 rows fail the whole list; oneplus-nord-ce-3
  and oppo-reno8 fail only memory and frame-rate, and the other five fail more lines. All 7 looks are
  recorded (`same`) and no picture is waiting for a look. No rule or limit was loosened.
- **Phones not run (4):** four phones carried open for a later round have no verdict either way; an
  unlisted or not-taken phone has no verdict, and a service failure is excused. TestMu's lists
  were checked across ap, eu and us:
  - **Redmi Note 13 Pro (Android 14):** listed in ap at the 16:14 check just after honor-x9a's
    failed session; not taken then as the round continued in the agreed order (moto-g22, then
    moto-g54-5g); absent at the 18:29, 19:40 and about 20:10 checks; not run; open for a later
    round.
  - **HONOR X9a 5G:** Chrome session-open failure 16:06:06 to 16:11:24 ("not listed now", then
    "POST /session: fetch failed", no session, no capture; service fault, attempt logs saved under
    the working folder); absent from ap/eu/us at 16:14, 18:29, 19:40 and about 20:10; not run;
    open for a later round.
  - **realme P3 5G (Android 16)** and **realme P3 5G (Android 15):** absent from the lists at
    those checks; not run; open for a later round.
  The round closed on the lead's and reviewer's decision with the seven ruled phones. None of the
  four counts as a pass or a fail, and the table shows them as not run.
- **HONOR X9a 5G session attempt:** its one Chrome capture attempt ran 16:06:06 to 16:11:24, with
  the phone "not listed now" and then the exact error `FAILED: POST /session: fetch failed` after
  318 s. No session opened, no Chrome record was written. Its logs are in the working folder.
- **Data service note:** TestMu returned a Vivo V2238 instead of the V2207 for vivo-y22's first
  long run; the row records it as an excused service substitution (`fault`) and its numbers are not
  held against the V2207. No retry was made and the row already fails on the V2207 run. Moto G22's
  picture run carries a recorded `fault` for the Null-backend/wrong-GPU mismatch; that is the
  engine's app fallback, not a service fault, and it fails the line on its own terms.

## Per-phone results

### vivo-y22 — Vivo Y22, Android 14 (cheap-mali, target 30 fps)

- **Elapsed:** 12:58:48 to 13:44:29 (45m41s), on TestMu AI.
- **Row:** `bench/native-h2/phones/results/vivo-y22.json`.

- **picture** (4.2 min): start FAIL (the first picture took 16828 ms, and at most 10000 may pass);
  picture FAIL (a wrong GPU call gave no GPU error)
- **scene** (6.4 min): scene FAIL (refused: 4 tiles past their limits, the worst at 800,160 with
  0.000% of pixels and a mean of 1.46)
- **play** (6.6 min): touch PASS; rotation PASS; pause PASS
- **sound** (1.8 min): sound PASS
- **long** (14.3 min): the phone is a V2238, and earlier runs had a V2207 — an excused service
  substitution; its long run ran 602.7 s without crash and with a moving picture, memory grew 107
  MiB and frame rate was 3.0 then 1.9 fps, all recorded with the excused try and not held against
  the V2207
- **long-again** (12.3 min): long-run PASS (602.1 s); memory FAIL (memory grew by 116 MiB, and at
  most 32 MiB may); frame-rate FAIL (1.3 fps first, 2.5 fps last against 27; slow 96.3% and 92.0%)

**Notes.**
- **Picture:** the picture itself passes against the Pixel 9 native CI reference (0.0000% of pixels
  past threshold, mean 0.0107 of 255); the line fails only on the missing invalid-call control
  ("a wrong GPU call gave no GPU error", `invalidCallErrors: 0`). The second CiActivity launch
  reached the phone and Displayed `.CiActivity` at 04:59:37.098 (new process pid 944 from
  04:59:36.266; first process 32584 finished at 04:59:33.636), but process 944 logged no app lines.
  The reviewer ruled this a TestMu/service second-launch cause, not an app or GPU-validation
  failure; the FAIL stands as recorded.
- **Scene:** the Chrome record is `webgpu:false`, offered "only the compatibility mode"; the
  head fallback used the Pixel 9 reference and `limits-release-creek.json`. Whole picture 0.0147%
  differ, mean 0.328; four tiles fail on blue mean only (800,160 1.46 vs 1.36; 192,256 1.43 vs
  1.08; 224,256 1.35 vs 1.00; 160,128 1.20 vs 1.00). Holds are byte-equal; later picture moved
  98.64%.
- **Long runs:** the long run was served a V2238 instead of V2207; it is recorded with its numbers
  under `fault` and is excused, not held against the V2207. Long-again on the V2207 fails memory
  (118,300 KiB = 115.5 MiB growth; max 820,832 KiB of 2,883,584 KiB limit) and frame-rate (first
  1.33 fps, slow 96.3%; last 2.49 fps, slow 92.0%; canvas 576x1178; target 30). Start 16,828 ms on
  the Mali-G52.

**Look (ws14-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha, torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame; the four long screens show the game on its camera route at 05:24 and 05:27 and at 05:37 and 05:40 (torii over the cloud sea, then autumn trees and pond; Buddha, torii, pond and autumn trees), moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong colour or missing content."

### oppo-a96 — Oppo A96, Android 11 (cheap-adreno, target 30 fps)

- **Elapsed:** 14:24:48 to 15:13:09 (48m21s), on TestMu AI.
- **Row:** `bench/native-h2/phones/results/oppo-a96.json`.

- **picture** (1.3 min): start FAIL (the first picture took 11223 ms, and at most 10000 may pass);
  picture PASS (0.003% of pixels past threshold, mean 0.288, no tile past limits; invalid-call
  control caught)
- **scene** (5.3 min): scene FAIL (not judged: the service gave no whole log, so a later crash
  would not show; no game picture came from the phone)
- **play** (10.8 min): touch FAIL, rotation FAIL, pause FAIL (the whole log names a fault: E1305,
  the page's GPU rejected a command: [Device] is lost, at 06:32:19.744 pid 11572)
- **sound** (1.9 min): sound PASS (60 s, 0 gaps)
- **long** (13 min): long-run FAIL, memory FAIL, frame-rate FAIL (the whole log names the same
  E1305 fault at 06:45:12.553 pid 23559; device lost 1 time; memory growth -10 MiB, 559 MiB at most
  of 3584 MiB; 0.8 then 0.6 fps, 100% slow)
- **long-again** (16 min): long-run FAIL, memory FAIL, frame-rate FAIL (not judged: no whole log;
  E1305 at 06:58:16.971 pid 20277; device lost 1 time; memory growth -33 MiB, 579 MiB at most; 0.7
  then 0.7 fps, 100% slow)

**Notes.**
- **Chrome:** valid `webgpu:false` record (Android 11, Chrome 128, gpu true, adapter false,
  offered "no WebGPU"); the scene used the accepted fallback, and the scene line failed on the
  E1305/no-whole-log/no-picture path before any reference text. No browser-record failure.
- **Creek:** the Adreno 610 lost its WebGPU device in both long runs and play (E1305); scene
  returned no game picture. The two screen pictures of both long runs exist and were looked at.
- **Sound:** passed 60 s with 0 gaps.

**Look (ws14-reviewer, verdict same).** Saw: `picture,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct (same bytes as the Huawei Nova 11 SE picture); the four long screens show the game on its camera route at 06:49 and 06:52 and at 07:02 and 07:05 (river and waterfall valley, then Buddha, torii, pond and autumn trees; valley view with tree and waterfall, then Buddha, torii and pond), moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong colour or missing content."

### vivo-t1-5g — Vivo T1 5G, Android 12 (cheap-adreno, target 30 fps)

- **Elapsed:** 15:20:55 to 16:00:54 (39m59s), on TestMu AI.
- **Row:** `bench/native-h2/phones/results/vivo-t1-5g.json`.

- **picture** (1.0 min): start PASS (first picture after 6514 ms); picture PASS (0.002% past
  threshold, mean 0.036, no tile past limits; invalid-call control caught)
- **scene** (1.8 min): scene FAIL (the whole log names a fault: E1305, [Device] is lost at
  07:23:25.526 pid 16185; `NULL3D_START_FAILED on V2141`; no game picture came from the phone)
- **play** (11 min): touch FAIL, rotation FAIL, pause FAIL (whole log E1305 at 07:24:32.723 pid
  17890; none of the probes passed)
- **sound** (1.7 min): sound PASS (60 s, 0 gaps)
- **long** (12.2 min): long-run FAIL, memory FAIL, frame-rate FAIL (whole log E1305 at 07:37:15.096
  pid 827; device lost 1 time; memory grew 87 MiB; 1.4 then 2.0 fps, 100% and 99.2% slow)
- **long-again** (12.3 min): long-run FAIL, memory FAIL, frame-rate FAIL (whole log E1305 at
  07:49:30.107 pid 31877; no two screen pictures; device lost 1 time; memory grew 93 MiB; did not
  measure start and end)

**Notes.**
- **No accepted Chrome record; ruling option (a):** two TestMu Chrome capture attempts failed
  the same way. Attempt 1 ran 14:02:07 to 14:08:24 (files saved in the working folder under
  `ref-attempt-1`). Attempt 2 ran 14:14:51 to 14:21:29, session
  `31937efc-47db-44a2-885c-25ea01eaa2a0`. Both passed preflight (Chrome 149.0.0.0, adapter true,
  vendor qualcomm, architecture adreno-6xx) and reported held `ok:true, ready:true, time:1,
  frame:61, tier:webgpu`, 960x540. Both loads and the read-back of both attempts were pure black
  (`d1a8fb8f…` load, `2ad700f1…` read-back; the same bytes as the Galaxy Tab A9 Plus loads on
  BrowserStack), so the capture was refused as blank; device screenshots show the page overlay
  "0% / Textures 0%" and a black canvas. The Adreno 619 path rendered black on Chrome in two
  attempts on this phone and on Tab A9 Plus on another service; per the owner's rule that Creek
  need not run on Adreno 610/619/642L, no further capture was attempted. The row ran without a
  browser record (missing path, `browserRecord` undefined); no `webgpu:false` record and no Pixel
  9 substitute were made, and `classes.json`/rules were unchanged.
- **Scene line:** the app's own scene run failed with E1305 and no game picture before any
  reference text, so the generic "nobody asked this phone's Chrome for its picture" text was not
  reached; the missing valid Chrome reference and the two blank attempts are recorded here and in
  `ruling-vivo-t1-5g.md`.
- **Long-again readings:** the judged app log has 59 memory readings (row growth 94,764 KiB =
  92.5 MiB; row text says 93) while the raw device log has 61 readings (seconds 280 and 370
  missing from the app-log copy) and gives 93,752 KiB = 91.6 MiB; both exceed the 32 MiB limit.
- **Creek:** Adreno 619 lost the WebGPU device in scene, play and both long runs; sound passed.

**Look (ws14-reviewer, verdict same).** Saw: `picture,long-screen-1,long-screen-2`. "Small CI sketch correct (same bytes as the Galaxy Tab A9 Plus picture); the two long screens show the game on its camera route at 07:41 and 07:44 (island with autumn trees, torii and cliff, then the river and waterfall valley), moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong colour or missing content."

### moto-g22 — Moto G22, Android 12 (cheap-powervr, target 30 fps)

- **Elapsed:** 16:15:51 to 16:28:45 (12m54s), on TestMu AI.
- **Row:** `bench/native-h2/phones/results/moto-g22.json`.

- **picture** (2.2 min): start FAIL (GPU is Null backend vs table PowerVR GE8320, system names
  PowerVR Rogue GE8320; first picture took 46091 ms); picture FAIL (same GPU mismatch; held frame
  drew on webgpu, not webgpu-compat; picture itself 0.0069% past threshold, mean 0.0716, control
  caught)
- **scene** (3.4 min): scene FAIL (whole log fault: Fatal signal 11 SIGSEGV, fault addr 0x498 in
  tid DawnWorker, pid 21298 nativehost.live at 08:21:01.456; no game picture)
- **play** (1.6 min): touch FAIL, rotation FAIL, pause FAIL (SIGSEGV at 08:22:45.729 pid 13812;
  none passed)
- **sound** (2.1 min): sound PASS (60 s, 0 gaps)
- **long** (1.6 min): long-run/memory/frame-rate FAIL (SIGSEGV at 08:26:24.899 pid 22245; no
  screen pictures, no end, 0 memory readings)
- **long-again** (1.9 min): long-run/memory/frame-rate FAIL (SIGSEGV at 08:28:25.908 pid 6404; no
  screen pictures, no end, 0 memory readings)

**Notes.**
- **Chrome:** valid `webgpu:false` record (Chrome 95.0.4638.74, `gpu:false`, adapter false, offered
  "no WebGPU", Android 12); the fallback was not reached because no game picture exists. No
  browser-record failure.
- **GPU/Dawn:** the phone's system names PowerVR Rogue GE8320; Dawn refused the core level
  (`maxImageDimension1D < 8192`) and the engine reported Null backend, tier webgpu, while the
  table's class asks for webgpu-compat. The picture run's recorded `fault` is this wrongPhone
  Null-backend mismatch, an app/engine fallback, not a service fault (table counts it as excused
  because it is recorded under `fault`).
- **Crashes:** four Creek runs crashed with a Null dereference in Dawn: `SIGSEGV fault addr 0x498`
  in DawnWorker; reviewer's backtrace names `libusc.so / PVRUniFlexCompileToHw / vulkan.mt6765.so /
  libwebgpu_dawn.so` (scene 08:21:01.456, play 08:22:45.729, long 08:26:24.899 about 50 s,
  long-again 08:28:25.908 about 50 s). The "0 s" long-run duration is the missing-end artifact.
  PowerVR GE8320 is not on the excused Adreno 610/619/642L list; this is a real native crash.

**Look (ws14-reviewer, verdict same).** Saw: `picture`. "Only the picture exists: the small CI sketch (dark ground, patterned platform, coloured sphere, glowing orb, posts), correct (drawn by the engine's Null backend); no scene or long-screen pictures exist in this row."

### moto-g54-5g — Moto G54 5G, Android 15 (narrow-powervr, target 30 fps)

- **Elapsed:** 16:31:51 to 17:07:49 (35m58s), on TestMu AI.
- **Row:** `bench/native-h2/phones/results/moto-g54-5g.json`.

- **picture** (1.1 min): start FAIL (first picture took 10515 ms); picture PASS (0.000% past
  threshold, mean 0.039, no tile past limits)
- **scene** (3.9 min): scene FAIL (143 tiles past limits; worst at 96,352 with 0.293% of pixels
  and mean 1.21; the same time gave two different pictures)
- **play** (5.6 min): touch PASS; rotation PASS; pause PASS
- **sound** (2.0 min): sound PASS (60 s, 0 gaps)
- **long** (11.6 min): long-run PASS (600.9 s); memory FAIL (memory grew by 94 MiB); frame-rate FAIL
  (2.3 then 6.6 fps against 27; slow 96.4% then 99.5%)
- **long-again** (11.7 min): long-run PASS (602.9 s); memory FAIL (memory grew by 94 MiB);
  frame-rate FAIL (2.2 then 6.7 fps against 27; slow 97.7% then 99.5%)

**Notes.**
- **Chrome:** valid `webgpu:false` record (Chrome 144, Android 15, gpu true, adapter false, offered
  "no WebGPU"); fallback used: the scene compares with the Pixel 9 reference under
  `limits-release-creek.json`. No browser-record failure.
- **Scene:** 143 tiles fail on their mean limits with pixel shares at most 0.293%; the two 1 s
  holds differ (0.670% of pixels, mean 0.0079, max 26; `scene-again` file kept in working logs
  only), and the later 3 s picture moved 98.61% and has no reference. Reviewer's exact worst tile
  and mean figures are in `ruling-moto-g54-5g.md`.
- **Long memory/frame:** memory growth 94.0 MiB and 94.3 MiB; maxima 781116 of 3670016 KiB and
  836468 of 4194304 KiB; the two units reported different total RAM (7,786,908 and 11,895,180 KiB)
  for the same model. Frame rates 2.3/6.6 and 2.2/6.7 fps against 27, slow 96.4%/99.5% and
  97.7%/99.5%; STEADY refreshHz 30 in both (the long RUN_START reported 11 Hz, a device quirk).
- **Passes:** touch, rotation, pause, sound and both long-run lines pass.

**Look (ws14-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha, torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame; the four long screens show the game on its camera route at 08:48 and 08:51 and at 09:00 and 09:03 (cliff ledge with bushes, then path and trees; rock ledge, then river and path view), moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong colour or missing content."

### oneplus-nord-ce-3 — OnePlus Nord CE 3, Android 14 (middle, target 60 fps)

- **Elapsed:** 17:44:38 to 18:25:30 (40m52s), on TestMu AI.
- **Row:** `bench/native-h2/phones/results/oneplus-nord-ce-3.json`.

- **picture** (1.2 min): start PASS (first picture after 5741 ms); picture PASS (0.002% past
  threshold, mean 0.036, no tile past limits)
- **scene** (3.4 min): scene PASS (0.001% of pixels differ, max 1 level, mean 0.0000, none past
  the threshold, against own Chrome; later same; row shows 0.000% past threshold, mean 0.000)
- **play** (6.4 min): touch PASS; rotation PASS; pause PASS
- **sound** (1.8 min): sound PASS (60 s, 0 gaps)
- **long** (13 min): long-run PASS (601.7 s); memory FAIL (memory grew by 199 MiB); frame-rate FAIL
  (4.0 then 8.5 fps against 27; slow 97.1% then 85.2%)
- **long-again** (15.1 min): long-run PASS (601.6 s); memory FAIL (memory grew by 129 MiB);
  frame-rate FAIL (4.0 then 8.5 fps against 27; slow 98.3% then 88.8%)

**Notes.**
- **Chrome:** two accepted records, Chrome 149.0.0.0, adapter true (qualcomm adreno-6xx), both
  Chrome frames 1 s (frame 61) and 3 s (frame 181), two loads identical (0/0/0), class check
  0/0/0, PNGs 905457 and 914382 bytes. Scene 0.001% max 1 mean 0.0000 against own Chrome;
  holds byte-equal `b128138d…`; later moved 98.65%.
- **Long memory/frame:** long memory 203,628 KiB = 198.9 MiB growth (max 806,140 KiB); long-again
  132,092 KiB = 129.0 MiB (max 859,484 KiB), both of 3,670,016 KiB (total 7,496,172 KiB) and
  against 32 MiB; frame-rate 4.0 then 8.5 fps in
  both runs against 27, slow 97.1%/85.2% and 98.3%/88.8%; canvas 540x1086; STEADY refreshHz 60
  both (RUN_START reported 31 and 30 Hz).
- **Note:** Adreno 642L is on the owner's need-not-run list but Creek ran clean here on the native
  app; this is a positive data point (reviewer's ruling). Only memory and frame-rate fail.

**Look (ws14-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct (same bytes as the Galaxy Tab A9 Plus and vivo-t1-5g pictures); scene and scene-later show the Creek island with Buddha, torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame; the four long screens show the game on its camera route at 10:03 and 10:06 and at 10:18 and 10:21 (Buddha, torii and pond on the island, then the river and waterfall valley), moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong colour or missing content."

### oppo-reno8 — Oppo Reno8, Android 14 (fast-mali, target 60 fps)

- **Elapsed:** 18:57:27 to 19:34:18 (36m51s), on TestMu AI.
- **Row:** `bench/native-h2/phones/results/oppo-reno8.json`.

- **picture** (1.1 min): start PASS (first picture 5,298 ms); picture PASS (0.000% past threshold,
  mean 0.000, no tile past limits)
- **scene** (3.7 min): scene PASS (0.001% of pixels differ, max 1 level, mean 0.0000, none past
  the threshold, against own Chrome; later same; row shows 0.000% past threshold, mean 0.000)
- **play** (4.2 min): touch PASS; rotation PASS; pause PASS
- **sound** (2.7 min): sound PASS (60 s, 0 gaps)
- **long** (13.6 min): long-run PASS (600.9 s); memory FAIL (memory grew by 168 MiB); frame-rate
  FAIL (4.3 then 18.3 fps against 54; slow 97.3% then 59.3%)
- **long-again** (11.5 min): long-run PASS (600.8 s); memory FAIL (memory grew by 143 MiB);
  frame-rate FAIL (9.9 then 17.7 fps against 54; slow 71.5% then 62.1%)

**Notes.**
- **Chrome:** attempt 1 timed out at 900 s before the page hold (`__null3dHold` never set; no
  record written); its logs are saved in the working folder under `ref-attempt-1`. Attempt 2
  queued, then opened a session and succeeded: 18:46:22 to 18:57:11, Chrome 149.0.0.0, arm
  valhall, adapter true; accepted records for 1 s (frame 61, PNG sha `54b496b6…`) and 3 s (frame
  181, PNG sha `b358e565…`), two loads identical and class check 0/0/0 both. Scene 0.001% max 1
  mean 0.0000 against own Chrome; holds byte-equal `8ea3cc89…`; later moved 98.63%.
- **Long memory/frame:** long memory 171,884 KiB = 167.9 MiB growth (max 861,940 KiB); long-again
  146,288 KiB = 142.9 MiB (max 835,576 KiB), both of 3,670,016 KiB (total 7,625,784 KiB);
  frame-rate 4.3/18.3 and 9.9/17.7 fps against 54; slow 97.3%/59.3% and 71.5%/62.1%; canvas
  540x1080; STEADY refreshHz 60 both (long START reported 58 Hz).
- Only memory and frame-rate fail; everything else passes.

**Look (ws14-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha, torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame; the four long screens show the game on its camera route at 11:15 and 11:18 and at 11:26 and 11:29 (island with torii, cliff and autumn trees, then the river and waterfall valley; Buddha, torii, pond and autumn trees, then the pond and cliff view), moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong colour or missing content."
