---
id: api/environment
title: Sky, environment and fog
summary: "The background and sky; the environment map; reflection probes; the light probe grid; fog and volumetric fog; time of day."
---

# Sky, environment and fog

The environment is the light that reaches the scene from every direction, and the background is what the camera shows behind the objects. Fog hazes both with distance, the reflection probes and the light probe grid vary the light by place, and `timeOfDay` works out a day's settings together. The calls live on the scene, in the [scene module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

## The background

`setBackground` takes a color. The default background is black, or the page behind a transparent canvas. Exposure and tone mapping change the background as they change the objects: [Color management](../concepts/color-management.md#the-background).

`setBackground` also takes a [texture](textures.md). The texture fills the camera's view behind every object. It stretches to the shape of the view. A texture that loads with the default `flipY` stands upright.

<details>
<summary>Technical details: how a background texture draws</summary>

The engine samples it with the texture's own filter and ignores its alpha. The texture draws behind every object, in the pixels that no object covers.

</details>

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  scene.setBackground('#20242a'); // shows until the picture is on the GPU
  scene.setBackground(await assets.loadTexture('/tex/sky.jpg'));
  return {};
});
```

The color set before a texture shows until the texture's texels are on the GPU, and again if you destroy the texture. A later color takes the place of the texture. The [background module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts) draws both.

### Environments, cube maps and the sky

`setBackground` also takes four backgrounds that surround the scene:

- An environment from [`assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment` or `assets.skyEnvironment`](assets.md#environments). It can blur.
- A cube map of six images from [`assets.loadCubemap`](assets.md#cube-maps), a sky box.
- The analytic sky: `{ sky: { sunPosition } }`, the Preetham daylight model with a sun disc and drifting clouds.
- The physical sky: `{ atmosphere: { sunPosition } }`, the earth's air lit by the sun and the moon. The same air hazes distant objects ([The physical sky](#the-physical-sky)).

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const sunset = await assets.loadEnvironment('/env/sunset.ktx2');
  scene.setEnvironment(sunset);
  // The same light behind the objects, blurred, dimmed and turned a quarter turn.
  scene.setBackground(sunset, { blur: 0.3, intensity: 0.7, rotation: [0, Math.PI / 2, 0] });
  return {};
});
```

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `intensity` | Every background but a color | 1 | The factor of the background's light, 0 or more |
| `blur` | Environments | 0 | How much the background blurs, from 0 (sharp) to 1 |
| `rotation` | Environments and cube maps | `[0, 0, 0]` | The background's turn, as Euler angles in radians in the order X, Y, Z |

An environment's map holds its light blurred for each roughness. So the background reads the level of the blur's roughness. A blurred background costs no more than a sharp one. The background and `setEnvironment` are separate: a scene can show one environment and take its light from another.

A cube map shows its six images without blur, and it does not light the scene.

The analytic sky takes these settings:

| Setting | Default | What it sets |
| --- | --- | --- |
| `sunPosition` | `[0, 0.0349, -0.9994]` | A point toward the sun. Its direction places the sun. The default puts the sun 2 degrees over the horizon, toward -Z |
| `turbidity` | 2 | The haze in the air |
| `rayleigh` | 1 | The scattering by the air's molecules, which makes the sky blue |
| `mieCoefficient` | 0.005 | The scattering by haze |
| `mieDirectionalG` | 0.8 | How much the haze scatters toward the sun, from 0 to below 1 |
| `cloudCoverage` | 0.4 | The share of the sky that clouds cover, from 0 to 1. 0 draws no clouds |
| `cloudDensity` | 0.4 | How solid the clouds are |
| `cloudElevation` | 0.5 | The height of the clouds, from 0 to 1 |
| `cloudScale` | 0.0002 | The size of the clouds' pattern. Larger values make smaller clouds |
| `cloudSpeed` | 0.00002 | How fast the clouds drift as `time` grows |
| `time` | 0 | The time in seconds that moves the clouds, such as the sketch's time |
| `showSunDisc` | true | Whether the sky shows the sun's disc. The disc shows only above the horizon |

The clouds drift by `time` times `cloudSpeed`. So a new `cloudSpeed` moves them by the change times all the `time` so far, and late in a session the clouds jump across the sky. To change their speed during play, keep `cloudSpeed` fixed and give `time` a clock of the sketch's own. Each frame adds `dt` times the factor of the speed that the sketch wants:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, page }) => {
  const sunPosition: [number, number, number] = [0, 0.2, -1];
  const sky = { sunPosition, cloudCoverage: 0.5, time: 0 };
  const background = { sky };
  let wind = 1; // the clouds' speed, as a factor of `cloudSpeed`
  page.onMessage((name, value) => {
    if (name === 'wind') wind = Number(value); // a slider on the page
  });
  return {
    onUpdate(dt) {
      sky.time += dt * wind;
      scene.setBackground(background);
    },
  };
});
```

The [volumetric clouds demo](https://github.com/null3d-engine/null3d/tree/main/examples/sea-of-cloud) drives its clouds this way from its cloud speed slider.

The quality preset's [`cloudSteps`](../concepts/quality-preset-tables.md#settings-of-each-preset) chooses which layer draws: Low and Medium draw the flat layer, and High and Ultra draw volumetric clouds, ray marched through a noise volume. Both read the same settings above, so a setting keeps its meaning when the preset changes. A `cloudSteps` of 0 draws the flat layer. The preset's [`cloudResolution`](../concepts/quality-preset-tables.md#settings-of-each-preset) sets the share of the render size that the clouds' history targets and passes take: 1 draws them at the render size, and 0.5 at half each way. A smaller share costs less to march and to keep, and the sky scales the clouds back up to the picture; scaling the history back up softens the cloud edges, which is the trade a half-size history makes. The environment maps' and planar mirrors' clouds keep their own size.

The volumetric clouds are heaped clouds. They gather in banks as wide as the flat layer's, on flat bases, and round lumps of two sizes stand on their surface. A short march toward the sun and the moon shades each cloud by the cloud in front of it, so a cloud has a lit side and a dark one.

WebGPU and WebGL2 draw the tier on High and Ultra. Compatibility mode stops at Medium. A page on Low or Medium, or in compatibility mode, draws the flat layer unless it sets `cloudSteps` above 0, with `quality.set({ cloudSteps: 32 })` or the `cloudSteps` option of `createEngine`. The tier's noise and shaders load at its first use, and a page on the flat presets downloads neither.

The frame-budget governor does not lower `cloudSteps`. A sketch that asks for the march on every preset, phones included, can register a budget with [`quality.setBudget`](quality.md#budgets-for-the-sketchs-own-systems), and set fewer steps as the budget's scale falls. The budget takes steps only while the governor runs, by default on phones and tablets.

The camera's volumetric clouds build up over frames, with or without temporal anti-aliasing. Each frame marches from a new start in each pixel and blends the march into the frames before it. A camera that holds still settles on a clean picture in 64 frames. The march then stops, so the clouds of a still view cost almost nothing.

While the camera turns, each frame marches some of the pixels, one block after another, and moves the blend of the others to where the camera now looks. The clouds stay put on screen, and a turn costs much less than a march of every pixel. Pixels that come into view march at once.

Some changes start the blend again: a cut to another place, a jump of the sky's `time`, and a sudden change of the clouds' settings, the sun or the steps. That one frame marches every pixel, and so does each cut of several in a row. Clouds whose settings change in most frames march every pixel, and after the first change the flat keys' clouds keep the last few frames.

A slow change keeps the blocks only while the sky's `time` runs and moves the clouds. Under the physical sky such a change is a sun or a moon that moves, or a `cloudCoverage` that eases by up to 0.06 in a second. While `time` stands, every such change marches every pixel, also where the camera turns. Only a camera that flies past layered clouds still marches some of them. A light that stands still does not have this cost. A page that sets a cloud setting a few times a second shows a little grain at each step, so ease the value in every frame.

A day that passes in a minute or two can show small steps of light between the blocks on a slow machine, since its blocks grow older before their next turn. Give the day more time, or set fewer `cloudSteps`, which makes the frames shorter.

Clouds that drift with a `cloudSpeed` above 0 and a running `time` never settle. They march in blocks as a turn does, under a still camera and under one that moves, and the other pixels move with the drift. The faster the clouds cross the screen, the more pixels each frame marches. The speed counts by the second, so a slow machine marches as few pixels in a frame as a fast one. Its blocks are then older, so clouds that pass close to a fast camera lag a little more there.

The first two [reflections](render.md#cost-of-a-reflection) of a scene keep a blend of their own, by the same rules. Other views, such as a second camera, march every pixel in every frame without the blend.

The clouds and the flat layer both keep their fine detail only where a pixel can show it. Near the horizon, where a pixel covers a wide patch of cloud, they draw that patch's average instead of grain. There, each cloud's soft edge widens by the detail that the pixel leaves out. Distant clouds so keep the share of the sky that the coverage gives them.

The analytic sky is drawn by [sky.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/sky.wgsl), and the volumetric clouds by [sky_volume.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/sky_volume.wgsl).

The sky's environment map takes the clouds too, with two limits. A map marches at most 16 steps. It draws them only when the page starts with `cloudSteps` above 0, because the map picks the tier's shaders at the page's start. To show clouds in reflections on WebGL2, give the `cloudSteps` option of `createEngine`.

Two more settings add a second sky, which `timeOfDay` uses to show the rising moon and to fade the moon's sky in as night falls:

| Setting | Default | What it sets |
| --- | --- | --- |
| `secondSunPosition` | `[0, 1, 0]` | A point toward the second sky's sun. The second sky has the first sky's air and clouds |
| `secondSkyWeight` | 0 | The weight of the second sky's light beside the first sky's. 0 draws no second sky and costs nothing |

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, time }) => {
  const sun: [number, number, number] = [0, 0.1, -1];
  const settings = { sunPosition: sun, turbidity: 10, rayleigh: 3, time: 0 };
  const sky = { sky: settings };
  return {
    onUpdate() {
      // The sun rises and sets, and the clouds drift with the sketch's time.
      sun[1] = 0.1 + 0.05 * Math.sin(time.now * 0.1);
      settings.time = time.now;
      scene.setBackground(sky);
    },
  };
});
```

