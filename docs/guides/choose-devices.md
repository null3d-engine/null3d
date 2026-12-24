---
id: guides/choose-devices
title: Choose the devices that your game supports
summary: "Test your game on real devices; name its browsers; exclude devices on Google Play and the App Store; let the player choose the quality."
---

# Choose the devices that your game supports

Before you publish a game, you must say where it runs. On a web page you name the browsers. In a store you tick the devices. This guide shows how to find both answers, and what each store can do.

Two things decide the answer:

| Who decides | What | Where to look |
| --- | --- | --- |
| The engine | The oldest browser, and the GPU path on each device | [Minimum browsers](../concepts/backends.md#minimum-browsers), [GPU tiers](../concepts/backends.md), [Tested devices](../concepts/tested-devices.md) |
| Your game | How much memory it needs, and how fast it runs | Your own runs on real devices |

null3D supports [devices first sold in the last five years](../concepts/backends.md#the-age-of-devices). That is the start of your list, and your own game can need more. A device in [Tested devices](../concepts/tested-devices.md) has passed the engine's tests on the paths shown, which are small scenes. It says nothing about the memory or the speed of your game.

## Pick a few devices to test

You cannot test every device. Pick ones that can prove you wrong:

- The Android phone with the least memory that you want to support.
- An Android phone that draws with WebGL2, and one that draws with WebGPU. `engine.mode.tier` names the path.
- An iPhone with the oldest iOS that you want to support. Every browser on iPhone and iPad draws with Safari's engine, so one browser there is enough for the graphics.
- A tablet, when your game runs on tablets.
- A computer with Chrome, and one with Firefox or Safari.

Know exactly which device you hold. One name can stand for phones with different memory, and for phones with a different graphics chip in another country. So write down the maker, the model code, the memory and the system version, not only the name on the box. Android shows the model code and the memory in its settings.

## Run the game for ten minutes

A phone gets warm after some minutes and then slows down. Memory can also grow while a player moves from level to level. A run of ten minutes shows both, and a run of one minute shows neither.

For a store, run the app that you will upload, not the web page. An app has other memory limits than a tab in a browser, so a run of the page proves nothing for the store. For a website, run the page in the browser that you want to name.

1. Make a production build. Serve a web page over HTTPS. Over plain HTTP on a network address, the engine falls back to WebGL2, so you would test another path ([Testing on real devices](phones.md#testing-on-real-devices)).
2. Charge the device, let it cool, and turn its battery saver off.
3. Clear the site's data, or the app's data, before the first run on a device. The engine keeps the last choice of a menu, the result of its check and the note of a crash, and all three change the level of the next start.
4. Start the game as a player would, with no switch in the address. Wait for `engine.presetChecked`, because the engine can lower the level in the first seconds.
5. Play the heaviest part of the game for ten minutes. Do not leave the page or the app.
6. Measure the first minute and the last one. Write the first figure down at once, because a game that closes takes it away.

This page code puts a measurement on the screen, where you can read it on the phone. Call `note` when play starts, and again after nine minutes:

```ts
import type { Engine } from '@null3d/engine';

/** Measures one minute of play and adds a line to `list`. */
async function note(engine: Engine, list: HTMLElement) {
  const { presentedFps, completedFps } = await engine.measure(60);
  const fps = Math.min(presentedFps, completedFps ?? presentedFps);
  const line = document.createElement('li');
  line.textContent = `${engine.mode.tier}, ${engine.mode.preset}: ${fps.toFixed(0)} frames per second`;
  list.append(line);
}
```

`completedFps` counts the frames that the GPU finished, and the lower of the two figures is what the player sees. [Performance guide](performance.md#measure) explains the other figures.

When a phone runs out of memory, it closes the tab or the app with no message. The page comes back empty or starts again. Write such an end down as "closed".

"Closed" does not say why. A fault in the graphics driver closes a game too, and it looks the same. So look for the reason:

- **An app on Android 11 or later.** The system keeps [the reason of each end](https://developer.android.com/reference/android/app/ApplicationExitInfo). With the phone on USB, `adb shell dumpsys activity exit-info <your package name>` prints the last ends, so take the one with the time of your run:
  - `LOW_MEMORY`: the phone ran out of memory, and the system closed your game to get some back.
  - `MEMORY_LIMITER`, or `OTHER` with `MemoryLimiter:AnonSwap` in its description: your game used more than [Android 17 gives one app](https://developer.android.com/about/versions/17/behavior-changes-all) on a phone with this much memory. First make the game smaller, because a phone with more memory only moves the limit.
  - Signal 9 (`SIGKILL`): perhaps memory, perhaps something else. Some phones do not know the reason `LOW_MEMORY` and report this instead.
- **A web page.** The browser gives no reason, so it stays unknown. A lighter level, a lighter scene or a phone with more memory can show whether memory is the cause.

## Write down what you saw

Keep one line for each run. The lines below are examples, not real runs:

| Device | Memory | System and browser | Path and level | First minute | Last minute | Game and engine version | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Maker A, model A-100 | 8 GB | Android 15, Chrome | WebGPU, Medium | 60 | 55 | 1.2, 0.3.2 | Works |
| Maker B, model B-20 | 6 GB | Android 14, Chrome | WebGL2, Low | 41 | 22 | 1.2, 0.3.2 | Too slow |
| Maker B, model B-20 | 6 GB | Android 14, our app | WebGPU, Low | 52 | 47 | 1.2, 0.3.2 | Works |
| Maker B, model B-10 | 4 GB | Android 14, our app | WebGPU, Low | 38 | | 1.2, 0.3.2 | Closed after 4 minutes, `LOW_MEMORY` |
| Maker C, model C-7 | 4 GB | Android 13, Chrome | WebGL2, Low | 45 | | 1.2, 0.3.2 | Not known: the connection broke |

Choose the lowest frame rate that your game accepts before you test. 30 frames per second is a common choice for a slow game, and a fast one needs more.

Read the table with care:

- **Works** needs the full ten minutes, at your lowest frame rate or above in the last minute.
- **Too slow** is a failure, even when the game never closes. A game that stays open at two frames per second cannot be played, so do not name that device as supported.
- **Closed** needs a second run that ends the same way at the same level. After a crashed start, the engine starts one level lower ([Starts that crashed the tab](../concepts/quality-presets.md#starts-that-crashed-the-tab)). So look at the level before you compare the two runs.
- **Not known** is an honest answer. A lost connection or a rented phone that went away proves nothing about your game.
- An [engine error](debugging.md#where-problems-appear) is no reason to exclude a device. Report it to null3D, because a later version can repair it.
- A result belongs to one version of the game and the engine. Repeat the closed and the slow runs after an update, and take an exclusion back when it is no longer needed.
- Three devices are three facts. They are not a promise for all phones with the same name, the same chip or the same memory.

When a device is too slow or closes the game, try to make the game lighter first. [Phones and tablets](phones.md#use-less-memory) shows how to use less memory, and the [Performance guide](performance.md) how to find the slow part. An excluded device is a lost player.

## Name the browsers

A web page has no store in front of it, so the page itself must tell the player.

Name the browsers from the engine's [minimum versions](../concepts/backends.md#minimum-browsers), and add what your game needs, such as "a phone with 6 GB of memory". A browser cannot check that line for you. Safari does not tell a page how much memory the device has, and Chrome gives a [rounded figure](https://developer.mozilla.org/en-US/docs/Web/API/Device_Memory_API).

When a browser cannot run the engine, `createEngine` fails with an error code. Show your own message then:

```ts
import { createEngine, EngineError } from '@null3d/engine';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
try {
  await createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) });
} catch (error) {
  if (!(error instanceof EngineError)) throw error;
  const note = document.createElement('p');
  note.textContent =
    error.code === 'E1303' || error.code === 'E1306'
      ? 'This browser is too old for the game. Please update it, and on an iPhone or iPad update the system.'
      : 'The game cannot start in this browser.';
  canvas.replaceWith(note);
}
```

| Code | Meaning | What the player can do |
| --- | --- | --- |
| [E1301](../errors/E1301.md) | The browser has no usable graphics device: no usable WebGPU adapter and no WebGL2 | Turn on hardware acceleration, or use another browser |
| [E1303](../errors/E1303.md) | The browser is too old | Update the browser |
| [E1306](../errors/E1306.md) | Safari's engine is older than version 18 | Update macOS, iOS or iPadOS |

Do not test for a browser's name in your code. Ask [`engine.capabilities`](../concepts/backends.md) for a feature instead.

## Publish on Google Play

This part is for a game that you ship as an Android app. Base each rule on runs of that app, not on runs of a web page in Chrome. The rules are Google's, and they can change, so read the linked pages before you decide.

Google has two places for such a rule:

- **The app's manifest** filters by the Android version and by [features of the device](https://developer.android.com/google/play/filters). The pages about the manifest name no filter for memory.
- **The device catalogue** in the Play Console excludes devices by memory, by chip or by model ([Google's help page](https://support.google.com/googleplay/android-developer/answer/7353455)).

Use the memory rule for a game that closes on small phones. Google advises the same: for "low-spec device models, consider using rules-based exclusions instead" of a list of models. The rule also covers phones that come out later.

1. Open the device catalogue of your app in the Play Console, and find the rules for exclusions.
2. Set the lowest memory. Google compares the memory that the system reports (`totalMem`), "not the branded memory". A phone sold with 4 GB reports less than that.
3. Take one of the limits between Google's own memory classes, not the exact figure of your test phone. [Google's table](https://developer.android.com/google/play/vitals) puts a "4 GB" phone between 3,200 and 4,800 MB, and a "6 GB" phone between 4,800 and 6,800 MB. Another phone of the same class can report a little less than yours.
4. Look at the list of devices that the rule shuts out before you save it.

For example, the system closes your app for low memory on phones with 4 GB, and the app works on phones with 6 GB. Both ran at the same level and with the same versions. Write such a rule only when the small phone also closes at the Low level. The rule is then "below 4,800 MB". When a phone with less memory works and one with more does not, memory is not the cause. Do not write a memory rule then.

A phone that has enough memory can still be too weak for your game. The engine reports that the scene is too heavy, and a null3D Android app shows a text that says the device is not powerful enough. To mark such a phone as not supported, use the device catalogue in the Play Console:

- A rule on the system on chip (SoC) excludes every phone with that chip. It also covers phones that come out later with the same chip.
- A manual exclusion names one model, and covers every variant of the app.

Google Play has no rule for a GPU alone. Exclusions override the manifest: a phone that the manifest allows still gets no app. They also do not apply to internal testers.

Some more facts for your decision:

- Exclude a single model only for a fault that you saw on that model. Google counts a model as the maker plus a device code, and "the marketing name is not sufficient". The exclusion also covers later variants of the model.
- Avoid a rule for a whole chip. It also shuts out new phones that carry the chip with a better driver.
- "Device exclusion rules don't apply to internal testers". So you cannot test a rule with the internal test track.
- A player who has the game and whose phone a manifest filter shuts out "will not see that an update is available". For exclusions in the Play Console, we found no such statement.
- Google measures the memory of your app on the players' phones. An app that stays above [Google's memory limits](https://developer.android.com/google/play/vitals) "may see store visibility impact starting February 15, 2027". The limits depend on the phone's memory and differ for games. <!-- outside date -->

After the release, the Play Console shows crashes and memory for each device model. Look there before you exclude more.

## Publish in the App Store

This part is for a game that you ship as an iPhone or iPad app. Base your decision on runs of that app, not on runs of a web page in Safari.

Apple has no list of models and no memory rule. An app names the lowest iOS version, and the capabilities that it needs, in the key [`UIRequiredDeviceCapabilities`](https://developer.apple.com/documentation/bundleresources/information-property-list/uirequireddevicecapabilities). The App Store then "prevents customers from installing an app on a device that doesn't support the required capabilities".

Three of these values stand for the speed of a device ([Apple's table](https://developer.apple.com/support/required-device-capabilities/)):

| Value | Devices |
| --- | --- |
| `iphone-ipad-minimum-performance-a12` | iPhone XS and XR and later, and iPads of the same class |
| `iphone-performance-gaming-tier` | iPhone 15 Pro and 15 Pro Max, iPhone 16 and later, and the iPads in the row below. The iPhone 15 and 15 Plus are not in it |
| `ipad-minimum-performance-m1` | iPad Air 5th generation and later, iPad Pro 11-inch 3rd generation and later, iPad Pro 12.9-inch 5th generation and later, iPad Pro 13-inch, and the iPad mini with the A17 Pro |

Decide this before the first release. Apple writes: "For app updates, you can only maintain or relax capability requirements." You can drop a requirement later, but never add one.

There is no key for one model or one GPU. A game that is too heavy on older chips uses a performance value from the table above: pick the lowest value that your own runs show holds the game.

## Let the player choose the quality

The engine picks a quality level for the device and checks it in the first seconds. It cannot know what a player prefers: some want sharp pictures, and some want a cool phone. So give each game a settings menu with the quality level.

[A quality menu for the player](../cookbook/index.md#a-quality-menu-for-the-player) holds the whole code. These rules make it work:

- Call `quality.setPreset` in the sketch. The engine keeps the player's choice in the browser, and the next start uses it.
- Do not pass the `preset` option to `createEngine` in such a game. It wins over the player's choice at every start.
- Put "Automatic" first in the menu, which `quality.setPreset('auto')` selects. The engine then forgets the choice and runs its own level.
- Turn off the levels above `quality.highest` in the menu, because the GPU path cannot run them.
- Change the level in a menu or on a loading screen, where a short wait does not show.

A menu does not replace a test. A player whose phone closes the game at the start never sees it.

## Where to find real phones

An emulator shows neither the phone's GPU nor its heat nor its memory. These are the ways to get a real one:

- **A phone in your hand.** A cheap phone that is two or three years old often shows faults that a new expensive one hides. It is also the only phone whose heat you control.
- **The maker's test phones.** Some makers lend phones over the internet for tests. One example is Samsung's [Remote Test Lab](https://developer.samsung.com/remote-test-lab). Look on the developer site of the maker whose phones your players use.
- **A service that rents out real phones.** You steer the phone from your computer.

| Service | Good for | Know before you start |
| --- | --- | --- |
| [BrowserStack](https://www.browserstack.com/) | Web pages with [Automate](https://www.browserstack.com/automate), and apps with [App Automate](https://www.browserstack.com/app-automate), on Android and iOS. You upload the app file and read the [device's log](https://www.browserstack.com/docs/app-automate/appium/debug-failed-tests/device-logs). A tunnel lets the phone open a page on your own computer | The Windows computers that we got had no graphics chip. App Automate refused our commands to the Android system, so we could not read an app's memory from outside |
| [TestMu AI](https://www.testmuai.com/real-device-cloud/), once LambdaTest | Web pages and apps on Android and iOS. It has young phones of Xiaomi, vivo, Oppo, realme, Honor and Motorola too. We could ask the Android system for the app's memory and for the reason why it closed | Its protection against attacks refused several of our app files, and only its support can allow them. Upload your app before you count on it |
| [Firebase Test Lab](https://firebase.google.com/docs/test-lab) from Google | Apps on Android and iOS. A [game loop test](https://firebase.google.com/docs/test-lab/android/game-loop) lets the game play by itself. Runs on real Android phones [report the memory](https://firebase.google.com/docs/test-lab/android/analyzing-results) | Google will [shut it down on 30 September 2027](https://firebase.google.com/docs/test-lab/android/available-testing-devices). <!-- outside date --> The successor is the [Developer Device Platform](https://docs.cloud.google.com/developer-device-platform/device-run/migrate), which is a preview today. Its overview names tests for apps only. We have not used either of them yet |

We used BrowserStack and TestMu AI for null3D ourselves. The prices are on the services' own pages.

What we learned on rented phones:

- Ask the system for the memory of the phone that you got. One name can stand for two sizes, and the service's list does not always say which one you get.
- A rented phone is often emptier and cooler than a player's phone. A good run there proves that the game opens and fits in the memory. It does not prove the speed on a warm phone.
- A session can end by itself, and a tunnel can lose a file. Repeat the run before you call it a failure of your game.

## Related pages

- [Phones and tablets](phones.md): memory, heat and the pixel ratio.
- [Tested devices](../concepts/tested-devices.md): the devices that pass the engine's tests.
- [GPU tiers and backends](../concepts/backends.md): the GPU paths and the minimum browsers.
- [Deploying](deploying.md): the production build and its headers.
- [Quality presets](../concepts/quality-presets.md): how the engine chooses a level.
