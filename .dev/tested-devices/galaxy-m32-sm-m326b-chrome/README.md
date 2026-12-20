# Galaxy M32 (SM-M326B) in Chrome

- Device: Galaxy M32 5G (SM-M326B), 385 x 854 at 1.875x, 8 cores
- OS: Android 11
- Browser: Chrome 152.0.7977.54 (BrowserStack)
- GPU: Mali-G57 MC3
- GPU paths: compatibility mode, WebGL2
- Where: BrowserStack Automate
- Memory:

## Known issues

Stands in for the Galaxy A16 5G.
A status read can time out on this phone while its answer arrives, so the runner does not count the session lost at once ([#299](https://github.com/null3d-engine/null3d/pull/299)).
In compatibility mode, each page with a lit mesh is black here ([run](20261013-100652-smoke.md)).
The cause is in the engine's WGSL: it constructs an array of floats from changing values in one step, and the driver of this Mali GPU refuses that form.
It is no fault of Chrome, and it hits visitors, because the engine picks compatibility mode on this phone by itself ([Shaders that a Mali driver refuses](../../implementation-notes.md#shaders-that-a-mali-driver-refuses-in-compatibility-mode)).