### The physical sky

`{ atmosphere }` draws the sky of the earth's air. The air scatters the sun's light by Rayleigh scattering (its molecules) and Mie scattering (its haze), and ozone absorbs some of it. So the sky is deep blue overhead and paler near the horizon. The sun reddens as it sets, and the earth's shadow rises opposite it.

After sunset the sky keeps a twilight that fades over about 12 degrees of the sun's fall.

The same air lies between the camera and each object. It dims what lies behind it and adds the light that it scatters toward the camera, so far hills turn blue and pale, and warm toward the sun. This is the aerial perspective. It applies to every material that takes fog, before the fog.

A material with `fog: false` takes neither.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  // An evening sun over a scene whose units are meters, with the haze three times the real air's.
  scene.setBackground({
    atmosphere: { sunPosition: [0, 0.12, -1], aerialPerspective: 3, cloudCoverage: 0.3 },
  });
  scene.setEnvironment(await assets.skyEnvironment());
  scene.createDirectionalLight({ direction: [0, -0.12, 1], color: '#ffc58f', intensity: 2.5 });
  return {};
});
```

| Setting | Default | What it sets |
| --- | --- | --- |
| `sunPosition` | `[0, 0.342, -0.94]` | A point toward the sun. The default puts the sun 20 degrees over the horizon |
| `sunIntensity` | 3.6 | The sun's light above the air. The air dims it to about 3.2 for a high sun |
| `showSunDisc` | true | Whether the sky shows the sun's disc |
| `rayleigh` | 1 | The factor of the scattering by the air's molecules, which makes the sky blue |
| `haze` | 1 | The factor of the haze, which whitens the sky and glows around the sun |
| `ozone` | 1 | The factor of ozone, which keeps the twilight sky blue |
| `mieDirectionalG` | 0.8 | How much the haze scatters toward the light, from 0 to below 1 |
| `groundAlbedo` | 0.3 | The share of light that the ground under the horizon reflects |
| `altitude` | 0 | The height of the scene's y = 0 above the ground, in meters |
| `metersPerUnit` | 1 | The meters in one unit of the scene |
| `aerialPerspective` | 1 | The factor of the haze on objects: 0 for none, 1 for the real air. More makes a small scene look as large as a landscape |
| `cloudCoverage`, `cloudDensity`, `cloudElevation`, `cloudScale`, `cloudSpeed`, `time` | As the analytic sky's | The clouds, lit by the physical sky's sun, moon and sky. The preset's `cloudSteps` chooses the flat layer or the volumetric clouds, as for the analytic sky. The sky does not read the first five while `clouds` is set |
| `clouds` | none | [Layered clouds](#layered-clouds) at real heights, in place of the clouds of the five keys above |
| `moonPosition` | `[0, 1, 0]` | A point toward the moon |
| `moonIntensity` | 0 | The moon's light above the air. It lights the air as the sun does, and the sky shows its disc, lit from the sun's side. 0 draws no moon |
| `stars` | 0 | The stars' brightness. They show only where the sky is dark enough. 0 draws no stars |
| `starMap` | none | A [map of the real stars](#a-map-of-the-real-stars), in place of the stars that the sky scatters itself |
| `starTurn` | `[0, 0, 0, 1]` | The turn of the star map, as a quaternion. `timeOfDay` gives it |

A cloud in front of the sun or the moon glows around it. A thin cloud shows the disc inside a soft glow a few degrees wide. The glow fades steadily as the cloud gets thicker, and a thick cloud hides the disc and the glow. The glow takes the color and the strength of the light behind the cloud, so it grows as that light rises. It shows with flat, volumetric and layered clouds, and it needs no setting. The sky's environment map leaves the glow out, so the glow does not change the light on the scene. On Low, the analytic sky that stands in draws no such glow.

The sky's light is in the units of a directional light's intensity, so the exposure that suits the scene's lights suits the sky. It does not move a light: set the main light's direction and color with it, or take them from [`timeOfDay`](#time-of-day).

The quality setting [`physicalSky`](../concepts/quality-presets.md) is off on Low. There the analytic sky stands in, with the same sun, moon, air and clouds, matched to the physical sky's brightness. It draws the disc of the sun and the moon at the physical sky's size, a little over half as wide as in a `{ sky }` background, and as much brighter as the disc is smaller. The haze on objects stays. The first physical sky downloads its shaders, `'physical_sky'`, and the view shows the background color until its tables are drawn.

The sky lights nothing by itself. [`assets.skyEnvironment()`](assets.md#environments) makes an environment of it, which follows the sky's settings as they change: [Sky, fog and environment light](../concepts/environment.md#sky-and-backgrounds) shows how.

#### A map of the real stars

Without a map, the sky scatters stars at random. `starMap` takes a map of real ones, so the night shows true constellations, with each star's own brightness and color. [`assets.starMapFromData`](assets.md#star-maps) makes the map from a list of stars. It also takes a picture of the Milky Way, which the sky draws as a soft glow between them. `stars` sets the brightness, as for the scattered stars.

`timeOfDay` gives `starTurn`, which turns the map once a day. Its option `starLatitude` sets the latitude whose sky the night shows, and `sunRightAscension` sets the season.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, post, time }) => {
  // Sirius, Betelgeuse and Rigel: right ascension, declination, magnitude, temperature in kelvins.
  const starMap = await assets.starMapFromData([
    101.29, -16.72, -1.46, 9900, 88.79, 7.41, 0.42, 3500, 78.63, -8.2, 0.13, 12100,
  ]);
  return {
    onUpdate() {
      const day = timeOfDay(19 + time.now / 60, { model: 'physical', starLatitude: 40 });
      scene.setBackground({ atmosphere: { ...day.atmosphere, starMap } });
      post.set({ exposure: day.exposure });
    },
  };
});
```

- **The sun keeps its own path.** It stands toward -Z at noon by default, or toward +Z with `noonSide: 'south'`. The stars rise on the side where the sun rises.
- **Stars stay points.** A star has the same small size in the sky at every resolution. A lower render scale keeps that size too, until the star is about as small as one pixel of the picture. Its whole light stays the same, so a moving camera does not make it flicker.
- **The first map downloads its shaders**, `'star_map'`. The sky draws without stars until the map and its shaders are ready.
- **On Low the analytic sky stands in**, which has no stars.

#### Layered clouds

`clouds` gives the physical sky up to four layers of cloud at real heights above the ground. They draw in place of the clouds of the five cloud keys. The camera can stand under a layer, inside it or over it, so a sketch can fly over a sea of cloud at sunset.

