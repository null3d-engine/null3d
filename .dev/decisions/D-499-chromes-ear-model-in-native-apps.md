# D-499: A native app uses Chrome's ear model for sounds from places

Status: decided and built for Android. The owner enabled it where possible. The owner listened on
headphones: the ear filters crackled on a moving sound, which Chrome's panner shares, and the owner
chose to smooth the ear filters for a moving sound in
[D-521](D-521-smooth-ear-filters-for-a-moving-sound.md). In the second listen the owner heard no crackle on the moving engine or the birds, and gave the verdict pass with notes.

Summary: A native app places sounds around the head with a copy of Chrome's HRTF model, for the 16 loudest sounds from places. Steam Audio, the strongest library found, was not clearly better: a computed listener mixed up front and back in 34.6 of 100 cases with it and in 32.5 with Chrome's model. Its data is also about twenty times as large.

## Question

On headphones, a sound from a place should seem to come from there. Browsers do that with an HRTF model, which holds how ears change a sound from each direction. Which model does a native app use?

## Rule

A library from others wins if it is clearly better. If none is, the app uses Chrome's model, so that a sketch sounds the same in the app and in the browser. These limits were set before the results:

- **Better** means at least 5 of 100 fewer cases where a listener mixes up front and back, and at least 10 fewer for a library that adds over 1 MB.
- **Cost:** panning 32 moving sounds takes at most 10% of one core, as the median and as the mean, and the slowest 1% of blocks take under half a block. If it does not, only the loudest sounds get the model.

## Data

| Measure | Chrome's model | Steam Audio 4.8.1, smooth | Steam Audio 4.8.1, nearest | Equal power |
| --- | ---: | ---: | ---: | ---: |
| Front and back mixed up, of 100 | 32.5 | 34.6 | 35.0 | 50.0 |
| Directions out of 1,152 that sound as in Chrome | 1,152 | 0 | 0 | 0 |
| Data of the ears | 245,804 bytes | 5.35 MB | 5.35 MB | none |
| Mean time of 32 sounds, of a block of 2.667 ms | 0.481 ms | 1.319 ms | 0.712 ms | 0.038 ms |

How the data was produced:

- The listener is a computer model from a published paper (Baumgartner, Majdak and Laback, 2014), with the measured ears of 93 people. With their own ears they mix up 14.5 of 100. The 95% interval of the gap between Chrome's model and Steam Audio's smooth mode is 1.3 to 3.0. The choice of method moves the gap more than that: with each model's average colour left in, Steam Audio is ahead by 1.8. So the study shows that Steam Audio is not clearly better. It does not show that Chrome's model is better.
- The directions were compared with Chrome 156.0.8078.80 in third octaves from 100 Hz to 16 kHz. The worst difference is 0.118 dB.
- The times are from a Galaxy Tab A9 Plus with Android 14, at the pace of real sound: the middle of three rounds of 60 seconds. They cover the panning alone.
- Steam Audio ran with a repair of our own. On ARM processors its smooth mode loses the time between the ears.

## Look

The first timing method ran the panning on a thread of its own that slept between blocks. On a
Galaxy Tab A9 Plus with Android 14, the ear model for all 32 sounds took 0.405 ms as the median
and 0.481 ms as the mean of each 2.667 ms block. That mean is 18% of one core against the limit
of 10%, and the slowest 1% took 1.307 ms under the limit of 1.333 ms. It fails on the median and
the mean. So the rule chose the 16 loudest sounds: a straight share gives 16 (0.24 ms) against 24
(0.36 ms).

On a Huawei Nova 11 SE with Android 12, the same method failed for the model and for its plain
control. The model took 1.490 ms as the median, 1.362 ms as the mean and 2.541 ms as the slowest
1%. The plain control took 0.204 ms as the median, 0.293 ms as the mean and 1.517 ms as the
slowest 1%, against limits of 0.267 ms for the median and mean and 1.333 ms for the slowest 1%.
The control fails the mean and the slowest 1%, so that method gave no result on that phone.

