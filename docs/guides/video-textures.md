---
id: guides/video-textures
title: Video textures
summary: "engine.registerVideo on the page and textures.fromVideo in the sketch; frame sizes and the upload budget; browser limits."
---

# Video textures

A video element lives on the page, where it plays with its own controls and sound, in the formats that the browser supports. The scene shows it on a surface. The page sends the sketch the image of each frame that the video presents, and the sketch gives the newest frame to a texture. The page's side is in [videos.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/videos.ts), and the texture side is in [textures.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/textures.ts).

<details>
<summary>Technical details: Video textures at a glance</summary>

```mermaid
flowchart LR
    video["Page:<br/>a video element plays"] -->|"engine.registerVideo:<br/>one ImageBitmap a frame"| sketch["Sketch thread:<br/>textures.fromVideo shows the newest frame"]
    sketch -->|"textures.fromVideo and texture.destroy:<br/>asks for the frames, or stops them"| video
    sketch -->|"an image to upload"| draw["Thread that draws:<br/>uploads it within the budget"]
```

</details>

## Show a video on a surface

Register the video on the page, then follow it in the sketch under the same name.

```ts
// page.ts
import { createEngine } from '@null3d/engine';

const canvas = document.querySelector('canvas')!;
const engine = await createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) });

const video = document.createElement('video');
video.src = '/clips/intro.mp4';
video.muted = true;
video.loop = true;
video.playsInline = true;
// Park the element past the page's edge; see Browser limits.
video.style.position = 'absolute';
video.style.left = '-10000px';
video.style.width = '1px';
video.style.height = '1px';
document.body.append(video);

engine.registerVideo(video, { name: 'intro', maxSize: 512 });
await video.play();
```

```ts
// sketch.ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, geometry, materials, textures }) => {
  scene.setBackground('#0b0f16');
  const camera = scene.createPerspectiveCamera({ fov: 45, position: [0, 0, 3] });
  scene.setActiveCamera(camera);
  const screen = textures.fromVideo('intro');

  scene.createMesh({
    mesh: geometry.plane({ width: 3.2, height: 1.8 }),
    material: materials.unlit({ map: screen }),
  });
});
```

The texture follows the video: pause, seek, loop and playback speed all show, because the page sends the frames that the video presents. The engine never plays, pauses or seeks the element. The video has no pixels until its first frame arrives, and until then the material draws with its color alone. A video that is paused at the call still shows, because the sketch asks for the frame that it holds then.

A page that shows a video in the scene and on the page at once runs one element and one timeline.

Stop the frames with `texture.destroy()` in the sketch, or with the function that `engine.registerVideo` returns on the page.

## Limits and errors

- A name belongs to one video. In development builds, `engine.registerVideo` throws [E1213](../errors/E1213.md) for a name that another video holds, an empty name, or a value that is not a video element.
- `maxSize` runs from 1 to 4,096 texels, and `frameRate` takes 0 or more. A value outside either range throws [E1213](../errors/E1213.md) in development builds.
- One texture follows each name. In development builds, a second `textures.fromVideo` for a name that a texture already follows throws [E1208](../errors/E1208.md). Show the one texture on every surface that needs it.

## Sizes and the upload budget

A video usually has far more texels than a surface needs. The page scales each frame down to `maxSize`, the most texels of its widest or tallest side, with the video's shape. The default is 512: a 16:9 video then gives a 512 by 288 frame of 576 KiB. Each frame uploads in its turn, within the preset's `uploadBytesPerFrame`: 2 MiB on Low, up to 16 MiB on Ultra.

| Frame | Bytes | Fits the Low preset's 2 MiB budget |
| --- | --- | --- |
| 320 by 180 | 225 KiB | yes |
| 512 by 288 | 576 KiB | yes |
| 1024 by 576 | 2.25 MiB | no, over two frames |

A frame that does not fit the budget takes more than one frame to upload, and the frames that come meanwhile are dropped. The texture then shows fewer frames a second, rather than an upload that never finishes. Keep a frame within the 2 MiB budget of the Low preset, which the lightest devices run, so that a frame goes up whole. A surface that covers a few pixels on screen does not need a large frame.

The video's own frame rate sets the cost. A 30 frames a second video uploads its frame 30 times a second, which is 17 MiB a second for a 512 by 288 frame. The `frameRate` option caps the frames that the page sends, and a call that comes sooner sends nothing.

## What a video costs while it does nothing

- A video that no texture follows sends no frames, because the sketch asks for them. A page that registers a video and never shows it pays nothing.
- A sketch that follows a name that the page never registers gets no frame, and draws with its material's color alone. The engine reports no error.
- A paused video presents no frame, so the page sends none. The engine makes no image and uploads nothing, and the texture keeps the last frame.
- Each frame is one `ImageBitmap` that the browser makes from the video. It goes into the texture that the sketch made, so the engine allocates no texture for it. The engine closes the image once the frame is on the GPU.

## Browser limits

- A browser plays the video formats that it supports, as for any video element. An H.264 MP4 file plays in the browsers that the engine runs on.
- A video with sound plays only after the user acts, unless it is muted. A refused video sends no frames, and the material draws with its color alone, with no error. Start a muted video as the example does, or play it from a click.
- A video from another origin needs `video.crossOrigin = 'anonymous'` and the server's CORS headers. Without them, the browser refuses to copy the video's pixels into an image. No frames arrive, and the texture keeps the frame it had.
- Keep the element in the page's layout, out of sight. An element that `display: none` hides may give no frame in some browsers.
- Some browsers report no frames for a video that the page never shows.
- A phone plays a video at the rate that its heat allows, and the browser may lower that rate. A video that must keep time with the scene, such as a synchronized caption track, reads the video's time in the page.

<details>
<summary>Technical details: how the page reads each frame</summary>

The page makes each frame with `createImageBitmap`, which every supported browser has, so it does not need `VideoFrame`. The page waits for the browser's report of each presented frame. Safari and Firefox cannot make a `VideoFrame` from a video element. When a browser gives no reports, the page checks the video's time on each display frame while the video plays, and stops that check while it is paused.

The page's side is in [videos.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/page/videos.ts), and the messages it sends are in [shared/videos.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/videos.ts).

</details>

## Related pages

- [Textures](../api/textures.md): `textures.fromVideo`, and the upload budget of every texture.
- [Materials](../api/materials.md): `materials.unlit` for a screen that shows a video as it is.
- [Messages between sketch and page](../api/page.md): the other messages that the two threads send.
- [Quality presets](../concepts/quality-presets.md): `uploadBytesPerFrame` on each preset.