Without `clouds`, the sky draws the clouds of the five keys, as before. To switch back, set `clouds` to `undefined`. The analytic sky has no layered clouds.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(({ scene, post, time }) => {
  // A camera 3 km up over a deck of cloud, with towers that grow and decay.
  const day = timeOfDay('goldenHour');
  post.set({ exposure: day.exposure });
  const clouds = {
    layers: [
      { kind: 'stratocumulus', base: 1500, coverage: 0.8 },
      { kind: 'cumulus', coverage: 0.3, towers: 0.4, top: 4500 },
      { kind: 'cirrus', coverage: 0.4 },
    ],
    wind: 8,
  } as const;
  return {
    onUpdate() {
      scene.setBackground({
        atmosphere: { ...day.atmosphere, altitude: 3000, time: time.now * 60, clouds },
      });
    },
  };
});
```

Each layer takes these settings. A setting left out takes its kind's default:

| Setting | Range | Default | What it sets |
| --- | --- | --- | --- |
| `kind` | `'stratus'`, `'stratocumulus'`, `'cumulus'`, `'cumulonimbus'`, `'altocumulus'`, `'cirrus'` | `'cumulus'` | The shape of the layer's clouds, their towers and their life. Cirrus is a thin sheet |
| `base` | 0 to 15,000 m | Stratus 400, stratocumulus 1,000, cumulus and cumulonimbus 1,200, altocumulus 4,500, cirrus 9,000 | The height of the layer's base above the ground |
| `thickness` | 0 to 3,000 m | Stratus 300, stratocumulus 500, cumulus 700, cumulonimbus 1,000, altocumulus 600, cirrus 0 | The depth of the layer's body. 0 makes a sheet |
| `coverage` | 0 to 1 | 0.5 | The share of the sky that the layer covers. 0 removes the layer. 1 closes the sky |
| `density` | 0 to 4 | 1 | The factor of the cloud's density. At 1, the view into a cloud's core fades to a third in each 20 m, and the cloud's shadow counts a third for each 90 m |
| `size` | 200 to 50,000 m | Stratus 6,000, stratocumulus 1,500, cumulus 2,500, cumulonimbus 15,000, altocumulus 800, cirrus 6,000 | The width of the layer's main shapes |
| `towers` | 0 to 1 | Cumulus 0.3, cumulonimbus 1, the others 0 | The share of the layer's tower cells that hold a tower, a heap of round heads that swell and shrink |
| `top` | 0 to 15,000 m | Cumulus 4,500, cumulonimbus 11,000, the others the body's top | The height of the tallest towers. A storm tower's top spreads into an anvil |
| `lifetime` | 60 to 14,400 s | Cumulonimbus 5,400, the others 1,500 | A tower's mean life in seconds of `time`: it grows, stands, frays and is replaced |
| `opacity` | 0 to 1 | Cirrus 0.5, the others 1 | A sheet's opacity |

These settings apply to every layer:

| Setting | Range | Default | What it sets |
| --- | --- | --- | --- |
| `wind` | 0 to 100 m/s | 5 | The wind's speed at the ground. Higher layers drift faster, up to twice as fast at 10 km |
| `windDirection` | 0 to 360 degrees | 90 | The direction that the wind blows toward: 0 toward -Z, 90 toward +X |
| `boil` | 0 to 4 | 1 | How fast the fine detail churns, apart from the drift |
| `growth` | 0 to 4 | 1 | The factor of the towers' clock. 0 holds every tower as it is |
| `variety` | 0 to 1 | 0.6 | How far the towers differ, and how often neighbours grow together into one mass. 0 makes every tower alike, and none joins |
| `definition` | 0 to 1 | 0.5 | How solid the clouds look: 0 keeps a soft edge that sprays as the detail moves, 1 a crisp, solid edge |
| `seed` | 0 to 4,095, a whole number | 0 | Places the pattern and the towers. Another seed gives another sky |

The sky's `time` moves the layers, as it moves the five keys' clouds. A timelapse sets `time` faster than the sketch's clock.

Where the preset's `cloudSteps` is above 0, the layers are ray marched. The march takes long steps through open air and short ones at a cloud's surface, so the round lumps there stay sharp. The preset's `cloudSteps` sets the longest step and the most steps that a ray takes. A setting from 1 to 7 draws the layers as 8 does, because fewer steps would miss thin clouds. The march reaches 60 km from the camera. The smallest lumps draw only near the camera, where a pixel can show them. They are about 20 m wide in a layer with a `size` of 2,500, and they scale with the `size`.

Past that reach, each layer draws as a flat plane at the middle of its body. A far cloud spans too few pixels to tell the two apart.

Each point of a cloud takes the sun's light through the air at its own height. The earth's shadow therefore climbs the towers after sunset. Each cloud takes the shade of the clouds between it and the sun or the moon, up to 5 km away, so a tower shades the deck beside it. The shade counts toward the one that gives the cloud more light, so the moon shades the clouds at night as the sun does by day. The clouds lose the sun's color as the shadow reaches them, and then darken with the sky. As night falls they also take the sky's glow along the horizon on the moon's side, so a sea of cloud keeps its shapes into the night. The air between the camera and a cloud hazes it toward the sky's own color, by `aerialPerspective`. Air below the horizon takes the sky just above it, so a deck seen from above is not shaded toward the dark ground.

A deck seen far along a grazing view holds more of the view than its coverage alone gives, because a ray through its gaps passes more cloud behind. The far sea therefore stands solid toward the horizon, where isolated cells would otherwise show the sky through it.

The march builds up over frames as the volumetric clouds' march does. It settles while the camera, the time and the settings hold still. Clouds that drift or grow, or a camera that moves, keep it marching.

Each frame then marches some of the pixels, one block after another, and moves the others with the wind and the camera's flight. A pixel keeps its newest march alone, so the clouds stay as sharp under a still camera as in a flight. While the sun or the moon moves, each frame marches more of the pixels, and all of them near sunrise and sunset, where the light changes fast.

Each pixel's march starts at the same place in its first step in every frame, so a crisp edge holds still instead of shimmering, and the march places a soft edge where the field puts it rather than where a step ends.

Where `cloudSteps` is 0, each layer draws as a flat plane at the middle of its body, seen from below or from above. Low and Medium set it to 0, so compatibility mode, which stops at Medium, draws the planes too unless the page raises it. The sky's environment map draws the layers as planes on every preset.

On Low, the analytic sky stands in for the physical sky. The layer that hides the most of the sky then draws as the analytic sky's flat layer.

The layered clouds shade the ground only after a call to [`setCloudShadows`](#shadows-of-the-clouds). They draw no light shafts.

The march finds each pixel's last value by its direction and one height for all the clouds: near their bases from below, and the middle of the layer from above. Clouds far from that height, such as the top of a near tower, lag a little behind a camera that flies past them fast. No one height fits a camera among the clouds: one inside a layer or beside its towers, or one with a layer over it and another under it. While that camera or the clouds move, every pixel marches in every frame. The picture stays right there, and the clouds cost their full march. The towers count up to the layer's `top`, also where no cloud reaches it, so set `top` no higher than the sky needs, or keep the camera over it.

A camera that flies fast close over or under a layer marches more pixels in each frame, since its clouds cross the screen fast. A fast flight close under a layer marches all of them, most of all under a thin layer. Keep farther below the layer, or fly slower there.

While the layers are marched, they hold 12 MB of GPU memory for the shapes of the towers and for the light around the camera. The light draws again as the clouds, the sun or the camera moves: a quarter of it in each frame of a slow change, and all of it at once after a jump. A still sky draws none of it.

The layered clouds' shaders, `'cloud_layers'`, load the first time a sky sets `clouds` on a preset that marches them. A page that never sets `clouds` downloads nothing more and draws as before.

### Shadows of the clouds

`scene.setCloudShadows(options)` lets the sky's clouds shade the scene. Each patch of shade has the shape of its cloud, lies along the sun's rays from it and drifts with it. `null` turns the shadows off, and they are off by default.

![A mountain valley under white cumulus clouds. A cloud's shade darkens the green slope, and the stony shore in front lies in the sun.](../images/api/scene/cloud-shadows.webp)

The shade of one big cloud on a slope.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(({ scene, time }) => {
  const day = timeOfDay(10, { model: 'physical' });
  const clouds = { layers: [{ kind: 'cumulus', base: 900, coverage: 0.4, size: 900 }] } as const;
  scene.createDirectionalLight(day.light);
  scene.setCloudShadows({ distance: 4000 });
  return {
    onUpdate() {
      // The wind moves the clouds, and their shadows move with them.
      scene.setBackground({ atmosphere: { ...day.atmosphere, time: time.now, clouds } });
    },
  };
});
```

| Option | Range | Default | What it sets |
| --- | --- | --- | --- |
| `intensity` | 0 to 2 | 1 | How much of the clouds' shade the scene draws. 1 is the full shade. Above 1, the shade counts the clouds as so many times deeper |
| `distance` | 1 to 1,000,000 units | 4,000 | How far from the camera the shadows reach, in every direction, up and down too. Over the last quarter they fade into one even shade |
| `height` | 1 to 50,000 m | 1,500 | The height of clouds that come from `cloudCoverage`, which has no height of its own |
| `clouds` | [Layered clouds](#layered-clouds) | none | Layers that cast the shadows in place of the sky's |
| `time` | any number of seconds | 0 | The time that moves the layers of `clouds` |

Cloud shadows fall on everything the sun lights, also where `receiveShadows` is off. The sun is the main directional light, which needs no `castShadows` for this. Custom materials, terrain and water take the shade too, and so does the sun's glint on the water. Unlit materials keep their color, and lamps keep their strength. The sky's light and the bounce light [dim as the clouds close](#the-skys-light-under-clouds).

The strength of each shadow follows from the depth of the cloud over the ground. With the sun 55 degrees high, and without the [sky's own light](#the-skys-light-under-clouds), this part of the direct sunlight is left on the ground:

| Blue sky that the cloud hides | Drawn flat | Marched layers | Marched clouds of the five keys |
| --- | --- | --- | --- |
| 10% | 93% | 99% | 98% |
| 50% | 65% | 91% | 89% |
| 90% | 33% | 74% | 69% |
| 95% | 28% | 68% | 63% |
| 99% | 20% | 57% | 51% |

Clouds draw flat where `cloudSteps` is 0, and a sheet such as `cirrus` draws flat on every preset. A marched cloud looks denser to the eye than its shadow counts, so that its surface shows. A veil of marched cloud therefore leaves most of the light. A cloud 500 m deep at a `density` of 1 leaves 16% on either path.

The map counts more depth than a flat cloud shows, by the same factor for every `kind`. Cirrus then shades more than real cirrus does. A sky with cirrus alone looks right with a lower `intensity`, such as 0.3.

Clear patches need clouds with solid middles and open sky between them. A good start is a cumulus layer with a `thickness` of 500 m, a `density` of 2, a `coverage` of 0.45 and a `size` of 500. In a mountain valley under these clouds, the slope below a big cloud keeps about 40% of the sun's direct light, and the ground in the gaps keeps all of it. Shallow, broken clouds are mostly soft edges, and their patches look pale.

Two settings change the shade. A layer's `density` changes the cloud and its shadow together. `intensity` changes the shade alone, and leaves the clouds as they are: raise it above 1 for darker patches under pale clouds, and lower it for softer ones.

Point the light the way the sky's sun shines, so that each shadow lies where the eye expects it.

A place above a cloud stays in the sun. A mountain that rises through a layer is shaded up to the cloud and lit over it.

As the sun sinks from 12 to 5 degrees above the horizon, the patches give way to one even shade, the mean of what the clouds let through. The rays then run so flat through the clouds that single patches would smear into streaks. The even shade starts far away and draws in toward the camera. It stays until the sun has set, so a closed layer of cloud holds the sun's light back at any hour. Below 5 degrees it stays as deep as it is at 5.

A golden hour under broken clouds is therefore darker than one under a clear sky, although the sun may stand in a gap. To keep its full light, lower `intensity` in those hours.

The clouds of `cloudCoverage`, on the physical sky and on the analytic sky, follow the camera like a picture on a dome. Their shadows stay on the ground. The two match near the scene's origin, and drift apart as the camera travels. Layered clouds match everywhere. On Low, the sky draws the layers as a simple picture of clouds, so there the shadows follow the layers and not that picture.

A scene that draws its own clouds, or has a color or an image as its background, can name layers for the shadows alone. Nothing draws them:

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, time }) => {
  scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 3 });
  scene.setBackground('#9fc3e6');
  const clouds = { layers: [{ kind: 'cumulus', base: 600, coverage: 0.4, size: 700 }], wind: 6 } as const;
  return {
    onUpdate() {
      scene.setCloudShadows({ clouds, time: time.now });
    },
  };
});
```

If a sketch already dims its sun by hand when clouds pass, stop that, or set a lower `intensity`. Otherwise the ground darkens twice.

The shadows come from a map of 256 x 256 texels round the main camera, so a shorter `distance` gives finer edges. At the default, a texel covers 31 m, and an edge blurs over about two of them. Give a camera that flies high a longer `distance`, because the ground under it counts too. Past the distance, the land takes the mean shade of the clouds, so under a cloudy sky far hills are as dark as near ones on average. Reflections and other views read the same map, so in them the patches also end at that distance from the main camera. The map draws again only when the clouds, the sun or the texel under the camera change. A still sky draws it once. Where `cloudSteps` is above 0, the map marches the layers. Elsewhere it takes each layer as a flat sheet, which costs less.

The code that reads the map comes with the [soft shadow edges](../concepts/shadows.md#soft-edges-that-follow-the-distance). It downloads at the first call that turns the shadows on, together with the shader that draws the map. A scene that never makes the call draws as it does without the feature. Its shader files are about 10 bytes larger, and those of a scene with soft shadow edges about 600. The lit materials then take new shaders. Until these are built, the scene draws without the shadows. An `intensity` of 0 keeps the shaders ready, so fade the shadows with `intensity` and leave `null` for a scene that has finished with them. The map uses the texture that also holds the area lights' tables and the reflection probes. The first call can make that texture larger, and the probes then capture again. Every GPU path draws the shadows. [`cloud_shadow.rs`](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/cloud_shadow.rs) draws the map.

The [volumetric fog](#fog) reads the same map: where the map's rays reach, each cell of the fog's grid takes the cloud shade at its own place, so the clouds cast broad rays and dark patches through the lit fog. Past the map's distance the fog takes the map's measured mean shade. Fog above a layer of cloud stays in the sun. Past the fog grid's `distance`, the far haze takes the cloud shade at the grid's edge, so the rays end with the grid instead of a second march. The land shades the fog only inside the sun's shadow cascades and, past them, through [a height map](#shadows-from-a-height-map). While the clouds shade the scene, the fog's grid gives up one of its slices to carry the cloud shade from the last cell to the far haze: 31 are left of Medium's 32, 63 of High's 64 and 95 of Ultra's 96. The other slices keep their places, so lamps glow as before. Only lamps in the last 6% of the fog's `distance` lose their glow, or 3% on High and 2% on Ultra with WebGPU. On WebGL2 and in compatibility mode, High and Ultra lose 6% too.

### Shadows from a height map

`scene.setHeightMap(options)` gives the engine a height map of the ground, so the sun's shadow past the last shadow cascade falls where a hill or a mountain hides the sun. A `@null3d/terrain` ground does this by itself. The shadow falls on lit surfaces past the last cascade, including water and custom materials, and the volumetric fog's light step reads the map too, so mountain shades show in the evening air.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene }) => {
  scene.createDirectionalLight({ direction: [-0.3, -0.25, -1], intensity: 3, castShadows: true,
    shadow: { distance: 150 } });
  const resolution = 256;
  const heights = new Float32Array(resolution * resolution);
  for (let row = 0; row < resolution; row++)
    for (let col = 0; col < resolution; col++) {
      const x = (col / (resolution - 1) - 0.5) * 1200;
      const z = (row / (resolution - 1) - 0.5) * 1200;
      heights[row * resolution + col] = 160 * Math.exp(-((x * x) / 18000 + (z * z) / 20000));
    }
  scene.setHeightMap({ size: 1200, resolution, heights });
  return {};
});
```

