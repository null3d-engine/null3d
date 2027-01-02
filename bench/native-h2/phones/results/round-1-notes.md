# Wide round 1 phone results

Date: 23 December 2026. These are the round-1 results for the 12 BrowserStack App Automate phones. The 12 rows live in `browserstack/` beside this file (`bench/native-h2/phones/results/browserstack/`), with their picture folders; the generated table is `round-1-table.md` in this folder.

## Rules, apps and references

- **Rules version:** clean `30bc9dcaa`, rulesHash `03aedd7364dc8620fc99ab27ae4a1e68534d6664eb179577e0b5ff5c01e2d035` (H3). All 12 rows carry H3. The raw working-folder recapture records gave rulesHash `a9792dea963a585fdc15ec0a361ea003d535083fe41fd9a449e2b9c8cac087c2`; for the machine-references privacy rule (D-260), only the 10 capture-path fields in the two records were rewritten repo-relative. The repository's Biome formatter, required by the commit hook and CI, then added the missing trailing newlines to the two records and normalized array whitespace in the row JSON files without changing any value; after that formatting, the stored hash in every run of all 12 rows changed only by string replacement to H3. Pictures, limits and rule code are byte-identical, and the table rerun under H3 has the same verdicts and is byte-identical (`44eda9c2…`). The round table was generated from a clean `30bc9dcaa` tree with the final-core references placed; `table.mjs` and its rule hash were run there, not at the new head. The accepted no-Chrome rules change `d29c1e483` applies from the next round on and changes no round-1 outcome.
- **Apps:** wide-round live apps built clean from `34c4e1d9245142049f325527ac1539cf3bc1957b`, engine core `f6361ea2571af1eae5d3c2c7b1af34bf087fb004ce676c2206e9a1ade8d201ca`, native library `c13a11730488bc9073e0a7e056792b3842690f4e678390dbde1189f494674d1d`: `picture.apk` `77a003ce972ba64531a23b52a3c172ba64f47059ff11c9fd80d90f42a3a20595`, `creek.apk` `e65495aeb0ebdc69e30352f7c879860ca4743b2c11af02e3b3d88cc91ad1c6cc`, `sound.apk` `5cc4dda69416cf5f8033706c1163ff749164c111368b7edf87fc9876a17cd1a2`. Each has its `.apk.json` record and the apps list in the working build folder (not committed); `readApk` accepts all three.

- **Limits:** unchanged. CI sketch comparison `limits-galaxy-s20-ci.json`; game picture `limits-release-creek.json`. Rules and limits were not changed during the round.

- **Rows and looks:** all 12 look entries were recorded with `table.mjs look` from the reviewer-supplied per-row text quoted below; every look verdict is `same`. Picture and scene pictures are beside the rows in `bench/native-h2/phones/results/browserstack/<key>/`; the remaining look pictures are named by hash in each row.

- **References (old vs new):** the tracked defaults at `30bc9dcaa` still have old core `0ebc8cd5…`; the two updated JSON files placed here are `pixel9-ci-run.json` (`eebb46b0…` → `cf2163cb2b8c2441bbd6e4c03312fea748d396be0925b1e7d65e8aac2e5a1fe8`) and `pixel9-native-creek-run.json` (`61f84079…` → `68ab41309d2b1b1548d6252eb0dba42ceb9660b06c9efd2fa66cf621cbea574f`). Before Biome formatting, the repo-relative rewrite gave `3c5a832ca790f84780110a62f70df9a6e4012b7dbe75fa927764dba17a61c319` and `c8acb7b77818e28ed69235108705b4c64e684000492654703177862f37833a15`. They differ from the raw working-folder records (`875c56a5…`, `7d18cc86…`) only in the 10 path fields plus a trailing newline: `apk.path`, `native.log` and `reference.picture`/`reference.json` are repo-relative working paths (`target/ws10/...`), and the two `native.picture` fields point at the tracked pictures. The old tracked PNG `pixel9-native-creek.png` (`1a9a5029…`) stays as the old-core A0/A1 picture and its existing notes/tests; the round's final-core scene reference picture is the tracked sibling `pixel9-native-creek-34c4e1d92.png` (`f36853f4a7b6d3854399144752aad56e8d4977b7b711fe57c731bd3449fd153d`), matching the new record's `pngSha256`; the new record's `native.picture` is `bench/native-h2/creek-frame/results/pixel9-native-creek-34c4e1d92.png`. The CI reference picture `pixel9-ci.png` is unchanged (`263da045c61549d683d32a0d6e69790e9f66d103ab4f7c850c65aad51163c5e7`), and the CI record's `native.picture` is `bench/native-h2/creek-frame/results/pixel9-ci.png`. The old tracked defaults give rules hash `ab749140…`; with these files the clean `30bc9dcaa` tree gives H3 `03aedd73…`. Editing either JSON changes `rulesHash`.