The final rule measured the real sound thread on the two phones. It gave no result: the only run
log, on the Tab A9 Plus, is empty, and there is no Nova run or judge output. Under its rule, no
result is not a pass, so it did not pass on both phones. The owner ruled: "Let's enable it where
possible." The preset gate makes it possible on a device that reaches High or Ultra, and a weaker
device pays nothing. The owner's listen on headphones is in Consequences. The High run of the
finished app on a Pixel 9 failed limits 1-3, as Consequences records.

## Decision

Chrome's model, for the 16 loudest sounds from places. The others pan by equal power. With all 32, the model took 18% of a core against the limit of 10%. By the rule the number is the largest of 24, 16, 12 and 8 that fits, and it is the same on every phone.

The model runs where the preset asks for it: on High and Ultra. Phones start on Low and tablets on
Medium. The first-run calibration of [D-489](D-489-calibration-at-first-run.md) can raise a strong
device to High, and it never tries Ultra. The game or the player can choose Ultra. A device at Low or
Medium uses equal power and never makes the filters, so it pays nothing for the model. Without this
gate the rule above would keep the model off on every phone and tablet, because no number passed on
both phones.

Rejected:

- **Steam Audio.** It is not clearly better, its data is about twenty times as large, and it takes more time.
- **Equal power for all sounds.** It sounds the same in front and behind.
- **Other libraries.** Resonance Audio has no upkeep. OpenAL Soft, libspatialaudio, the 3D Tune-In Toolkit and the BRT Library have LGPL or GPL licences, which are hard to keep in an app. Open Binaural Renderer is made for film sound and sends every sound through one shared sound field.

## Consequences

- The High and Ultra presets use the model. Phones start on Low and tablets on Medium. The first-run
  calibration can raise a strong device to High, and the game or the player can choose Ultra. A
  weaker device stays at its lighter preset and never makes the filters, so it pays nothing.
- A scene with more than 16 sounds from places differs from the browser for its quietest ones. [native-port.md](../native-port.md) says how a sound changes over.
- The model takes 8.3 MB of memory from the first sound with a place until the app ends.
- `native/third_party/chromium-audio` holds the ear measurements and the licences. Every app carries the licences.
- Only a person can judge whether a sound seems to come from its place, whether left and right feel right, and whether the model colours the sound too much. Someone listens for that on headphones.
- A High-preset run of the finished app on a Pixel 9 with Android 17 measured the cost against plain
  panning in the same run. The control's middle part passed limits 1-3: median wall time 0.1783 ms,
  mean processor time 0.1743 ms, and whole-mixer wall slowest 1% 1.0494 ms. All three 16-voice
  ear-model parts failed limits 1-3. Their median wall time was 0.6401 to 0.6973 ms, mean processor
  time 0.6059 to 0.6716 ms, and whole-mixer wall slowest 1% 1.5657 to 1.6802 ms.
- Gaps passed, 0 against 0, and the planted-stop part counted 277 gaps. The run was not broken. The
  model adds about 0.46 ms per block over plain panning, or about 0.03 ms per ear voice.
- With the control passing, shared probe overhead cannot explain the fail. Subtracting about 0.14 ms
  of shared probe overhead leaves the model median near 0.50 ms, over 0.267 ms. Whole-mixer p99
  stays over 1.333 ms.
- The owner chose to keep the ear model for the 16 loudest placed sounds on High and Ultra with this
  measured cost. Other High-capable phones remain unmeasured. On headphones the owner heard the
  ear filters place still knocks from the right place, front and back, and found no crackle on
  knocks or blasts; a moving sound with the ear filters crackled, and Chrome's panner has the
  same crackle. The owner chose to smooth the ear filters for a moving sound in
  [D-521](D-521-smooth-ear-filters-for-a-moving-sound.md). In the second listen the owner heard no
  crackle on the moving engine or the birds and gave the verdict pass with notes: the engine's front
  and back were not asked again, and the app now differs from Chrome for moving sounds on purpose.
  The record is `bench/native-h2/sound/results/d499-high-pixel9.json`, with its raw log, judge and
  trial note beside it.
- Chrome's newer code changes direction less often while a sound moves up or down. When Chrome releases it, the sound check fails, and the copy follows.