| Option | Range | Default | What it sets |
| --- | --- | --- | --- |
| `size` | more than 0 to 1,000,000 m | none | The side of the square ground, centered on the origin |
| `resolution` | 2 to 4,096 | 256 | The samples along each side. Above 256 they blend down to 256 |
| `heights` | `resolution` × `resolution` numbers | none | The heights in meters, row by row from the ground's low z corner |
| `intensity` | 0 to 1 | 1 | How much of the far shadow the sun draws, on top of the light's own `shadow.intensity`. 0 keeps the shaders ready and turns the shadow off |

`scene.setHeightMap(null)` clears the map. The terrain clears its map when it is destroyed, only while the scene still holds that map, so a later custom or terrain map stays. A scene has one map.

The shadow fills the distance past the last cascade. Inside the cascades the shadow maps draw the ground's shadows, and the height map's shadow crossfades with them over the last cascade's fade band, so overlapping shadows never brighten. It needs the light's cascades, so a light with `castShadows: false` draws none of it, and a surface with `receiveShadows: false` keeps its light. It leaves the sky's light, the reflections, the bounce light, the non-volumetric fog's sun glow and the fog past the volumetric grid's reach as they are. The `landShadowSteps` quality setting gives each ray at most 20, 24 or 32 steps from Medium to Ultra. Low sets it to 0, which draws no such shadow and loads no code for it. The steps cover only the part of the ray that the ground can shade: over the map and under its highest point. They are short near the ground and longer above it, and a ray that meets the ground stops. A scene without a height map runs no trace: its lit shaders that never join the sun's soft shadow code keep their old shadow settings and carry no trace code. The sun-join shaders and the volumetric fog shader carry the trace code and a 48-byte `SunLand` block, and a traced pixel or fog cell beyond the cascades reads the ground at the receiver and once for each step. The map uses the texture that also holds the cloud shadows, the area lights' tables and the reflection probes, in a layer of its own, and the first call loads the shaders of the sun's soft shadow edges. Until those are built the scene draws without the shadow.

### The sky's light under clouds