- **Chrome reference recapture (final core):** `reference-chrome-pixel9-ci.png` old and new are identical (`4dc1863c264544068b0a5681bcf4662b13599510a7c5d2adcd9bb90df637715b`); `reference-chrome-pixel9-live.png` old `4e2d08690ea294347b1b4c5e7b21884ce4e759617d01f78d573bb213882c2149` → new `e32706733c85e01c603251b3a30806ce5b29d6f214c3bcce18afe3519fa60024`; `reference-chrome-pixel9-live-later.png` old `0e56c08976ef10c5e3f395a1314cd16936815c8db55f9b8b0e29975acb919dde` → new `d78f0f521550b3ab5470f14d4e8aa116b14d69db023a7b32ce5fb810ba92afc6`; the tracked `pixel9-native-creek.png` stays the old-core picture (`1a9a5029…` unchanged), while the round's final-core scene reference is the tracked sibling `pixel9-native-creek-34c4e1d92.png` (`f36853f4…`, matching the new record's `pngSha256`). The creek record's `reference.picture` is the repo-relative working-folder Chrome live recapture `target/ws10/refs/reference-chrome-pixel9-live.png` (`e3270673…`, untracked), while tracked `reference-chrome-pixel9-live.png` is the old `4e2d0869…`; tracked `reference-chrome-pixel9-ci.png` matches the new CI recapture (`4dc1863c…`). The two records' `native.picture` fields point at the tracked `pixel9-ci.png` and sibling `pixel9-native-creek-34c4e1d92.png`; `pixel9-ci.png` unchanged (`263da045…`); editing either JSON changes `rulesHash`. The phone-runner Pixel 9 Android 16 Chrome records are `chrome-creek.png` `31f07ec73ebbe3c96835a58da231c9723e7ebd8a94f4f4b8c3b8b03349e883c8` and `chrome-creek-later.png` `1db27b1bde4aafc35b2ddf68b4c004ce4ebed4259c1425cd61cf2d817e197f7c`. The fresh record pair has screen `ea3782e0fe53e06dfc89b9a1de5e27393b56548f0082f60fbb626cc0b00f3a06` and read-back `f10937f63848c75f16e0bceb159db03b46d9dbc828a3fedb6fa44039a9c597a5`.

- **Reference comparisons (fixed limits):** CI Chrome new vs old 0.000% pass; CI native new vs old identical hash 0.000% pass; CI native new vs new Chrome 0.000% pass; Creek native new vs new Chrome mean 0.0014, max 32, 0.155% differ, pass; old Creek native vs old Chrome same figures. Old Creek references differ from new under fixed limits (68 tiles, 11.45% pixels, mean 0.55) because they come from commit `40773d96` on 15 Dec; old phone.mjs first failed on core mismatch (`f636… is not 0ebc…`). Pixel 9 phone Chrome Android 16 vs global Android 17 hold 1: mean 0.0068, max 17, 0.921% differ, pass.


## Cross-phone notes

- **Tile 160,128 (S22 1.24, S24 1.24, S25 1.05):** the CI picture fails on one 32×32 tile at (160,128), 0.098% of pixels; the look finds the difference not visible by eye. The limit stands; no limit was loosened.
- **30 Hz refresh rows:** Galaxy S24 Ultra, S25, S22 and S24 report `refreshHz: 30` on both long runs (target 60, needed 54); Galaxy S23 reports `refreshHz: 24` on both. These are recorded as measured device properties; the targets and limits are unchanged. Other phones report 60 (Pixel 7 90, Tab S10 Plus 120; Huawei target 30 with refresh 60).
- **"Lasted 0 s" artifacts:** Pixel 7's first long run had no steady/end marker (memory markers reached second 600 at 17:39:37, session closed 17:49:12); its second long run reached the end. Tab A9 Plus's two long runs lasted 0 s because the GPU was lost before the run, with no memory readings or two screenshots.
- **Missing-browser scene text:** at `30bc9dcaa` a missing browser record yields "nobody asked this phone's Chrome for its picture". Tab A9 Plus did not reach that text because the scene failed earlier with no game picture (GPU lost); on Pixel 10 and Pixel 11 the text is inaccurate because Chrome was asked and refused by the class check, and both rows also carry the app clause "the same time gave two different pictures". See the per-phone sections below for the full facts.
- **Next-round rule questions:** the owner/lead should decide whether the class check gets a band for a near-identical canvas/read-back pair (Pixel 10/11; far below the D-478 class-B signature, loads agree at that magnitude), whether the first two 1 s holds' byte-equality stays absolute or gets a tolerance for near-identical frames on such drivers (Pixel 10/11 differ 0.366% and 0.425%, matching the small PowerVR rounding in the Chrome pair), and whether a refused blank Chrome picture on Adreno 619 (Tab A9 Plus) gets a declared fallback or stays a failed scene line. These are rule decisions, not mid-round changes; D-478 kept the refused pictures for investigation.

- **Outcome:** all 12 rows fail at least one line; 0 of 22 phones pass the whole list. No share is given before every phone passes. The full generated table is in `bench/native-h2/phones/results/round-1-table.md`.
- **Close checks:** all 12 rows carry rulesHash H3 `03aedd7364dc8620fc99ab27ae4a1e68534d6664eb179577e0b5ff5c01e2d035`; all 12 look entries are `same`; the table rerun under H3 is byte-identical (`44eda9c2…`) with no "needs a look" entries; rule code and limits files are byte-identical.


## Per-phone results


### huawei-nova-11-se — Huawei Nova 11 SE, Android 12.0 (cheap-adreno, target 30 fps)

- **Elapsed:** 00:19:03 to 01:02:06 (43m03s); sound retry 01:03:18 to 01:05:35 (2m17s).
- **Row:** `bench/native-h2/phones/results/browserstack/huawei-nova-11-se.json`.

- **picture** (1.5 min): start FAIL (the first picture took 10247 ms, and at most 10000 may pass); picture PASS

