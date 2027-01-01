# D-573: Light brighter than white on HDR screens

Status: decided. Built: the `hdrDisplay` option of `createEngine`.

Summary: On an HDR screen, the final pass gives light past white a gain after the tone curve, into a WebGPU canvas of 16-bit floats. Light up to white keeps the picture of every other screen, so a scene has one look and one set of grades. The option is off by default, and costs nothing where the screen, the browser or the GPU path cannot show it.

## Question

How do lamps and glints go past the screen's white, with the tone curves, the grading tables and the later steps that the engine has?

## Rule

- A picture up to white is the same on every screen. A scene must not need a second set of grades.
- A page that does not ask, or a device that cannot show it, pays nothing (AGENTS.md).
- The three GPU paths show the same scene. A path that lacks the canvas draws the usual picture.

## Options

| Option | Verdict |
| --- | --- |
| A gain on the tone-mapped color, from the light before the curve | Chosen. Below white the gain is 1, so nothing there moves. It works with every curve, custom ones too |
| A second tone curve made for HDR screens | Rejected. It changes the middle of the picture, and each curve and custom curve needs its pair |
| An inverse curve on the finished color | Rejected. The curves press all bright light to near white, so the pass cannot tell a lamp from a white wall |
| Bloom alone, as today | Kept beside it. Bloom spreads light and does not raise it |

## The gain

The brightest channel of the exposed light sets it. The gain is 1 up to 1.0, and rises as a smooth step over four stops to the canvas's brightest value. AgX and ACES come near white at about four stops over 1.0, so the gain takes over where the curve ends. All channels take one gain, so the hue stays the one that the curve gave.

The brightest value is 4 times white without a value of the page's own. This is a choice, not a measure: HDR screens show from about 2 to 16 times their white, by model and by brightness setting. The browser clips what the screen cannot show, and a page cannot read that limit yet.

## Later steps

| Step | What it does with light past white |
| --- | --- |
| The upscale and the sharpening | Clip at the brightest value in place of 1. The sharpening finds no room at such an edge, so it adds no halo there |
| The grading table and the color table | Grade the color divided by its brightest channel, then multiply it back. The tables cover 0 to 1 |
| The dither | Unchanged |
| A surface that keeps its display color | Takes no gain, up to its smoothed edges. A bright surface behind such an edge loses its gain in the pixels of the edge |

The first of the two steps below the whole canvas's scale draws into a target of the canvas's format, so it holds the light too.

## Which device takes it

Core WebGPU with HDR scene color, an HDR screen by the `dynamic-range: high` media query, and a browser that reads the canvas's `toneMapping` setting. The start-up probe tests the last one: it passes the setting as an object with a getter, which a browser that knows the setting reads. The version of a browser proves nothing here, since the sources disagree about Safari ([the image guide](../aaa-image.md)).

Compatibility mode is left out: it cannot multisample 16-bit floats, and a preset can move it to MSAA during play.

## Cost

| Where | Cost |
| --- | --- |
| Without the option, or where the device cannot show it | Three tests of one flag for each pixel of the final pass, and one more setup of a canvas of one pixel in the start-up probe |
| With it, on every preset | The canvas and the first step's target take 8 bytes for each pixel in place of 4. The final pass adds one logarithm and one more power function for each pixel |

The GPU time on real devices is not measured. The check is `?hdr-display=on` against `off` on one scene.

## Checked by

`tests/image/hdr-display.spec.ts` draws panels from a quarter of white to 64 times white: those up to white keep their pixels within one step of 8 bits, brighter ones get brighter, and the brightest channel of the canvas is 4 times white. It does so with sharpening, grading and bloom too. A WebGL2 page keeps every pixel. How the light looks on a real HDR screen is not checked by a test.
