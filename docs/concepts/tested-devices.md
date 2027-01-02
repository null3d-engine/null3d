---
id: concepts/tested-devices
title: Tested devices
generated: true
summary: "The phones, tablets and computers that pass null3D's device tests, with the browser, the GPU path and the date of each."
---

# Tested devices

> null3D's device tests pass on these phones, tablets and computers, in the browser that each row names. The tests run on the device itself, not in an emulator.

null3D aims to support 90% of the phones, tablets and computers first sold in the last five years (as of December 2026). That is an aim, and nobody has measured the share yet. <!-- outside date -->

We support devices first sold in the last five years. Older devices may work, but we do not test them or promise that they work. The age counts from the model's first sale in any country, and the list below takes every model first sold in December 2021 or later. <!-- outside date -->

We choose the next device to test by its share of the market: its brand, its GPU family and its system version. A device that is not in these lists is not tested. That does not mean that it fails.

## What the list says

A row is here when the newest full check of that device and browser passed. The device had to pass these test pages on each [GPU path](backends.md) that the browser offers there:

- Start the engine, stop it and start it again, with threads and without.
- Read what the browser and the GPU can do.
- Upload textures, with compressed formats and smaller versions of each image.
- Compare the results of the engine's shader library with known values.
- Change the quality preset while the scene draws.
- Draw test scenes, and compare each picture with its reference. The scenes cover textures, models, animation, shadows, lights, transparency, post effects and custom shaders.

Each row gives the number of test pages and the version of null3D that ran. "After 0.3.2" means a build of the engine between that release and the next one. A device leaves the list when a later run of the device tests fails or stops before its end, also when that run holds only a part of the pages. It comes back when a new full check passes. A shorter check alone does not put a device on the list. Most of the devices stand in the data centre of a service that rents out real phones, tablets and computers.

The list says nothing about speed, because the test scenes are small. [Phones](../guides/phones.md) shows how to build a scene that runs well on a phone.

Some models are sold with different amounts of memory under one name. A large game can run on one and fail on the other. The Memory column gives the size of the device that ran, or the sizes that the model is sold with.

## Devices that pass

### Phones

| Device | Memory | System | Browser | GPU paths | Pages passed | Last pass | null3D | Where it ran |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| iPhone 14 | 6 GB | iOS 18.0 | Safari 18.0 | WebGL2 | 30 of 31 ([note](#a-known-failure)) | 20 December 2026 | After 0.3.2 (`92e580adc`) | Real device at BrowserStack |

### Tablets

| Device | Memory | System | Browser | GPU paths | Pages passed | Last pass | null3D | Where it ran |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Galaxy Tab S11 (SM-X730) | 12 GB | Android 16 | Chrome 152.0.7977.54 | WebGPU, compatibility mode, WebGL2 | 137 of 137 | 13 October 2026 | Before 0.1 (`1630e41c4`) | Real device at BrowserStack |

### Computers

| Device | Memory | System | Browser | GPU paths | Pages passed | Last pass | null3D | Where it ran |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Mac | Not known | macOS Tahoe | Safari 26.4 | WebGPU, compatibility mode, WebGL2 | 137 of 137 | 13 October 2026 | Before 0.1 (`1630e41c4`) | Real device at BrowserStack |

## A known failure

One test page starts the engine many times in frames that it then removes from the page. Safari, and every other browser on iPhones and iPads, can keep the memory of the removed frames, and a later start then fails with [E1109](../errors/E1109.md). A game that starts the engine once in its page does not meet this.

## Windows

The list has no Windows computer. Our Windows runs were on rented computers without a graphics chip, where Chrome and Edge drew with the processor. So the gap says nothing against null3D on Windows: no Windows computer with a graphics chip has run the device tests.