The sky draws its clouds bright from below, however deep they are, and `assets.skyEnvironment()` takes that brightness as light. Under a closed layer, the ground would then get far more light from the sky than on a clear day. While the cloud shadows are on, the engine lowers the sky's diffuse light to what real clouds of that cover and depth let through. The light of a [probe grid's live bounce](#a-bounce-that-follows-the-sun) loses the part of the sun that the clouds hold back, in step with the part of the ground in shade. Under small, scattered clouds it loses almost nothing, and under a half-covered sky about a fifth.

The sky's light on level ground under a cumulus layer with a `density` of 0.4, in the units of a light's intensity:

| Sky under cloud | Sun at 50°, as drawn | With cloud shadows | Sun at 15°, as drawn | With cloud shadows |
| --- | --- | --- | --- | --- |
| None | 0.28 | 0.28 | 0.18 | 0.18 |
| A quarter, 700 m deep | 0.63 | 0.62 | 0.39 | 0.38 |
| Half, 700 m deep | 0.98 | 0.86 | 0.60 | 0.48 |
| Three quarters, 700 m deep | 1.33 | 0.93 | 0.81 | 0.39 |
| Whole, 100 m deep | 0.68 | 0.67 | 0.42 | 0.40 |
| Whole, 700 m deep | 1.68 | 0.90 | 1.03 | 0.21 |
| Whole, 2,500 m deep | 1.86 | 0.71 | 1.13 | 0.10 |

Light that a cloud scatters comes from the whole sky and casts no sharp shadow. The sky's light holds that light, so the clouds' shadows then leave only the sun's straight beam, which ends under a deep cloud. Trees and walls under a closed layer cast almost no shadow, and in the gaps between clouds they cast the full one. A scene that takes no light from the sky, or whose sky is clear, has no such light, so there a cloud leaves the shares of the table under [Shadows of the clouds](#shadows-of-the-clouds).

A few small clouds and a thin veil change nothing that shows. The change grows with the part of the sky that the clouds hide, and with how deep they are. It fades out as the sun sinks below the horizon, so the night keeps its light. `intensity` scales it together with the shadows, and `null` turns both off.

The limits:

- It follows the sky's map, which takes some frames to fill. When the clouds change at once, the light eases over to them.
- It is one value for the whole view. The light in the gap between two clouds dims as much as the light under them.
- It follows the sky's own environment and the sun's part of the bounce. An ambient light, a hemisphere light, an HDRI and lamps that you set keep their strength. Dim those yourself if a storm needs it.
- Reflections still show the sky as it is drawn.
- `clouds` for the shadows alone, over a clear sky, dim the bounce. They seldom dim the sky's light, because a thick cloud over a high sun passes about as much light as a blue sky gives.

### Rules for every background

The first background of each kind downloads its shaders, `'background'`, `'sky'` or `'physical_sky'`, and the view shows the background color until they are built. [Loading screens](../guides/loading-screens.md#loading-everything-up-front) shows how to load them before the first frame.

Each call sets every option and every setting, and one left out takes its default. The settings are values, not shader builds, and the call allocates nothing. So a sketch can move the sun or turn a cube map in every frame. The engine's allocation benchmark checks it.

Each background draws behind every object, in the pixels that no object covers, and exposure and tone mapping change it with the rest of the scene. An orthographic camera's view rays are parallel, so an environment, a cube map or the sky fills its view with one color. The color set before an environment or a cube map shows until its texels are on the GPU, and again after you destroy it.

A value out of its range, `blur` on a background that is not an environment, `rotation` on a texture or the sky, or a background that was destroyed throws one of the codes in [Errors](#errors). [Sky, fog and environment light](../concepts/environment.md#sky-and-backgrounds) says how each background draws, and what it costs.

### Sky layers

`scene.setSkyLayer(description, { wgsl })` draws an add-on's own layer over the sky: the top of the sky, a second layer of clouds, an aurora or a space backdrop. The description is a [feature description](features.md): it names the feature and records at the `'background'` point, as a `'draw'`, provides `'sky'`, and draws in the `'main'`, `'scenePass'` and `'reflection'` views. The layer binds no scene resource, so a description that names a read or a write throws E1223.

![Green aurora curtains over dark pines, mirrored in a frozen lake.](../images/api/scene/aurora-sky-layer.webp)

A sky layer from the aurora add-on.

The layer's WGSL declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer` and the null3D Vite plugin builds it into the engine's sky-layer template, which owns the box around the camera, the bindings, the depth state and the blend. The layer draws right after the background, in the pixels that no object covers, on WebGPU, WebGL2 and in compatibility mode.

```ts
import { defineFeature, defineSketch } from '@null3d/engine';
import curtain from './curtain.wgsl';

export default defineSketch(({ scene, time }) => {
  scene.setBackground({ sky: { cloudCoverage: 0.1 } });
  const description = defineFeature({
    name: 'curtain',
    frame: 'background',
    kind: 'draw',
    provides: ['sky'],
    views: ['main', 'scenePass', 'reflection'],
  });
  const layer = scene.setSkyLayer(description, { wgsl: curtain, sun: 0.2 });
  return {
    onUpdate() {
      layer.set({ opacity: 0.8 + 0.2 * Math.sin(time.now) });
    },
  };
});
```

| Option | Takes | Default | What it sets |
| --- | --- | --- | --- |
| `wgsl` | Compiled WGSL that declares `fn skyLayer` | | The layer's function, from a `.wgsl` file or a tagged template literal |
| `opacity` | 0 to 1 | 1 | How much of the layer's color draws, which multiplies its coverage |
| `sun` | 0 to 1 | 0 | The share of the sun that the layer hides. The core sky dims its disc and glow by the rest |
| `refresh` | seconds | 1 | How often the sky's environment map captures a layer that its clock moves. Give 0 for a layer that stands still |

The layer's function reads one input and returns one value:

| Field | What it holds |
| --- | --- |
| `SkyLayerInput.direction` | The fragment's view ray in the world, from the camera |
| `SkyLayerInput.clouds` | The core sky's cloud coverage, density, elevation and scale, as the four numbers |
| `SkyLayerInput.time` | The sketch time in seconds |
| `SkyLayerInput.sun` | The share of the sun that the layer hides, from 0 to 1 |
| `SkyLayer.color` | The layer's linear color, which the pass tone maps with the scene's exposure |
| `SkyLayer.coverage` | How much of the pixel the layer covers, from 0 to 1. 0 draws nothing there |

A layer declares no uniforms, textures or bindings of its own: the engine binds the frame and the layer's values, and the add-on's numbers are constants in its WGSL. It draws in the camera's view, in scene passes and in reflections, and it draws nothing where the background draws nothing, as in a debug view. A second call replaces the layer, `set` changes its values, and `scene.clearSkyLayer()` removes it and gives the core sky its full sun back.

The layer reaches the sky's environment map as well as the background, so every place that a sky is seen shows it. A lake or a window reflects the layer, and the diffuse light that the sky gives the scene carries its color. So the layer lights the ground under it.

A fill spreads over some twenty frames, one stage a frame. A layer that its clock moves sets `refresh`, in seconds, to tell the map how often to capture it again. The map starts one fill each `refresh` seconds, so a shorter time follows a faster layer. A layer with `refresh: 0` stands still and costs one fill for each change.

<details>
<summary>Technical details: how a sky layer reaches the environment map</summary>

The engine builds the layer's WGSL a second time into the shader that fills the map's cube faces. A small pass sums a level of the map onto the nine coefficients of its diffuse light. The engine reads them back once for each fill. The read is asynchronous and runs in no frame, so nothing waits. A fill that cannot start while another runs starts on a later frame. None of this is the add-on's work, and the light matches the reflections because it comes from them. At the default of one second, that is about 20 stage draws a second.

</details>

Until the first capture of a new layer lands, the scene keeps the core sky's own light, and a frame or two passes before the map's light follows its texels. The [aurora example add-on](https://github.com/null3d-engine/null3d/tree/main/examples/addons/aurora) draws one, over a frozen lake that reflects it. The layer's contract is in [sky_layer.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/sky_layer.wgsl), and the [background module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts) draws it.

## The environment

`setEnvironment` lights the scene with an environment map from [`assets.loadEnvironment`, `assets.environmentFromData`, `assets.builtinEnvironment` or `assets.skyEnvironment`](assets.md#environments). Standard materials reflect it, sharply when smooth and blurred when rough, and take its diffuse light. `setEnvironment(null)` removes it. The background stays as `setBackground` set it.

```ts
const sunset = await assets.loadEnvironment('/env/sunset.ktx2');
scene.setEnvironment(sunset, { intensity: 0.8, rotation: [0, Math.PI / 2, 0] });
```

| Option | Default | What it sets |
| --- | --- | --- |
| `intensity` | 1 | The factor of the environment's light, 0 or more |
| `rotation` | `[0, 0, 0]` | The environment's turn, as Euler angles in radians in the order X, Y, Z |

Each call sets both options, and an option left out takes its default. The call allocates nothing, so a sketch can turn the environment in every frame. The engine's allocation benchmark checks it. A material's `envIntensity` scales the light on that material.

The scene draws without a KTX2 file's environment until its map is on the GPU. Every other map is whole in the first frame that uses it: an HDR file's, one from pixels, the built-in room's and the sky's. The sky's map follows the sky background. After a change that shows, the new light starts to blend in 20 frames later, and it is whole 20 frames after that. A smaller change waits for its next step. The scene draws without the environment again after `environment.destroy()`.

Development builds throw E1203, E1108 and E1213 for values that they refuse, and every build throws E1101 for an environment that was destroyed ([Errors](#errors)). [Sky, fog and environment light](../concepts/environment.md#environment-maps) says how the environment lights a surface, and what it costs.

## The light probe grid

`setLightProbeGrid` lights the scene with a grid of irradiance probes, so light that changes with a surface's place, bounced from colored walls or sky, reaches it. Each probe holds L1 spherical harmonics of the light that its surroundings bounce back. Standard materials read the grid per pixel, with four filtered reads each. Its light takes the place of the environment's diffuse light. The environment keeps its reflections, which a grid with a live bounce dims in shade.

A grid baked elsewhere passes in through `LightProbeGridData`, which packs its coefficients and its two masks into the texture. Each probe holds four RGB coefficients, 12 numbers: L0, then L1 along y, z and x. It also holds a validity and a sky visibility. The validity is 1 where the probe stands in open space and 0 where geometry encloses it, which stops its light leaking through the wall around it.

The sky visibility is the share of the sky that its rays reached.

A grid that a tool outside the engine baked can also come from a file: [`assets.loadLightProbeGrid`](assets.md#baked-light) reads the [baked light file](../guides/baked-light-data.md) format and gives the options below, with the texture already made. `assets.lightProbeGridFile` writes that format from a grid that `bakeProbes` made.

```ts
const grid = new LightProbeGridData(
  new Float32Array([-12, 0, -12]), // origin
  new Float32Array([1, 2, 1]), // spacing in meters
  [25, 5, 25], // probes along each axis
  baked, // 25 * 5 * 25 * 12 numbers
  valid, // one number per probe, 0 to 1
  sky, // one number per probe, 0 to 1
);
scene.setLightProbeGrid({
  texture: grid.toTexture(textures),
  origin: grid.origin,
  spacing: grid.spacing,
  counts: grid.counts,
});
```

| Option | Default | What it sets |
| --- | --- | --- |
| `texture` | required | The `rgba16float` 3D texture of the probes' coefficients and masks, from `LightProbeGridData.toTexture` |
| `origin` | required | The grid's corner of least x, y and z, in the world. This and the next two take an array or a typed array |
| `spacing` | required | The distance between probes along each axis, in meters |
| `counts` | required | The probes along each axis, each 2 or more |
| `intensity` | 1 | The factor of the grid's light, 0 or more. A factor of 0 gives none of it |
| `environmentWeight` | 1 | The share of the environment's diffuse light that the grid takes over, 0 to 1 |
| `lampIntensity` | 1 | The factor of the light that the bake took from [lamps and glowing surfaces](#lamps-and-lit-windows), 0 or more, beside `intensity`. It needs a grid baked with `liveBounce` |

`bakeProbes` bakes a grid in the browser. A ray that reaches the sky counts toward the probe's sky visibility, which the live environment's light multiplies at draw time, weighted by how much the surface faces the sky above the horizon, so a change of the hour needs no new bake.

<details>
<summary>Technical details: how the bake works</summary>

The bake casts directions from each probe with `scene.raycastBatch`, testing both faces of every triangle. A ray that meets a surface's back adds nothing to the probe.

</details>

A probe that more than half of its rays leave through back faces stands inside geometry. The bake gives it no validity, and fills it from the probes around it.

Where a ray hits a surface's front, `albedo` gives the surface's color for the reflected bounce: the surface sends back that share of the environment's light and the direct light of the scene's local lights at its normal, as a matte surface does. The bake also counts the constant emissive radiance of standard materials, and adds it even when `albedo` returns no color. The grid holds that bounce, its occlusion of the sky and which probes are enclosed. With [`liveBounce`](#a-bounce-that-follows-the-sun), the sun and the moon light the sky part of that bounce too, while [the lamps and glowing surfaces stay fixed](#lamps-and-lit-windows). On a live grid, screen-space bounce light reads the lit frame and bounces the result further.

| Option | Default | What it sets |
| --- | --- | --- |
| `box` | required | The box the probes cover, in the world, as `min` and `max` corners |
| `spacing` | 2 | The distance between probes along each axis, in meters, or one number for every axis. The grid starts at the box's least corner and takes as many probes as fit, at least two along each axis |
| `samples` | 64 | The directions cast from each probe, 8 to 1024 |
| `distance` | the box's diagonal | How far a ray reaches before it counts as the sky, in meters |
| `layers` | layer 0 | The layers whose objects the rays meet and whose local lights the bake counts, as a 32-bit mask. Put leaves, grass and what moves on other layers, so they shade no probe, and put a light on another layer so the bake leaves it out |
| `liveBounce` | `false` | Bakes a bounce that follows the hour. Turn it on for every outdoor scene with a sun |
| `environment` | none | The environment whose light a hit surface sends back. Without one, and without `liveBounce`, the bake counts no bounce from the environment; lamps and glowing surfaces still add theirs |
| `environmentOptions` | those of `scene.setEnvironment` | The intensity and rotation that `scene.setEnvironment` got, so the bounce matches the scene |
| `albedo` | none | A function that gives a hit surface's color, from the hit object, its row, the surface's normal, and whether the light comes straight from the sky. Without it, the bake holds sky visibility, validity and constant emissive radiance alone |
| `bounces` | 8 | How many surfaces the light meets before it stops, 1 to 16. [Light that bounces on](#light-that-bounces-on) says more |
| `emissive` | none | A function that gives the light of a glowing surface that the bake cannot read by itself. It takes the hit object, its row and the material of the hit part |
| `lampClearance` | 0 | How far around a lamp surfaces let its light through, in meters, for a lamp inside its own glass or lantern |

`bake.step(n)` bakes one bounce of light for up to n probes, 4 by default, and returns true once every probe holds every bounce. `bake.done` says how much is done, from 0 to `bake.total`. `bake.grid` holds the result. `bake.finish()` bakes the rest at once and returns the grid.

Bake a few probes a frame so a loading screen can show progress.

```ts
import { bakeProbes, defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets }) => {
  const environment = await assets.skyEnvironment();
  const bake = bakeProbes(scene, {
    box: { min: [-12, 0, -12], max: [12, 8, 12] },
    spacing: [1, 2, 1],
    environment,
  });
  return {
    onUpdate() {
      if (!bake.step(4)) return;
      // Then set the grid as above.
    },
  };
});
```

### A bounce that follows the sun

By day, sunlit ground and walls give much of the light in shade. Bake with `liveBounce: true` for every outdoor scene with a sun. The sun, the moon and the sky then light the bounce in each frame, and a change of the hour needs no new bake.

```ts
import { bakeProbes, defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, textures }) => {
  // Create the scene's objects first: the bake reads them.
  const grid = bakeProbes(scene, {
    box: { min: [-12, 0.5, -12], max: [12, 8, 12] },
    liveBounce: true,
    albedo: () => [0.5, 0.45, 0.4],
  }).finish();
  scene.setLightProbeGrid({
    texture: grid.toTexture(textures),
    origin: grid.origin,
    spacing: grid.spacing,
    counts: grid.counts,
  });
});
```

The grid's texture carries the mark of a live bounce, so `scene.setLightProbeGrid` needs no option for it.

The bounce adds up the scene's main directional light and its fill lights. With two directional lights, such as a sun and a moon, both light it. A light below the horizon adds nothing. With no directional light, only the sky lights the bounce. With no environment, only the sun does. Ambient and hemisphere lights give the bounce nothing.

Keep today's bake, without `liveBounce`, for a room that a fixed HDRI lights alone. That bake reads the HDRI's light from each direction. The live bake knows only how much light reaches level ground.

Without `liveBounce`, a probe stores how much of the sky it sees, but not where. The shader guesses that the hidden part lies below, as it does over open ground. Beside a wall, level surfaces then get too much sky from above and too little from below. A bake with `liveBounce` stores the sky by direction.

A bake whose rays all miss prints `null3D W1450` in a development build. Its grid is empty. Create the objects before the bake, and check its `box`, `distance` and `layers`.

Bake again when the scene's geometry or colors change. The sun, the sky and the hour need no new bake.

A small grid can bake in the page. In the two demos measured, a probe took about 0.4 ms, on a Mac with a development build. That is about 3 seconds for 7,569 probes and 8 seconds for 16,731, with one bounce. Each later bounce casts a ninth of the rays of a first live one, so seven more add about three quarters to its rays.

`step` spreads the bake over frames. The first step also builds the structure that finds what a ray hits, which took 106 to 111 ms in one of those demos. Run the first step behind the loading screen.

For a large grid, write a file with `assets.lightProbeGridFile` and load it with `assets.loadLightProbeGrid`. Give the load a later [residency group](engine.md#residency-groups), so the first picture does not wait for it. Raise `environmentWeight` from 0 to 1 to fade the light in.

The light of a live grid is an approximation. In the two demos measured, the light in shade was 34% to 45% away from exact rays on average, on rock, ground and walls. These cases miss it most:

- **A low sun in a street.** The wall next to the sun is a little too bright, and the wall across from it a little too dim. The grid knows how much sky a surface sees, and not which surfaces the sun reaches.
- **Upright rock with probes 2 m apart.** Its shade takes too much sky light. In a rocky garden, probes 1 m apart cut the average error from 45% to 31%, and the grid held seven times as many probes.
- **A closed room inside an outdoor grid.** A little sky light leaks in, also through thick walls. Give the room's surfaces `environmentDiffuse: false`, or leave the room outside the box.
- **Mirror images in shade.** A live grid takes the sky out of reflections where walls close it off, and puts the surroundings' light there. A probe holds soft light in four numbers per color, so it cannot tell a dark wall from a bright road close by. Closer probes do not change that. A puddle seen from above keeps a part of the sky that it mirrors, and one seen along a narrow lane comes out too dark. Use a [reflection probe](#reflection-probes) where the image matters. A clear coat and wet or glossy decals keep the whole reflection.
- **Surfaces outside the box.** The grid's light holds for one probe spacing past its last probes, fades out over the next spacing, and the environment lights what lies beyond. So let the box reach the ground and the walls, or they take light from a sky that they do not see. In a closed room, no probe inside the box sees the sky. The grid then does not fade out, and the probes at its edge light everything outside it. One probe that sees the sky, as through a window, is enough to make it fade out.

[Sky, fog and environment light](../concepts/environment.md#light-probe-grid) says how the live bounce works.

A texture that is not a 3D texture throws [E1222](../errors/E1222.md): make the grid's texture with `LightProbeGridData.toTexture()`. The grid takes 32 bytes of GPU memory per probe, plus a padding slice at either end of each sub-volume, and each lit pixel reads it four times. A live grid with fixed lamp or emissive bounce packs three more sub-volumes beside the probes, so its texture takes up to about twice that, and each lit pixel reads seven texels while `lampIntensity` is above 0; choose a spacing with x or y at 127 probes or fewer, or z at 34 or fewer. [Sky, fog and environment light](../concepts/environment.md#light-probe-grid) gives the grid's limits, what takes its light, and how its shaders load. The [light probe module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts) builds it.

### Light that bounces on

Light leaves a pale wall, meets the next wall and goes on from there. In a narrow lane between pale walls, that later light is a good part of all the light. `bakeProbes` follows it from surface to surface with no option to set. It needs `albedo`, which says how much light each surface sends on.

- The bake follows eight bounces, and stops sooner once a bounce adds less than a thousandth of the light. `bounces` sets another count. A page reads the grid at the same cost, whatever the count.
- Each later bounce casts the probes' own rays again, and lights the surfaces that they hit with the grid of the bounce before.
- In a bake without `liveBounce`, the environment's light bounces once, and only the light of lamps and glowing surfaces goes on. Each hit there takes the whole sky, as if nothing hid any of it, and that stands in for the later light.
- The last argument of `albedo` is true for the light that comes straight from the sky or the environment, and false for the light of lamps and later bounces. A color that also makes up for light that the bake does not see, such as light through leaves, belongs to the sky's light alone.
- Past the box, surfaces take the later light as they take the grid's own: whole for one probe spacing, and none after two. In a closed room it does not end.

A material warms [the corners of a pale surface](materials.md#warm-corners) by a formula that stands for the same light. The grid's texture says when it holds later bounces, and its light then takes the occlusion without the formula. So no corner takes that light twice. Ambient and hemisphere lights, and surfaces outside the grid, keep the formula. So does a grid baked without `liveBounce` that holds the environment's light, which bounced once.

In a room 6 m wide with white walls and no roof, exact rays gave the measure. A grid of one bounce gave the middle of a wall 81% of its light, and a grid of every bounce 101%. In a lane 4 m wide and 8 m high with plaster walls and probes 3 m apart, the wall's middle went from 80% to 99%, and its foot from 83% to 108%.

### Lamps and lit windows

`bakeProbes` counts the light of the scene's lamps and glowing surfaces. Create the lights and set the materials before the bake. No option turns the feature off as a whole; a light on a layer that `layers` leaves out gives no bounce, and no preset turns it off while a probe bake runs.

- A visible point, spot, rectangle or tube light on a layer that `layers` shares gives its direct light to every front surface that a ray hits, with the distance falloff, range window, cone and penumbra, and rectangle or tube form factor that the screen's shading uses. The bake casts a visibility ray from each hit for every local light within range, whether or not its screen shadows are on, and to the center of a rectangle or tube light, so a wall between a lamp and a surface hides its bounce. One center ray estimates a rectangle or tube light's occlusion: a blocker away from the center ray that covers only part of a wide panel changes nothing, while one across the center ray hides the whole panel. A light on a layer that `layers` leaves out adds no bounce.
- A standard material sends out its constant `emissive` color times `emissiveIntensity` from its front faces, even with no `albedo` callback. A glowing surface counts only when a probe's own ray meets its front face, so a wall hides it too. Instance batches count each hit part's own material, including a model's multi-material prefab parts and parts that share one material.
- `albedo` gives the color that reflects the lamps' light. Without it, the grid holds no reflected lamp or environment bounce.
- Visibility rays treat every surface on the bake's layers as an opaque blocker, as the probe's own rays do. Put a lamp on the room side of its glass or fixture, or put glass and non-blocking fixtures on a layer that `layers` leaves out, so they do not hide a lamp's bounce. For a lamp inside its own lantern, `lampClearance` lets the light through every surface within that distance of the lamp. Keep it shorter than the distance to the nearest wall, which would leak too.

Lamps burn at some hours only. Bake them at their full light, and set `lampIntensity` as they burn, from 0 by day to 1 at night. All the baked lamps and glowing surfaces share that one factor.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, time }) => {
  const grid = await assets.loadLightProbeGrid('/light/street.json');
  let burn = -1;
  return {
    onUpdate() {
      // The street's lamps go on and off once a minute.
      const now = Math.floor(time.now / 30) % 2;
      if (now === burn) return;
      burn = now;
      grid.lampIntensity = burn;
      scene.setLightProbeGrid(grid);
    },
  };
});
```

At a factor of 0, each lit pixel reads the grid four times, as with no lamps in it. A plain grid mixes its lamps with its other light, so it refuses any factor but 1 with [E1108](../errors/E1108.md).

In a grid with `liveBounce`, the lamp and emissive bounce stays fixed while the sky and sun scale only the white-sky bounce. A plain grid adds both into its coefficients. On a live grid, screen-space bounce light then bounces the result further.

The bake reads constant values only. A material with an `emissiveMap`, a custom material or surface function, or an unlit material sends no baked emissive radiance; a spot light's `map` and a rectangle light's image are not read. Use a constant `emissive` color and constant light color where the bounce must reach the grid, or give the surface's mean light with the bake's `emissive` function. Directional, ambient and hemisphere lights are not local lights and add no term of their own here.

Lamps add a visibility ray for each front hit and local light within range: with 64 samples and 8 lights, up to 512 extra rays per probe, about 1.9 times the primary and sky rays. On a 357-probe grid of 256 samples with live bounce and albedo, measured in Chrome on an Apple M3 Max with the GPU, the bake took 113.6 ms with no lamps, 181.4 ms with 8 unshadowed point lights (1.60 times that), 179.7 ms with 8 shadowed point lights, and 310.5 ms with 8 rectangle lights (2.73 times). Bake a large or lamp-heavy grid once and load it from a file.

## Reflection probes

`createReflectionProbe` lights the surfaces inside a box with the scene around a point, in place of the environment. A polished floor then reflects the room's walls where they stand. [Sky, fog and environment light](../concepts/environment.md#reflection-probes) says how probes capture, blend and cost.

```ts
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, input }) => {
  scene.setEnvironment(await assets.builtinEnvironment('room'));
  // The hall, and the smaller shop inside it, which wins where the boxes overlap.
  scene.createReflectionProbe({ box: { min: [-10, 0, -6], max: [10, 5, 6] }, blend: 2 });
  const shop = scene.createReflectionProbe({
    box: { min: [2, 0, -2], max: [6, 3, 2] },
    position: [4, 1.2, 0],
    blend: 0.5,
  });
  return {
    onUpdate() {
      // The shop's window display changes on a key: capture it again in a frame soon.
      if (input.wasPressed('KeyR')) shop.capture();
    },
  };
});
```

| Option | Default | What it sets |
| --- | --- | --- |
| `box` | Required | `{ min, max }`: the box that the probe lights, from its corner of least x, y and z to the opposite one, in meters in the world |
| `position` | The box's center | The point that the probe captures the scene from |
| `blend` | 1 | How far beyond the box's sides the probe fades out, in meters. The probe lights its whole box. 0 gives a hard edge |
| `intensity` | 1 | The factor of the probe's light |
| `boxProjection` | true | Reflections meet the box's sides. false reads the probe as light from far away |
| `refresh` | `'once'` | `'once'` captures when the probe is made or moved, and on `probe.capture()`. `'always'` captures again and again, one probe a frame in turns |
| `layers` | The default layer | The layers of the objects that the captures draw |
| `priority` | 0 | Where boxes overlap, the higher priority wins, then the smaller box |

`probe.set(options)` sets every option again. A new position or new layers capture again. `probe.capture()` captures again in a frame soon after the call, as after an object around the probe moved. The surfaces in its box read the new map from that frame.

Without a call, a probe that refreshes once keeps its last map.

`probe.destroy()` removes the probe. Its box takes the light of other probes or of the environment from the next frame.

A scene has at most 16 probes, and their captures take 6 of the 32 views that the scene and its [passes](render.md) share. A scene past either limit throws [E1430](../errors/E1430.md). Each view reads at most 8 probes whose boxes it sees: the highest priority first, then the smallest box. An option that probes do not take, or a call on a probe that was destroyed, throws one of the codes in [Errors](#errors).

The [probe module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/probes.ts) holds it.

## Fog

`setFog` covers every object in fog that thickens with its distance from the camera. The distance is the straight line from the camera to the point, so an object keeps its fog as the camera turns. A curve sets how the fog thickens:

- `'exponential'`, the default: an even haze. An object at distance d takes the fog color by a factor of 1 - exp(-density × d).
- `'exp2'`: thicker with the square of the distance, 1 - exp(-(density × d)²).
- `'linear'`: clear up to `near`, and hides objects from `far`, with a smooth change between them.

The fog can also thin with height, as mist lies in a valley, and glow toward the main directional light. `setFog(null)` removes the fog. The call allocates nothing, so a sketch can change the fog in every frame. The engine's allocation benchmark checks it, the volumetric fog included.

```ts
scene.setBackground('#b8c4d0');
scene.setFog({ color: '#b8c4d0', density: 0.04 });
// Mist on the ground that thins upward:
scene.setFog({ color: '#b8c4d0', density: 0.1, height: 0, heightFalloff: 0.5 });
// A low sun that lights the haze around it:
scene.setFog({ color: '#b8c4d0', density: 0.04, sunGlow: 1.5 });
```

| Option | Curves | Default | What it sets |
| --- | --- | --- | --- |
| `color` | All | the sky's color | The fog's color, in any form that `setBackground` takes. Its linear components run from 0 to 65504, so fog can be [brighter than white](../concepts/color-management.md#the-range-of-a-color). Leave it out to [take the sky's color](#fog-in-the-skys-color) |
| `curve` | All | `'exponential'` | How the fog thickens: `'exponential'`, `'exp2'` or `'linear'` |
| `density` | Exponential and exp2 | 0.01 | How fast the fog thickens, 0 or more. At 0.01, exponential fog hides about two thirds of an object 100 units away |
| `near` | Linear | 1 | The distance where the fog starts |
| `far` | Linear | 1000 | The distance from which the fog hides every object. It must be above `near` |
| `height` | All | 0 | The height where the fog has its `density`, or its `near` and `far` |
| `heightFalloff` | All | 0 | How fast the fog thins with height, 0 or more. The fog's density falls to about a third every 1 / `heightFalloff` units up, and grows below `height`. 0 keeps the fog the same at every height |
| `sunGlow` | All | 0 | How much of the main directional light the fog scatters toward the camera, 0 or more. Fog toward that light glows in its color. Fog in the physical sky's color has the sky's own glow instead |
| `sunGlowExponent` | All | 8 | How tightly the glow gathers around the light's direction, above 0. Higher values make a smaller glow |
| `background` | All | 0 | How much of the fog the sky and the background take, from 0 to 1. At 1 they take the fog of a surface at the camera's far plane, so the haze over the land continues over the sky it meets; 0 leaves them unfogged |
| `volumes` | All | none | Boxes of local mist that the volumetric fog draws inside them, each with its own density, color, soft edge and noise. Up to 8. They draw only while `volumetric` draws ([Local fog volumes](#local-fog-volumes)) |

Height fog sums the fog along each line of sight. A view down into the mist then sees thick fog, and a view up sees clear air. The sun glow takes the color and the intensity of the scene's main directional light, so it follows the light as it moves. Shadows do not block the glow.

`background` mixes the scene's fog into the sky and the background, as if they stood at the camera's far plane. The haze over the land then runs on over the sky it meets, so a scene needs no haze sheet. The clouds and the layers of the sky take the same share, so far clouds fade into the haze. It runs from 0 to 1 and defaults to 0.

An atmosphere sky already has haze of its own, thick at the horizon and clear overhead. Fog of one color that also covers the sky grays it:

- Fog of even height is full at the far plane in every direction, so the whole sky takes the `background` share, the blue overhead included.
- Leave out `color`, so the fog takes the sky's color in each direction. Or keep `background` at 0 and take the fog's color from [`timeOfDay`](#time-of-day), so the haze over the land meets the sky's color.
- Where one fog color must still blend the land's edge into the sky, use `heightFalloff` with `background`. A view up leaves the fog early, so the sky overhead keeps its blue. It then takes a share of about `density / heightFalloff` where that is small: 0.05 takes about 5%.

At 0 the background takes no fog, and the background's color or the scene's own sheets must blend the edge; [Where the land ends](../concepts/environment.md#where-the-land-ends) says how. A material created with `fog: false` keeps its color at every distance, as [Materials](materials.md#options-fixed-at-creation) says.

The engine mixes the fog into each pixel as it shades the pixel, before the tone mapping, so fog adds almost no work. The fog applies from the next frame. The `null3d::fog` module of the [shader library](../shaders/library.md#null3dfog) holds the same formulas for WGSL shaders, and the [fog module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/fog.ts) holds the engine's own code, with its curves in [fog.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/lib/fog.wgsl).

### Fog in the sky's color

A fog with a `color` keeps it under every sky. Leave `color` out, and the fog takes the color of the sky:

```ts
scene.setBackground({ atmosphere: { sunPosition: [0.3, 0.2, -0.9] } });
scene.setFog({ density: 0.002, background: 1 });
```

| Background | The fog's color |
| --- | --- |
| `atmosphere`, while the physical sky draws | The clear sky's color in each direction of the view |
| `atmosphere` on the Low preset, or with `aerialPerspective: 0` | One color of the same sky, two degrees over the horizon and beside the sun, no brighter than about the sky's mean light |
| A plain color | That color |
| `sky`, an image or a cube map | One pale haze |

Under the physical sky, the far land and the fog meet the sky's own gradient at any height. A `background` share of 1 keeps the blue overhead and the warm horizon. The glow around a low sun comes from the sky's own scattering, so `sunGlow` has no part in it. The fog's color leaves out the clouds, the stars and the sun's disc, and matches the clear sky within a few levels of 255.

Over near things the haze holds to about the sky's mean light, since the horizon can be ten times brighter at a low sun and would veil the scene. Thicker fog takes more of the sky's color, so the far edge of the land still meets the sky. The one color of the Low preset lies over near and far things alike, so it holds to that light at every distance. Under a high sun, a far edge in thick fog then stands darker than the horizon behind it: give the background a share of the fog, or give the fog a `color`.

The color needs no texture read. It adds a few dozen arithmetic operations to each fogged pixel, and the sky's color at eight heights is worked out again only when the sky, the light or the camera's height changes. A fog with a `color` of its own pays none of it.

### Volumetric fog

With `volumetric`, the main directional light and the point and spot lights light the fog through their shadows. A low sun's light falls between trees in rays, and each lamp casts a glowing cone. `volumetric: true` takes the defaults.

```ts
scene.setFog({
  color: '#56606e',
  density: 0.03,
  heightFalloff: 0.1,
  sunGlow: 0.8,
  volumetric: { intensity: 2, anisotropy: 0.7, distance: 60 },
});
```

| Option | Default | What it sets |
| --- | --- | --- |
| `intensity` | 1 | How much of the lights' light the fog scatters toward the camera, 0 or more. At 1 it scatters as much as its density gives. Raise it for bolder rays inside the `distance` |
| `anisotropy` | 0.6 | How much light the fog scatters forward, from -0.95 to 0.95. At 0 it scatters light evenly in every direction. Values toward 0.95 gather the light around the lights, as haze around a low sun does |
| `distance` | 100 | How far along the view the lit fog reaches, above 0. A shorter reach gives finer rays near the camera |

The lit fog takes the fog's `density` and `heightFalloff`, so it lights the same air that dims the objects. It takes `density` with every curve, the linear one too. While it draws, its own light of the sun replaces `sunGlow`, with the shadows. The sun's light is shaded by the sun's shadow cascades where they reach, and under `setCloudShadows` each cell of the fog reads the cloud shadow map at its place, so bright gaps and cloud shade show as rays through the lit fog. Past its `distance`, the fog still scatters the sun's light in closed form, without land shadows, under the cloud shade carried from the grid's edge, so no edge shows.

An `intensity` above 1 acts only inside the `distance`, where it makes the rays bolder. Past it, the fog scatters the light with an intensity of 1 at most, so bold rays lay no veil over the far land and the sky.

Where a sea or a plain meets the sky, set `background` to 1. The sky then takes the far light at the horizon in full, and the two meet. With `background` at 0, the far sea can end in a bright line below a darker sky. The light leaves the sky as the haze thins with height. In a haze with a `heightFalloff` of 0.0005 and a far plane at 42,000, a third of it is left 3 degrees up, and less than a hundredth 15 degrees up. The haze's layer counts as no higher than a twentieth of the distance of the far plane, also in fog of even height.

The lit fog needs HDR color. In WebGPU's compatibility mode with MSAA, turning it on moves the engine to HDR color with FXAA, as bloom does, once `fogSlices` is above 0. On a device with no HDR target, the fog keeps its sun glow. The quality setting `fogSlices` sets its detail: 32 slices on Medium, 64 on High and 96 on Ultra.

On Low it is 0, so phones draw the fog with its sun glow at no cost.

Surfaces that blend or let light through, such as water and glass, take the lit fog of the whole line of sight to the opaque surface behind them. [Sky, fog and environment light](../concepts/environment.md#volumetric-fog) says how it works and what it costs.

### Local fog volumes

`volumes` puts mist in chosen boxes while the rest of the air stays clear. Each box adds its density to the volumetric fog inside it and scatters the light of the sun and the lamps with its own color. It also dims what lies behind it, by its density. The sun's shadows and the cloud shade fall on it as they do on the fog around it. A box draws only while `volumetric` draws: with `volumetric` off, or on the Low preset, it draws nothing. The grid covers its `distance`, so a box farther than that draws only as far as the grid reaches.

```ts
scene.setFog({
  density: 0.002,
  volumetric: { distance: 120 },
  volumes: [
    { center: [4, 0.5, -30], size: [12, 3, 8], density: 0.03, color: '#d8e0ea', softness: 1, noise: 0.6, drift: [0.4, 0, 0] },
  ],
});
```

A scene sets up to 8 volumes. Each takes these options:

| Option | Default | What it sets |
| --- | --- | --- |
| `center` | `[0, 0, 0]` | The box's center in world units |
| `size` | required | The box's size along x, y and z in world units, each above 0 |
| `density` | required | The extra density inside the box, 0 or more, in the fog's density units. A thick box saturates its own light; a thin box lets the noise change its brightness |
| `color` | white | The linear color of the light the box scatters, in any form that `setBackground` takes. White scatters as much as the density dims; a tint colors the mist |
| `softness` | a quarter of the shortest side | The width in world units over which the density falls to zero inside the faces, from 0 for a hard edge to half the shortest side |
| `noise` | 0 | How uneven the mist is, 0 to 1: 0 is even, and 1 varies the density from 0.2 to 1.8 times on a noise field |
| `noiseScale` | 0.05 | The noise field's features per world unit, above 0 |
| `drift` | `[0, 0, 0]` | How fast the noise field moves in world units per second along x, y and z; positive values move it toward the positive axes |

Each volume adds a box test in each lit grid cell, and a noisy one adds a noise sample inside its box. Noise is the main cost. On an M3 Max at 1920 by 1080 on WebGPU, eight large noisy boxes add about 1.1 ms at High and 0.45 ms at Medium. Eight large boxes without noise add 0.19 ms, and one large noisy box 0.23 ms. These figures came before the mist dimmed what lies behind it, which adds a little arithmetic to each pixel. No phone was timed, so keep to one or two small noisy boxes there.

## Time of day

`timeOfDay(hours)` works out the settings of a time of day. They are the sky, the main light (the sun, or the moon at night), the fog's color and glow, an ambient light, the sky's intensity and the exposure. It takes an hour from 0 to 24, or a preset: `'afternoon'`, `'goldenHour'`, `'blueHour'` or `'night'`.

It returns plain values, which the sketch applies to its own objects. Pass its exposure to `post.set({ exposure })`, or set one of your own. At dusk and at night the default exposure shows the scene several times too dark.

A second argument takes `heading`, `noonElevation` and `noonSide`. `heading` turns the sun's path about the up axis. `noonElevation` is the noon sun's height in radians, π/3 by default. `noonSide` sets the side of the sky where the noon sun stands: `'north'`, toward -Z, by default, or `'south'`, toward +Z. A scene north of the equator takes `'south'`.

Two more options turn a [star map](#a-map-of-the-real-stars). `starLatitude` is the latitude whose stars the night shows, in degrees. It leaves the sun's path as it is. The default is the latitude of the sun's path: -30 for the default north side and noon height, or 30 for the south side at that height. `sunRightAscension` is the sun's place among the stars in degrees: 0 in March, 90 in June, 180 in September and 270 in December.

At night the sky is lit from the moon's place, a navy blue, and the sky's sun disc draws the moon. As night falls the sunset's sky fades straight into the moon's sky.

The moon stands opposite the sun, so it rises as the sun sets. The main light's intensity is 0 from sunset until the sun is 5 degrees under the horizon. In that time the light turns from the sun's place to the moon's, and the sky alone lights the scene. The moon's light then grows from 0. At dawn the same steps run in reverse. A light of your own that shines from the sun's side after sunset looks like a second sunset, so leave the glow to the sky.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, post }) => {
  const day = timeOfDay('afternoon');
  scene.setBackground({ sky: day.sky }, { intensity: day.skyIntensity });
  scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity });
  scene.createDirectionalLight(day.light);
  scene.setFog({ color: day.fog.color, density: 0.01, sunGlow: day.fog.sunGlow });
  post.set({ exposure: day.exposure });
  return {};
});
```

With `{ model: 'physical' }`, the light, the ambient light and the exposure match the physical sky, and `day.atmosphere` holds its sun, its moon and its stars. The exposure then follows the sky's light, as an eye adapts: it rises through dusk and settles at night. The moon gives its most light at midnight, where it stands highest, and fades as it sinks toward dusk and dawn.

```ts
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(async ({ scene, assets, post }) => {
  const day = timeOfDay('goldenHour', { model: 'physical' });
  scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.3 } });
  scene.setEnvironment(await assets.skyEnvironment());
  scene.createDirectionalLight(day.light);
  post.set({ exposure: day.exposure });
  return {};
});
```

A third argument is an object that the call fills, in place of making one: `timeOfDay(hour, {}, day)` writes the new settings into `day`, so a day cycle that moves the time in every frame makes no settings object and no arrays of its own.

<details>
<summary>Technical details: what the per-frame calls allocate</summary>

The browser still makes an object of each fraction that one step of the sky model hands to another step that it has not inlined, as it does in any code of this size. The engine's allocation benchmark, [bench/allocation.ts](https://github.com/null3d-engine/null3d/blob/main/bench/allocation.ts), measures both.

</details>

`emptyTimeOfDay()` makes the first such object. The [atmosphere demo](https://github.com/null3d-engine/null3d/tree/main/examples/atmosphere) passes one, and its Time of day panel runs the day in Auto or holds the hour that its dial sets in Manual.

[Sky, fog and environment light](../concepts/environment.md#time-of-day) explains each value, the presets and the sun's path, and the [time-of-day module](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts) makes the values. A value that is not a finite number, or an unknown preset, throws a `RangeError`. The [time of day demo](https://github.com/null3d-engine/null3d/tree/main/examples/time-of-day) passes a whole day over a lighthouse in 40 seconds, and lights its windows and its lamp at dusk.

## Errors

| Code | Cause |
| --- | --- |
| [E1101](../errors/E1101.md) | A call on a background, environment, probe or grid that was destroyed. |
| [E1108](../errors/E1108.md) | A number out of its range, such as a negative blend or intensity, or a box whose `min` is not below its `max`. Development builds throw it. |
| [E1203](../errors/E1203.md) | A number that is not finite. Development builds throw it. |
| [E1204](../errors/E1204.md) | A color that `setBackground` or `setFog` cannot read, or a linear component outside 0 to 65504. |
| [E1213](../errors/E1213.md) | A value that a call does not take, such as a background option on the wrong kind of background, a value that is not an environment, or a probe option that probes do not take. Development builds throw it. |
| [E1215](../errors/E1215.md) | WGSL that `setSkyLayer` cannot draw with, such as a module that the null3D Vite plugin did not compile. |
| [E1222](../errors/E1222.md) | A light-probe texture that is not a 3D texture. |
| [E1223](../errors/E1223.md) | A sky layer description that the call cannot take. |
| [E1430](../errors/E1430.md) | Past the scene's limit of 16 reflection probes. |

## Related pages

- [Sky, fog and environment light](../concepts/environment.md): how each feature works and what it costs.
- [Assets](assets.md#environments): the calls that load environments and cube maps.
- [Lights](lights.md): the directional light that the sky follows, and the lights that the fog scatters.
- [Materials](materials.md): the standard material that reads the environment.
- [Loading screens](../guides/loading-screens.md#loading-everything-up-front): loading the background and sky shaders before the first frame.
- [Baked light data](../guides/baked-light-data.md): the format of a light probe grid file.
- [The cookbook](../cookbook/index.md#a-sky-with-a-moving-sun-and-fog): a recipe for a moving sun, fog and the sky.
- [The physical sky](https://github.com/null3d-engine/null3d/tree/main/examples/atmosphere): a day over a valley of ridges under the physical sky.
- [Volumetric clouds](https://github.com/null3d-engine/null3d/tree/main/examples/sea-of-cloud): a sunset timelapse under the sky's volumetric clouds, with a panel for the hour, the wind, the clouds and the haze.
- [Sky layers](https://github.com/null3d-engine/null3d/tree/main/examples/aurora): curtains of green and violet light over a frozen lake.
- [Reflection probes](https://github.com/null3d-engine/null3d/tree/main/examples/reflection-probes): two rooms over one polished floor, each with a probe.
- [Volumetric fog](https://github.com/null3d-engine/null3d/tree/main/examples/light-shafts): sun rays in a beech wood at golden hour.
- [The environment](https://github.com/null3d-engine/null3d/tree/main/examples/environment): spheres lit by an HDR file, an EXR file, the generated sky and a computed dusk sky.

## API reference

[The API reference](reference/environment.md) lists the exported types and functions of this page, such as `FogOptions`, `bakeProbes` and `timeOfDay`, with their types and descriptions. The engine's doc comments make it. The `Scene` methods that set these values, such as `setBackground`, `setEnvironment` and `setFog`, are in [the Scene API reference](reference/scene.md#scene).