- **scene** (3.4 min): scene FAIL (the whole log names a fault: 12-23 03:23:12.959 E/Null3DSceneView(26206): NULL3D_START_FAILED on BON-AL00: EngineError: E1305: the page's GP)

- **play** (10.4 min): touch FAIL (not judged: the service gave no whole log, so a later crash would not show); rotation FAIL (not judged: the service gave no whole log, so a later crash would not show); pause FAIL (not judged: the service gave no whole log, so a later crash would not show)

- **sound** (2.3 min): sound FAIL (second 12 is silent)

- **long** (13.6 min): long-run FAIL (the whole log names a fault: 12-23 03:35:21.365 I/null3d  (25122): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); memory FAIL (the whole log names a fault: 12-23 03:35:21.365 I/null3d  (25122): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); frame-rate FAIL (the whole log names a fault: 12-23 03:35:21.365 I/null3d  (25122): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)

- **long-again** (14.1 min): long-run FAIL (the whole log names a fault: 12-23 03:48:56.671 I/null3d  (14258): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); memory FAIL (the whole log names a fault: 12-23 03:48:56.671 I/null3d  (14258): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); frame-rate FAIL (the whole log names a fault: 12-23 03:48:56.671 I/null3d  (14258): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)


**Notes.**
- **Result and ruling:** FAIL in round 1 on start and scene. No repeat; every try counts; Huawei stays open per D-482. Owner ruled Creek need not run on Adreno 610/619/642L phones; earlier Huawei runs lost the GPU three times in 90 s on Creek.
- **Start:** first picture 10,247 ms against the 10,000 ms limit (247 ms over). Third build to fail it: 10,546 ms on `d9e44d9e5`, 10,356 ms on `ce6b5ce05`, 10,247 ms on the final wide app of `34c4e1d9`.
- **Picture:** passed, 0.003% past threshold, mean 0.288, no tile past limits; kept with its log for the look.
- **Scene:** failed for the device fault, not the browser: no game picture; `NULL3D_START_FAILED on BON-AL00: EngineError: E1305: the page's GPU rejected a command: [Device] is lost` (Adreno-GSL ioctl errno 35).
- **No-Chrome limitation (separate fact):** BrowserStack Automate Mobile lists no Huawei phone (`/browsers.json` has zero Huawei entries; capture failed with "Automate lists no real Huawei Nova 11 SE on Android 12.0"); TestMu AI's list also lacks it. A Huawei held picture, if one existed, would use the Pixel 9 native Creek reference under `limits-release-creek.json` per the ruling. This did not cause the fail.
- **Play:** touch, rotation and pause failed from the same E1305 device loss; the service gave no whole log.
- **Sound:** first try failed before a session because `api-cloud.browserstack.com` DNS was transiently missing (`getaddrinfo ENOTFOUND`, `closed: upload`, recorded as an excused service fault). Retry after DNS recovery ran 2m17s and failed on the app: second 12, 26 and 40 silent (60 s, 0 underruns).
- **Long runs:** both lost the GPU once (E1305). Long 605.6 s: 0.6 fps first and last minute against 27 needed, slow frames 100% and 94.4%; memory 652 MiB of 3584 MiB, growth 19 MiB. Long-again 605.8 s: 0.6 fps both minutes against 27, slow 100% and 100%; memory 640 MiB of 3584 MiB, growth 23 MiB. Memory figures fail only because the whole log names the GPU fault.


**Look (ws14-reviewer, verdict same).** Saw: `picture,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Picture is the small CI sketch (dark ground, patterned platform, coloured sphere,
  glowing orb, posts), correct; the four long-run screens show the Creek game on its camera route
  at 03:40 and 03:43 and at 03:54 and 03:57 (river with tree, island slope with autumn trees and
  torii, river close view, island with Buddha and torii), moved between the two times of each
  run, drawn correctly with no blank or wrong colour; no scene picture exists in this row."


### galaxy-tab-a9-plus — Samsung Galaxy Tab A9 Plus, Android 14.0 (cheap-adreno, target 30 fps)

- **Elapsed:** 03:40:36 to 04:03:56 (23m20s), run by the lead under bs-app.
- **Row:** `bench/native-h2/phones/results/browserstack/galaxy-tab-a9-plus.json`.

- **picture** (1.5 min): start PASS; picture PASS

- **scene** (2.2 min): scene FAIL (the whole log names a fault: 12-22 19:43:40.545 E/Null3DSceneView(14573): NULL3D_START_FAILED on SM-X216B: EngineError: E1305: the page's GP)

- **play** (11.2 min): touch FAIL (the whole log names a fault: 12-22 19:45:17.867 I/null3d  ( 8411): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); rotation FAIL (the whole log names a fault: 12-22 19:45:17.867 I/null3d  ( 8411): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); pause FAIL (the whole log names a fault: 12-22 19:45:17.867 I/null3d  ( 8411): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)

- **sound** (3.4 min): sound FAIL (second 13 is silent)

- **long** (2.6 min): long-run FAIL (the whole log names a fault: 12-22 20:00:31.213 I/null3d  (29482): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); memory FAIL (the whole log names a fault: 12-22 20:00:31.213 I/null3d  (29482): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); frame-rate FAIL (the whole log names a fault: 12-22 20:00:31.213 I/null3d  (29482): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)

- **long-again** (2.4 min): long-run FAIL (the whole log names a fault: 12-22 20:03:00.167 I/null3d  ( 8975): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); memory FAIL (the whole log names a fault: 12-22 20:03:00.167 I/null3d  ( 8975): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); frame-rate FAIL (the whole log names a fault: 12-22 20:03:00.167 I/null3d  ( 8975): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)


**Notes.**
- **Chrome reference (asked twice, refused both times):** attempt 1 session `156369ce8eb0cdb6082bff2bfdbaf038457fee5c` (01:06:17–01:09:00); attempt 2 (reproduction) session `6ac109de3158219b98eccb5e1e0fe9eae109286a` (01:10:39–01:13:24). Preflight: `secure:true, gpu:true, adapter:true`, adapter qualcomm adreno-6xx, Chrome 152.0.0.0. Held: `ok:true, ready:true, error:null, time:1, frame:61, tier:"webgpu", 960x540`. Both loads gave identical blank pictures (load-1 and load-2 SHA-256 `d1a8fb8f123765887216f4ffa1dca37b95aca9899d2d20c69504275aab9bc4f0`; read-back SHA-256 `2ad700f1bb7b1bbbdc45a0f1d51367e963f6547265858671edbc73f828b399b4`, black; variation mean 0.0000, max 0, 0.000% differ, verdict "refused: a picture is blank", `passed:false`). Device screenshot is the loading UI at 0% on black. The failed metadata JSON exists (its class check passed via saved evidence) but is not an accepted record (`variation.passed` false, no accepted picture).
- **Scene line:** failed early on the app's device fault (no game picture came from the phone; `NULL3D_START_FAILED on SM-X216B: EngineError: E1305 ... [Device] is lost`), so the runner's generic "nobody asked this phone's Chrome for its picture" text was not reached. Chrome was in fact asked twice and refused as blank. The six app sessions ran without a browser record via `round-phone-noref.sh` in the working folder (not committed) per ruling option (a); no `webgpu:false` record was made and the Pixel 9 reference was not substituted.
- **Other runs:** start passed 9,326 ms; picture passed 0.002%, mean 0.036; touch/rotation/pause failed E1305; sound failed second 13 silent; both long runs failed E1305 with the "lasted 0 s" artifact (no screenshots, 0 memory readings). The owner ruled Creek need not run on Adreno 619 phones.
- **Look:** only the picture exists (no scene or long-screen pictures); looked by ws8-reviewer.


**Look (ws8-reviewer, verdict same).** Saw: `picture`. "Only the picture exists: the small CI sketch (dark ground, patterned platform,
  coloured sphere, glowing orb, posts), correct; no fault seen; no scene or screen picture exists
  in this row."


### pixel-7 — Google Pixel 7, Android 13.0 (fast-mali, target 60 fps)

- **Elapsed:** 01:18:51 to 02:01:07 (42m16s).
- **Row:** `bench/native-h2/phones/results/browserstack/pixel-7.json`.

- **picture** (1 min): start PASS; picture PASS

- **scene** (2.5 min): scene PASS

- **play** (4.8 min): touch PASS; rotation PASS; pause PASS

- **sound** (1.8 min): sound PASS

- **long** (21 min): long-run FAIL (the run did not reach its end); memory FAIL (memory grew by 136 MiB, and at most 32 MiB may); frame-rate FAIL (the run did not measure its start and its end)

- **long-again** (11.2 min): long-run PASS; memory FAIL (memory grew by 158 MiB, and at most 32 MiB may); frame-rate FAIL (10 frames a second in the first minute, and 54 are needed)


**Notes.**
- **Picture/play/sound:** passed start 3,916 ms (Mali-G710), picture 0.000% mean 0.000, scene 0.000% mean 0.001 against own Chrome and later reference, touch, rotation, pause, sound 60 s with 0 gaps.
- **First long run ("lasted 0 s" artifact):** memory markers reached second 600 at 17:39:37, then only GC lines until the session closed at 17:49:12; no `NULL3D_CREEK_STEADY` or end marker appeared, so long-run was recorded "did not reach its end; the run lasted 0 s, and 600 are needed" and frame-rate "did not measure its start and its end". The run's own 7.29 fps RUN_START and memory growth 136 MiB (139720 KiB; most 868124 KiB of 3670016) are still recorded.
- **Long-again:** long-run passed 600.5 s (no crash/lost device, moving picture); memory failed 158 MiB growth (161968 KiB; most 931156 KiB of 3670016); frame-rate failed 10 fps first and 16.2 fps last against 54 needed, slow frames 71.4% and 65.6% against 25%; refreshHz 90, target 60.


**Look (ws8-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha,
  torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame;
  the four long screens show the full-screen game on its camera route, two different positions,
  moved, drawn correctly (the first two before the ~586 s stop); same as the references and the
  expected game pictures."


### galaxy-tab-s10-plus — Samsung Galaxy Tab S10 Plus, Android 15.0 (fast-mali, target 60 fps)

- **Elapsed:** 02:05:04 to 02:35:11 (30m07s).
- **Row:** `bench/native-h2/phones/results/browserstack/galaxy-tab-s10-plus.json`.

- **picture** (0.9 min): start PASS; picture PASS

- **scene** (2 min): scene PASS

- **play** (2.7 min): touch PASS; rotation PASS; pause PASS

- **sound** (1.7 min): sound PASS

- **long** (11.5 min): long-run PASS; memory FAIL (memory grew by 344 MiB, and at most 32 MiB may); frame-rate FAIL (11.1 frames a second in the first minute, and 54 are needed)

- **long-again** (11.3 min): long-run PASS; memory FAIL (memory grew by 122 MiB, and at most 32 MiB may); frame-rate FAIL (11.6 frames a second in the first minute, and 54 are needed)


**Notes.**
- **First five runs passed:** start 2,508 ms, picture 0.000% mean 0.004, scene 0.000% mean 0.001 against own Chrome and later reference, touch, rotation, pause, sound 60 s with 0 gaps.
- **Long runs:** long-run passed both (600.8 s, no crash/lost device/moving picture). Memory failed both: 344 MiB then 122 MiB growth against 32 MiB (most 1390620 then 993296 KiB of 4194304). Frame-rate failed both: 11.1 then 11.6 fps first minute, 14.4 then 18.4 last, against 54; slow frames 47.7%/78.5% then 43.2%/67.9% against 25%; refreshHz 120, target 60.


**Look (ws8-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha,
  torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame;
  the four long screens show the full-screen game on the camera route, two positions, moved,
  drawn correctly; same as the references and the expected game pictures, no blank, wrong colour
  or missing content."


### pixel-9 — Google Pixel 9, Android 16.0 (fast-mali, target 60 fps)

- **Elapsed:** 02:35:48 to 03:04:36 (28m48s).
- **Row:** `bench/native-h2/phones/results/browserstack/pixel-9.json`.

- **picture** (1 min): start PASS; picture PASS

- **scene** (2.1 min): scene PASS

- **play** (1.8 min): touch PASS; rotation PASS; pause PASS

- **sound** (1.9 min): sound PASS

- **long** (11 min): long-run PASS; memory FAIL (memory grew by 81 MiB, and at most 32 MiB may); frame-rate FAIL (27.6 frames a second in the first minute, and 54 are needed)

- **long-again** (10.9 min): long-run PASS; memory FAIL (memory grew by 363 MiB, and at most 32 MiB may); frame-rate FAIL (27.6 frames a second in the first minute, and 54 are needed)


**Notes.**
- **First five runs passed:** start 2,254 ms, picture 0.000% mean 0.004, scene 0.000% mean 0.001 against own Chrome (Android 16 phone record) and later reference, touch, rotation, pause, sound 60 s with 0 gaps.
- **Long runs:** long-run passed both (600.1 s, no crash/lost device/moving picture). Memory failed both: 81 MiB then 363 MiB growth against 32 MiB (most 933808 then 1232944 KiB of 4194304). Frame-rate failed both: 27.6 fps first both runs, 43.1 then 44.2 last, against 54; slow frames 31.0% then 29.7% first against 25%, 0% last both; refreshHz 60, target 60.


**Look (ws8-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha,
  torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame;
  the four long screens show the full-screen game on the camera route, two positions, moved,
  drawn correctly; same as the references and the expected game pictures, no blank, wrong colour
  or missing content."


### galaxy-s23 — Samsung Galaxy S23, Android 13.0 (fast-adreno, target 60 fps)

- **Elapsed:** 03:09:26 to 03:39:20 (29m54s).
- **Row:** `bench/native-h2/phones/results/browserstack/galaxy-s23.json`.

- **picture** (1.1 min): start PASS; picture PASS

- **scene** (2.4 min): scene PASS

- **play** (2 min): touch FAIL (the whole log names a fault: 12-22 19:14:11.503 I/null3d  (25525): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); rotation FAIL (the whole log names a fault: 12-22 19:14:11.503 I/null3d  (25525): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); pause FAIL (the whole log names a fault: 12-22 19:14:11.503 I/null3d  (25525): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)

- **sound** (2 min): sound PASS

- **long** (11.2 min): long-run FAIL (the whole log names a fault: 12-23 06:18:24.059 I/null3d  (17248): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); memory FAIL (the whole log names a fault: 12-23 06:18:24.059 I/null3d  (17248): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); frame-rate FAIL (the whole log names a fault: 12-23 06:18:24.059 I/null3d  (17248): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)

- **long-again** (11.2 min): long-run FAIL (the whole log names a fault: 12-22 19:29:36.402 I/null3d  (32132): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); memory FAIL (the whole log names a fault: 12-22 19:29:36.402 I/null3d  (32132): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm); frame-rate FAIL (the whole log names a fault: 12-22 19:29:36.402 I/null3d  (32132): [error] NULL3D_CREEK_CONSOLE E1305: E1305: the page's GPU rejected a comm)


**Notes.**
- **First pass lines:** start 2,248 ms (Adreno 740), picture 0.002% mean 0.036, scene 0.000% mean 0.000 against own Chrome and later reference, sound 60 s with 0 gaps.
- **Play failed with GPU device loss:** touch, rotation and pause all failed; E1305 "[Device] is lost" at 19:14:11 (about 8 s after finger-ready) and again at 19:14:23; rotation report includes `still-before-rotation: CREEKERR: the GPU was lost or the engine stopped during the capture`; the service gave no whole log.
- **Long runs:** both long-runs failed: GPU lost 3 times each, screen movement 0.01% then 0.02% against 1% needed. Memory fails because the whole log names the GPU fault (growth -11 MiB, most 1050 MiB of 3584; then growth -6 MiB, most 1309 MiB of 3584). Frame-rate first/last 14.8/0 fps then 15.4/0 fps against 54; slow first 56.5% then 52.9%; **refreshHz 24**, target 60.


**Look (ws8-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha,
  torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame,
  the expected game pictures; the four long screens show the game's underwater view (turquoise
  water surface, rocks, water bed), the same frozen frame at both times in each run, a valid game
  picture with no blank, wrong colour or noise, consistent with the recorded engine end."


### galaxy-s24-ultra — Samsung Galaxy S24 Ultra, Android 14.0 (fast-adreno, target 60 fps)

- **Elapsed:** 03:43:57 to 04:25:52 (41m55s).
- **Row:** `bench/native-h2/phones/results/browserstack/galaxy-s24-ultra.json`.

- **picture** (1 min): start PASS; picture PASS

- **scene** (12.2 min): scene PASS

- **play** (3 min): touch PASS; rotation PASS; pause PASS

- **sound** (2.5 min): sound PASS

- **long** (11.8 min): long-run PASS; memory FAIL (memory grew by 205 MiB, and at most 32 MiB may); frame-rate FAIL (28.7 frames a second in the first minute, and 54 are needed)

- **long-again** (11.3 min): long-run PASS; memory FAIL (memory grew by 41 MiB, and at most 32 MiB may); frame-rate FAIL (26 frames a second in the first minute, and 54 are needed)


**Notes.**
- **First five runs passed:** start 3,327 ms (Adreno 750), picture 0.002% mean 0.036, scene 0.000% mean 0.002 against own Chrome and later reference, touch, rotation, pause, sound 60 s with 0 gaps.
- **Long runs:** long-run passed both (600.1 s, no crash/lost device/moving picture). Memory failed both: 205 MiB then 41 MiB growth against 32 MiB (most 1086888 then 912516 KiB of 4194304). Frame-rate failed both: 28.7 then 26.0 fps first, 29.9 then 29.2 last, against 54; slow frames 4.5%/0.5% then 15.1%/2.8% (within 25%); **refreshHz 30**, target 60.


**Look (ws8-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha,
  torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame;
  the four long screens show the full-screen game on the camera route, two positions, moved,
  drawn correctly; same as the references and the expected game pictures, no blank, wrong colour
  or missing content."


### galaxy-s25 — Samsung Galaxy S25, Android 15.0 (fast-adreno, target 60 fps)

- **Elapsed:** 04:30:02 to 04:57:59 (27m57s).
- **Row:** `bench/native-h2/phones/results/browserstack/galaxy-s25.json`.

- **picture** (0.7 min): start PASS; picture FAIL (refused: 1 tiles past their limits, the worst at 160,128 with 0.098% of pixels and a mean of 1.05)

- **scene** (2.1 min): scene PASS

- **play** (1.5 min): touch PASS; rotation PASS; pause PASS

- **sound** (1.7 min): sound PASS

- **long** (10.9 min): long-run PASS; memory FAIL (memory grew by 165 MiB, and at most 32 MiB may); frame-rate FAIL (29.5 frames a second in the first minute, and 54 are needed)

- **long-again** (11 min): long-run PASS; memory FAIL (memory grew by 150 MiB, and at most 32 MiB may); frame-rate FAIL (29.3 frames a second in the first minute, and 54 are needed)


**Notes.**
- **Picture failed by one tile:** start passed 1,696 ms (Adreno 830); picture "refused: 1 tiles past their limits, the worst at 160,128 with 0.098% of pixels and a mean of 1.05". The tile difference is not visible by eye (look below); the limit stands.
- **Scene/play/sound:** scene passed 0.000% mean 0.002 against own Chrome and later reference; touch, rotation, pause, sound 60 s with 0 gaps.
- **Long runs:** long-run passed both (600.1 s each). Memory failed both: 165 MiB then 150 MiB growth against 32 MiB (most 992328 then 953352 KiB of 4194304). Frame-rate failed both: 29.5 then 29.3 fps first, 29.9 then 29.6 last, against 54; slow frames 1.6%/0.2% then 2.0%/1.3% (within 25%); **refreshHz 30**, target 60.


**Look (ws8-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct (the tile 160,128 difference is not visible); scene and
  scene-later show the Creek island with Buddha, torii gate, autumn trees, waterfalls and mist
  with the water and mist moved in the later frame; the four long screens show the full-screen
  game on the camera route (the second is the close riverbank view), moved, drawn correctly; same
  as the references and the expected game pictures, no blank, wrong colour or missing content."


### galaxy-s22 — Samsung Galaxy S22, Android 12.0 (xclipse, target 60 fps)

- **Elapsed:** 05:00:07 to 05:30:59 (30m52s).
- **Row:** `bench/native-h2/phones/results/browserstack/galaxy-s22.json`.

- **picture** (1.2 min): start PASS; picture FAIL (refused: 1 tiles past their limits, the worst at 160,128 with 0.098% of pixels and a mean of 1.24)

- **scene** (2.5 min): scene FAIL (refused: 0.241% of pixels differ, and at most 0.218% may)

- **play** (2.2 min): touch PASS; rotation PASS; pause PASS

- **sound** (2 min): sound PASS

- **long** (11.4 min): long-run PASS; memory FAIL (memory grew by 258 MiB, and at most 32 MiB may); frame-rate FAIL (29.3 frames a second in the first minute, and 54 are needed)

- **long-again** (11.6 min): long-run PASS; memory FAIL (memory grew by 62 MiB, and at most 32 MiB may); frame-rate FAIL (28.6 frames a second in the first minute, and 54 are needed)


**Notes.**
- **Chrome:** no WebGPU adapter; capture wrote the `webgpu:false` record and the runner compared the game picture against the Pixel 9 fallback reference under `limits-release-creek.json` as designed.
- **Picture failed by one tile:** start passed 4,326 ms (Xclipse 920); picture "refused: 1 tiles past their limits, the worst at 160,128 with 0.098% of pixels and a mean of 1.24". Not visible by eye; limit stands.
- **Scene failed against fallback:** 0.241% of pixels differ against 0.218% allowed; 40 tiles past limits, worst 448,64 with 4.492% of pixels and mean 4.52; "this phone's Chrome offered no WebGPU, so compared with another phone"; later picture has no reference, look only.
- **Play/sound passed:** touch, rotation, pause; sound 60 s, 0 gaps.
- **Long runs:** long-run passed both (600.2 s each). Memory failed both: 258 MiB then 62 MiB growth against 32 MiB (most 1086936 then 810268 KiB of 3670016). Frame-rate failed both: 29.3 then 28.6 fps first, 28.6 then 29.3 last, against 54; slow frames 1.8%/3.8% then 3.7%/1.8% (within 25%); **refreshHz 30**, target 60.


**Look (ws8-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct (the tile 160,128 difference is not visible); scene and
  scene-later show the Creek island with Buddha, torii gate, autumn trees, waterfalls and mist
  with the water and mist moved in the later frame; the four long screens show the full-screen
  game on the camera route at 21:11 and 21:14 and at 21:23 and 21:26, two positions, moved,
  correct; same as the references and the expected game pictures."


### galaxy-s24 — Samsung Galaxy S24, Android 16.0 (xclipse, target 60 fps)

- **Elapsed:** 05:32:26 to 05:59:56 (27m30s).
- **Row:** `bench/native-h2/phones/results/browserstack/galaxy-s24.json`.

- **picture** (0.8 min): start PASS; picture FAIL (refused: 1 tiles past their limits, the worst at 160,128 with 0.098% of pixels and a mean of 1.24)

- **scene** (1.6 min): scene FAIL (refused: 0.383% of pixels differ, and at most 0.218% may)

- **play** (1.6 min): touch PASS; rotation PASS; pause PASS

- **sound** (1.7 min): sound PASS

- **long** (10.8 min): long-run PASS; memory PASS; frame-rate FAIL (29.9 frames a second in the first minute, and 54 are needed)

- **long-again** (10.9 min): long-run PASS; memory FAIL (memory grew by 332 MiB, and at most 32 MiB may); frame-rate FAIL (29.9 frames a second in the first minute, and 54 are needed)


**Notes.**
- **Chrome:** no WebGPU adapter; `webgpu:false` record; Pixel 9 fallback reference under `limits-release-creek.json`.
- **Picture failed by one tile:** start passed 2,037 ms (Xclipse 940); picture "refused: 1 tiles past their limits, the worst at 160,128 with 0.098% of pixels and a mean of 1.24". Not visible by eye; limit stands.
- **Scene failed against fallback:** 0.383% of pixels differ against 0.218% allowed; 90 tiles past limits, worst 768,96 with 8.008% of pixels and mean 8.12; "this phone's Chrome offered no WebGPU, so compared with another phone"; later picture has no reference, look only.
- **Play/sound passed:** touch, rotation, pause; sound 60 s, 0 gaps.
- **Long runs:** long-run passed both (600.1 s then 600.2 s). Memory first run PASSED (growth 24 MiB; most 902092 KiB of 3670016) but long-again failed (332 MiB growth; most 1095616 KiB), so the memory line fails. Frame-rate failed both: 29.9 fps first both, 30 fps last both, against 54; slow frames 0.1%/0% both (within 25%); **refreshHz 30**, target 60.


**Look (ws14-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct (the tile 160,128 difference is not visible); scene and
  scene-later show the Creek island with Buddha, torii gate, autumn trees, waterfalls and mist
  with the water and mist moved in the later frame; the four long screens show the full-screen
  game on the camera route at 21:41 and 21:44 and at 21:52 and 21:55 (the island overview with
  Buddha, torii, pond and trees, then the close rock ledge with autumn bushes, mist and
  waterfall), moved, correct; same as the references and the expected game pictures, no blank,
  wrong colour or missing content."


### pixel-10 — Google Pixel 10, Android 16.0 (new-powervr, target 60 fps)

- **Elapsed:** 06:17:20 to 06:46:26 (29m06s), run by the lead under bs-app.
- **Row:** `bench/native-h2/phones/results/browserstack/pixel-10.json`.

- **picture** (1 min): start PASS; picture PASS

- **scene** (2.3 min): scene FAIL (nobody asked this phone's Chrome for its picture)

- **play** (1.9 min): touch PASS; rotation PASS; pause PASS

- **sound** (1.9 min): sound PASS

- **long** (11 min): long-run PASS; memory FAIL (memory grew by 162 MiB, and at most 32 MiB may); frame-rate FAIL (26.5 frames a second in the first minute, and 54 are needed)

- **long-again** (11 min): long-run PASS; memory PASS; frame-rate FAIL (26.3 frames a second in the first minute, and 54 are needed)


**Notes.**
- **Chrome reference refused by the class check; no retry:** session `cd03509b245017be01e11be9f4cde4795246fa20`, device Google Pixel 10 Android 16.0, Chrome 152.0.0.0, preflight `adapter:true`, vendor `img-tec`, architecture `d-series` (PowerVR), class `new-powervr`, target 60. Held: `ok:true, ready:true, error:null, time:1, frame:61, tier:"webgpu", 960x540`. Two loads agreed: mean 0.0067 of 255, max 25, 0.481% pixels differ. Class check failed: same-session canvas vs `__null3dHold` read-back 0.4514% differ, mean 0.0064, max 17, classification `read-back`. Capture took 1m52s (06:00:34–06:02:26), rc=1. This is near-identical (about 16 times smaller in pixel share and 12 times smaller in mean than the D-478 class-B signature ~7.4%/mean 0.08/max 35–38; the two loads already differ by 0.48%), not D-478 class B; D-478 kept the refused picture for investigation. Other accepted round Chrome records with canvas pictures read 0/0/0 (Pixel 7, Pixel 9, Galaxy S23, S24 Ultra, S25, Tab S10 Plus); Tab A9's two loads were 0/0/0 but blank; Galaxy S22 and S24 are `webgpu:false`.
- **Run without browser record per ruling option (a):** the six app sessions ran via `round-phone-noref.sh` in the working folder (not committed); the row text "nobody asked this phone's Chrome for its picture" is inaccurate — Chrome was asked and refused by the class check. The refused capture record (`chrome-creek.png.json`) and its load-1, load-2, load-1-read-back and device PNGs stay in the working evidence folder (not committed). No `webgpu:false` record was made and the Pixel 9 reference was not substituted.
- **Scene line failed with two clauses:** the inaccurate missing-browser text plus **"the same time gave two different pictures"** — the two holds at 1 s (`scene` `595b767f…` and `scene-again` `29b67c84…`) differ by 0.366% of pixels, mean 0.0054, max 19. The pictures were still captured and looked by ws14-reviewer.
- **Other passes:** start 3,141 ms, picture 0.000% mean 0.043, touch, rotation, pause, sound 60 s with 0 gaps, long-run both (600.1 s).
- **Long memory/frame:** memory failed first (162 MiB growth, most 973460 KiB of 4194304) but PASSED long-again (28 MiB, most 816372 KiB); the memory line fails on the first run. Frame-rate failed both: 26.5 then 26.3 fps first, 33.3 then 33.4 last, against 54; slow frames 24.0%/3.7% then 24.9%/3.7%; refreshHz 60, target 60.


**Look (ws14-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha,
  torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame;
  the four long screens show the full-screen game on the camera route at 22:28 and 22:31 and at
  22:39 and 22:42 (Buddha, torii, pond and autumn tree, then trees, stream and cliff edge),
  moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong
  colour or missing content."


### pixel-11 — Google Pixel 11, Android 17.0 (new-powervr, target 60 fps)

- **Elapsed:** 06:46:27 to 07:14:54 (28m27s), run by the lead under bs-app.
- **Row:** `bench/native-h2/phones/results/browserstack/pixel-11.json`.

- **picture** (0.9 min): start PASS; picture PASS

- **scene** (2 min): scene FAIL (nobody asked this phone's Chrome for its picture)

- **play** (1.9 min): touch PASS; rotation PASS; pause PASS

- **sound** (1.8 min): sound PASS

- **long** (10.9 min): long-run PASS; memory FAIL (memory grew by 302 MiB, and at most 32 MiB may); frame-rate FAIL (26.7 frames a second in the first minute, and 54 are needed)

- **long-again** (10.9 min): long-run PASS; memory FAIL (memory grew by 125 MiB, and at most 32 MiB may); frame-rate FAIL (24.2 frames a second in the first minute, and 54 are needed)


**Notes.**
- **Chrome reference refused by the class check; no retry:** session `e53bc3d7d524aea968754a20e4e09d97c2862b8d`, device Google Pixel 11 Android 17.0, Chrome 152.0.0.0, preflight `adapter:true`, vendor `img-tec`, architecture empty (PowerVR), class `new-powervr`, target 60. Held: `ok:true, ready:true, error:null, time:1, frame:61, tier:"webgpu", 960x540`. Two loads agreed: mean 0.0026 of 255, max 19, 0.189% pixels differ. Class check failed: same-session canvas vs `__null3dHold` read-back 0.1792% differ, mean 0.0024, max 19, classification `read-back`. Capture took 1m35s (06:04:23–06:05:58), rc=1. Near-identical, not the D-478 class-B signature (~7.4%/mean 0.08/max 35–38); loads already differ by 0.19%; D-478 kept the refused picture; no retry.
- **Run without browser record per ruling option (a):** the six app sessions ran via `round-phone-noref.sh` in the working folder (not committed); the row text "nobody asked this phone's Chrome for its picture" is inaccurate — Chrome was asked and refused by the class check. The refused capture record (`chrome-creek.png.json`) and its load-1, load-2, load-1-read-back and device PNGs stay in the working evidence folder (not committed). No `webgpu:false` record or Pixel 9 substitute.
- **Scene line failed with two clauses:** inaccurate missing-browser text plus **"the same time gave two different pictures"** — the two holds at 1 s (`scene` `98353af6…` and `scene-again` `9bbfd09e…`) differ by 0.425% of pixels, mean 0.0061, max 16. Pictures looked by ws14-reviewer.
- **Other passes:** start 3,336 ms, picture 0.000% mean 0.042, touch, rotation, pause, sound 60 s with 0 gaps, long-run both (600.2 s).
- **Long memory/frame:** memory failed both: 302 MiB then 125 MiB growth against 32 MiB (most 995500 then 890260 KiB of 4194304). Frame-rate failed both: 26.7 then 24.2 fps first, 41.1 then 40.9 last, against 54; slow frames 30.1%/0.5% then 36.2%/0.2% (first minute over 25%, last within); refreshHz 60, target 60.


**Look (ws14-reviewer, verdict same).** Saw: `picture,scene,scene-later,long-screen-1,long-screen-2,long-again-screen-1,long-again-screen-2`. "Small CI sketch correct; scene and scene-later show the Creek island with Buddha,
  torii gate, autumn trees, waterfalls and mist with the water and mist moved in the later frame;
  the four long screens show the full-screen game on the camera route at 22:56 and 22:59 and at
  23:07 and 23:10 (Buddha, slope, pond and autumn trees, then the rock ledge, bushes and stream),
  moved, drawn correctly; same as the references and the expected game pictures, no blank, wrong
  colour or missing content."
