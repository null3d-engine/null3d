---
id: api/reference/environment
title: "Sky, environment and fog: API reference"
generated: true
summary: "Every export of the Sky, environment and fog API, from the engine's doc comments."
---

# Sky, environment and fog: API reference

> [Sky, environment and fog](../environment.md) explains these exports. The engine's doc comments make this page.

## `AtmosphereBackground`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `AtmosphereBackground`.

The physical sky as a background: `scene.setBackground({ atmosphere: { sunPosition } })`.

| Member | Description |
| --- | --- |
| `atmosphere: AtmosphereOptions` | The physical sky's settings. |

## `AtmosphereOptions`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `AtmosphereOptions`.

The settings of the physical sky: the earth's air, with Rayleigh and Mie scattering and ozone, lit by the sun and the moon. The same air hazes distant objects (aerial perspective). A call that leaves a setting out takes its default.

| Member | Description |
| --- | --- |
| `sunPosition?: readonly [number, number, number]` | A point toward the sun. Its direction places the sun. The default is 20 degrees above the horizon toward -Z: `[0, 0.342, -0.94]`. |
| `sunIntensity?: number` | The sun's light above the air, in the units of a directional light's intensity, 0 or more. The air dims it on its way down, more as the sun sinks. The default is 3.6, which gives a high sun's light about 3.2 at the ground. |
| `showSunDisc?: boolean` | Whether the sky shows the sun's disc. The default is true. |
| `rayleigh?: number` | The factor of the scattering by the air's molecules, which makes the sky blue, 0 or more. The default is 1, the earth's. |
| `haze?: number` | The factor of the haze in the air (Mie scattering), which whitens the sky and glows around the sun, 0 or more. The default is 1. |
| `ozone?: number` | The factor of ozone, which keeps the twilight sky blue, 0 or more. The default is 1. |
| `mieDirectionalG?: number` | How much the haze scatters toward the light, from 0 to 1 (below 1). The default is 0.8. |
| `groundAlbedo?: number` | The share of light that the ground below the horizon reflects, from 0 to 1. The default is 0.3. |
| `altitude?: number` | The height of the scene's y = 0 above the ground, in meters, 0 or more. The default is 0. |
| `metersPerUnit?: number` | The meters in one unit of the scene, more than 0. The default is 1. |
| `aerialPerspective?: number` | The factor of the haze between the camera and each object, 0 or more: 0 for none, 1 for the real air. A larger value makes a small scene look as large as a landscape. The default is 1. |
| `cloudCoverage?: number` | The share of the sky that clouds cover, from 0 to 1. 0 draws no clouds. The default is 0.4. |
| `cloudDensity?: number` | How solid the clouds are, 0 or more. The default is 0.4. |
| `cloudElevation?: number` | The height of the clouds, from 0 to 1: higher clouds look smaller. The default is 0.5. |
| `cloudScale?: number` | The size of the clouds' pattern, more than 0: larger values make smaller clouds. The default is 0.0002. |
| `cloudSpeed?: number` | How fast the clouds drift as `time` grows. The default is 0.00002. |
| `time?: number` | The time in seconds that moves the clouds, such as the sketch's `time`. The default is 0, so the clouds stand still until a sketch sets it. |
| `moonPosition?: readonly [number, number, number]` | A point toward the moon. The default is straight up. |
| `moonIntensity?: number` | The moon's light above the air, 0 or more. It lights the air as the sun does, and the sky shows its disc, lit from the sun's side. The default is 0, no moon. |
| `stars?: number` | The stars' brightness, 0 or more. They show where the sky is dark. The default is 0, no stars. |
| `clouds?: CloudLayers` | Layered volumetric clouds at real heights, in place of the clouds of `cloudCoverage`, `cloudDensity`, `cloudElevation`, `cloudScale` and `cloudSpeed`, which the sky does not read while this is set. `time` moves both kinds. The default is none, the clouds of those five keys. |

## `BackgroundOptions`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `BackgroundOptions`.

The options of `scene.setBackground` for a texture, an environment, a cube map or the sky. A call that leaves an option out takes its default.

| Member | Description |
| --- | --- |
| `intensity?: number` | The factor of the background's light, 0 or more. The default is 1. |
| `blur?: number` | How much an environment blurs, from 0 (sharp) to 1. It reads the environment's light at that roughness, so a blurred background costs no more than a sharp one. Only environments blur. The default is 0. |
| `rotation?: readonly [number, number, number]` | The turn of a cube map or an environment about the scene, as Euler angles in radians in the order X, Y, Z. The default is `[0, 0, 0]`. |

## `BackgroundSource`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

```ts
type BackgroundSource = Texture | Environment | Cubemap | SkyBackground | AtmosphereBackground;
```

What `scene.setBackground` draws behind every object in place of a plain color: a texture, an environment, a cube map, the analytic sky or the physical sky.

## `bakeProbes`

Source: [packages/engine/src/scene/light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts).

```ts
function bakeProbes(scene: Scene, options: BakeProbesOptions): ProbeBake
```

Bakes a light probe grid over `options.box`, progressively (see `ProbeBake`).

## `BakeProbesOptions`

Source: [packages/engine/src/scene/light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts).

Interface `BakeProbesOptions`.

The options of `bakeProbes`: the box the probes cover, how fine they are, and where the light comes from.

| Member | Description |
| --- | --- |
| `box: { min: readonly [number, number, number]; max: readonly [number, number, number]; }` | The box the probes cover, in the world. |
| `spacing?: number \| readonly [number, number, number]` | The distance between probes along each axis, in meters, or one number for every axis. The default is 2. The grid starts at the box's least corner and takes as many probes as fit the box at that spacing, at least two along each axis. |
| `samples?: number` | The directions cast from each probe: 8 to 1024, the default 64. |
| `distance?: number` | How far a ray reaches before it counts as the sky, in meters. The default is the box's diagonal. |
| `environment?: Environment \| null` | The scene's environment: the light that a surface sends back when a ray hits it. Without one, the bake counts no bounce light. The sky itself never bakes, because the shader reads the environment's live light for it. |
| `environmentOptions?: EnvironmentOptions` | The intensity and rotation that `scene.setEnvironment` got, so the bounce light matches the scene's. The defaults are those of `scene.setEnvironment`. |
| `albedo?: (object: QueryTarget \| null, instance: number, normal: Float32Array) => readonly [number, number, number] \| undefined` | The color a ray takes when it hits a surface, for one colored bounce: the surface sends back that share of the environment's light at its normal, as a matte surface does. The bounce sees the whole sky, so the light of a hit has no occlusion of its own, and the bake counts no lamps. A ray whose hit has no color gives no bounce light, so a scene without this bakes the probes' sky visibility and validity alone. `normal` is reused from hit to hit, so copy what you keep, and return the same array each time where you can: the bake calls this for every hit. |

## `CloudKind`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

```ts
type CloudKind =
	| 'stratus'
	| 'stratocumulus'
	| 'cumulus'
	| 'cumulonimbus'
	| 'altocumulus'
	| 'cirrus';
```

The kinds of cloud layer. Each kind sets the shape of a layer's body and the defaults of its other options.

- `stratus`: a low, even sheet with soft lumps.
- `stratocumulus`: a low layer of rounded lumps.
- `cumulus`: heaped clouds with flat bases, from which towers rise.
- `cumulonimbus`: storm towers that spread into anvils as they age.
- `altocumulus`: a middle layer of small puffs.
- `cirrus`: a high, thin sheet of streaks, which takes no thickness.

## `CloudLayer`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `CloudLayer`.

One layer of the physical sky's layered clouds. Heights are in meters above the ground, the same ground as `altitude`. A layer that leaves an option out takes its kind's default.

| Member | Description |
| --- | --- |
| `kind?: CloudKind` | The kind of cloud. The default is `'cumulus'`. |
| `base?: number` | The height of the layer's base, from 0 to 15,000 meters. The defaults: stratus 400, stratocumulus 1,000, cumulus and cumulonimbus 1,200, altocumulus 4,500, cirrus 9,000. |
| `thickness?: number` | The depth of the layer's body above its base, from 0 to 3,000 meters. Towers rise above it. The defaults: stratus 300, stratocumulus 500, cumulus 700, cumulonimbus 1,000, altocumulus 600. Cirrus is a sheet and takes no thickness. |
| `coverage?: number` | The share of the sky that the layer covers, from 0 to 1. 0 removes the layer. The default is 0.5. |
| `density?: number` | How dense the clouds are, from 0 to 4: 1 stops about 5% of the light in each meter. The default is 1. |
| `size?: number` | The width of the layer's main features, from 200 to 50,000 meters. The defaults: stratus 6,000, stratocumulus 1,500, cumulus 2,500, cumulonimbus 15,000, altocumulus 800, cirrus 6,000. |
| `towers?: number` | The share of the places for towers that hold one, from 0 to 1. A tower's surface breaks into lobes as it grows and fades. The defaults: cumulus 0.3, cumulonimbus 1, the other kinds 0. |
| `top?: number` | The height of the tallest tops, from 0 to 15,000 meters. A top below the body's top raises no tower. The defaults: cumulus 4,500, cumulonimbus 11,000, the other kinds the body's top. |
| `lifetime?: number` | A tower's average life, from 60 to 14,400 seconds of `time`: it grows, stands, frays and is replaced by another. The defaults: cumulonimbus 5,400, the other kinds 1,500. |
| `opacity?: number` | The opacity of a cirrus sheet, from 0 to 1. The defaults: cirrus 0.5, the other kinds 1. |

## `CloudLayers`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `CloudLayers`.

The physical sky's layered clouds: up to four layers at real heights, which the camera can see from below, from inside or from above. They draw in place of the clouds of the five flat cloud keys, and cost more GPU time. A call that leaves an option out takes its default.

| Member | Description |
| --- | --- |
| `layers?: readonly CloudLayer[]` | The layers, at most four. An empty list draws no clouds. The default is one cumulus layer. |
| `wind?: number` | The wind's speed near the ground, from 0 to 100 meters a second. Higher layers drift faster, up to twice as fast at 10 km. The default is 5. |
| `windDirection?: number` | The direction that the wind blows toward, from 0 to 360 degrees: 0 toward -Z, 90 toward +X. The default is 90. |
| `windOffset?: number` | How far along the wind's direction the pattern has already moved, in metres, from -1,000,000,000 to 1,000,000,000. A scene that sets the wind's speed as the player changes it integrates this distance itself, so the pattern never jumps when the speed changes. The wind's speed carries it on from there. The default is 0. |
| `boil?: number` | How fast the clouds' fine detail churns, apart from the drift, from 0 to 4. The default is 1. |
| `growth?: number` | The factor on the towers' clock, from 0 to 4: 0 holds each tower still. The default is 1. |
| `variety?: number` | How far the towers differ from each other, and how often neighbouring towers grow together into one heaped mass, from 0 to 1. At 0 every tower is alike and none joins; at 1 the widest spread, with three quarters of the cells joining their cluster. The default is 0.6. |
| `definition?: number` | How solid the clouds look, from 0 to 1: 0 draws a soft edge that sprays as the detail moves, and 1 a crisp, solid edge. The default is 0.5. |
| `seed?: number` | A whole number from 0 to 4,095 that places the pattern and the towers. The default is 0. |

## `emptyTimeOfDay`

Source: [packages/engine/src/scene/time-of-day.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts).

```ts
function emptyTimeOfDay(): TimeOfDay
```

The settings of a time of day with every array empty, for a call that is given no object.

## `EnvironmentOptions`

Source: [packages/engine/src/scene/environment.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/environment.ts).

Interface `EnvironmentOptions`.

The options of `scene.setEnvironment`. A call that leaves an option out takes its default.

| Member | Description |
| --- | --- |
| `intensity?: number` | The factor of the environment's light on every surface, 0 or more. A material's `envIntensity` multiplies it. The default is 1. |
| `rotation?: readonly [number, number, number]` | The turn of the environment about the scene, as Euler angles in radians in the order X, Y, Z. The default is `[0, 0, 0]`. |

## `FogCurve`

Source: [packages/engine/src/scene/fog.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/fog.ts).

```ts
type FogCurve = 'exponential' | 'exp2' | 'linear';
```

How fog thickens with distance. Exponential fog, `'exponential'`, follows light through an even haze. An object at distance d takes the fog color by a factor of 1 - exp(-density × d). Exponential squared fog, `'exp2'`, thickens with the square of the distance: 1 - exp(-(density × d)²). Linear fog, `'linear'`, is clear up to `near` and hides objects from `far`, with a smooth step between them.

## `FogOptions`

Source: [packages/engine/src/scene/fog.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/fog.ts).

Interface `FogOptions`.

Options of `scene.setFog`. Fog measures each object's straight-line distance from the camera, so an object keeps its fog as the camera turns.

| Member | Description |
| --- | --- |
| `color: ColorInput` | The fog's color, whose linear components run from 0 to 65504: above 1, the fog is brighter than white. A scene whose background takes the fog needs no other color for it. |
| `curve?: FogCurve` | How the fog thickens with distance. The default is `'exponential'`. |
| `density?: number` | How fast exponential and exponential squared fog thicken with distance: 0 or more. At the default of 0.01, exponential fog hides about two thirds of an object 100 units away. |
| `near?: number` | The distance where linear fog starts. The default is 1. |
| `far?: number` | The distance from which linear fog hides every object. It must be above `near`. The default is 1000. |
| `height?: number` | The height where the fog has its `density`, or its `near` and `far` distances. Above it, fog with a `heightFalloff` thins; below it, the fog thickens. The default is 0. |
| `heightFalloff?: number` | How fast the fog thins with height, 0 or more: its density falls by a factor of e, to about a third, every 1 / `heightFalloff` units up. The engine adds up the fog along each line of sight, so a view down into a valley sees thick fog and a view up sees clear air. The default is 0: the fog is the same at every height. |
| `sunGlow?: number` | How much of the main directional light the fog scatters toward the camera, 0 or more. Fog toward that light then glows in the light's color. The default is 0: no glow. |
| `sunGlowExponent?: number` | How tightly the glow gathers around the light's direction, above 0. Higher values make a smaller glow. The default is 8. |
| `background?: number` | How much of the fog the background takes, 0 to 1. At 1, the sky and a cube-map background take the same fog as a surface at the camera's far plane, so a scene's haze carries on over the sky it meets and the far edge of the land and the sky read as one. The camera's far plane must be within the fog's reach for the haze to be full. The default is 0: the background takes no fog. |
| `volumetric?: boolean \| FogVolumeOptions` | Lights the fog with the main directional light and the point and spot lights, through their shadows: sun rays through gaps in trees, and glowing cones under lamps and headlights. `true` takes the default options. While it draws, it replaces `sunGlow` with its own light of the sun. It needs HDR color, and the quality setting `fogSlices` above 0: on the Low preset the fog keeps its sun glow. The default is `false`. |

## `FogVolumeOptions`

Source: [packages/engine/src/scene/fog.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/fog.ts).

Interface `FogVolumeOptions`.

Options of the volumetric fog in `scene.setFog`. The fog's `density` and `heightFalloff` say where the air holds fog, so the light falls through the same fog that dims the objects.

| Member | Description |
| --- | --- |
| `intensity?: number` | How much of the lights' light the fog scatters toward the camera, 0 or more: 1 scatters as much as the fog's density gives. Raise it for bolder rays. The default is 1. |
| `anisotropy?: number` | How much light the fog scatters forward, from -0.95 to 0.95: 0 scatters it evenly in every direction, and values toward 0.95 gather it around the lights, as haze around a low sun. The default is 0.6. |
| `distance?: number` | How far along the view the lit fog reaches, above 0. Past it, the fog still scatters the sun's light, without shadows. A shorter reach gives finer rays near the camera. The default is 100. |

## `LightProbeGridData`

Source: [packages/engine/src/scene/light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts).

Class `LightProbeGridData`.

A baked grid: its placement, the L1 coefficients of its probes and the two masks that the shader reads beside them.

| Member | Description |
| --- | --- |
| `readonly origin: Float32Array` | The grid's corner of least x, y and z. |
| `readonly spacing: Float32Array` | The spacing between probes along each axis. |
| `readonly counts: [number, number, number]` | The probes along each axis. |
| `readonly coefficients: Float32Array` | Four RGB coefficients per probe, of the light that its surroundings bounce back. |
| `readonly validity: Float32Array` | One number per probe: 1 where the probe stands in open space and 0 where geometry encloses it. A probe with 0 gives no light, which keeps it from leaking through the wall around it. |
| `readonly skyVisibility: Float32Array` | One number per probe: the share of the sky that its rays reached, 0 to 1. |
| `toTexture(textures: Textures): Texture` | The `rgba16float` 3D texture that `scene.setLightProbeGrid` takes. |

## `LightProbeGridOptions`

Source: [packages/engine/src/scene/light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts).

Interface `LightProbeGridOptions`.

The options of `scene.setLightProbeGrid`: a grid of irradiance probes, baked by `bakeProbes` or elsewhere. `LightProbeGridData` gives the texture and the grid's three-number values, which pass in as they are.

| Member | Description |
| --- | --- |
| `texture: Texture` | The 3D texture of the probes' coefficients, from `LightProbeGridData.toTexture`. |
| `origin: ArrayLike<number>` | The grid's corner of least x, y and z, in the world: three numbers. |
| `spacing: ArrayLike<number>` | The distance between probes along each axis, in meters: three numbers. |
| `counts: ArrayLike<number>` | The probes along each axis: three whole numbers. |
| `intensity?: number` | The factor of the grid's light on every surface. The default is 1. A factor of 0 lights nothing from the grid, and the grid still takes the share of the environment's light that `environmentWeight` names. A fade to 0 then gives no environment light back. |
| `environmentWeight?: number` | The share of the environment's diffuse light that the grid takes over, 0 to 1. The default is 1. The grid then gives a surface the light that its probes baked from their surroundings, plus the live environment's light times how much sky each probe sees, so the sky follows the hour without a new bake. |

## `ProbeBake`

Source: [packages/engine/src/scene/light-probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-probes.ts).

Class `ProbeBake`.

A progressive bake of a light probe grid: `step` bakes the next probes and `finish` gives the grid. Bake a few probes a frame from `onUpdate`, so a loading screen can show progress, or call `finish` once.

| Member | Description |
| --- | --- |
| `readonly grid: LightProbeGridData` | The grid, filled probe by probe. |
| `readonly total: number` | How many probes the grid holds. |
| `readonly done: number` | How many probes are baked. |
| `step(budget = 4): boolean` | Bakes up to `budget` probes. Returns true when every probe is baked. |
| `finish(): LightProbeGridData` | Bakes every remaining probe and returns the grid. |

## `ReflectionProbe`

Source: [packages/engine/src/scene/probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/probes.ts).

Class `ReflectionProbe`.

A reflection probe, which `scene.createReflectionProbe` makes. It lights the surfaces inside its box with the scene around its capture point, in place of the environment.

| Member | Description |
| --- | --- |
| `set(options: ReflectionProbeOptions): void` | Sets every option of the probe, as `scene.createReflectionProbe` takes them. A new position or new layers capture the scene again. The other options need no capture. |
| `capture(): void` | Captures the scene again, in a frame soon, as after objects around the probe moved. A probe that refreshes always needs no call. |
| `destroy(): void` | Removes the probe. Surfaces in its box take the light of other probes or of the environment from the next frame on. Calling a method of the probe afterwards throws E1101. |

## `ReflectionProbeOptions`

Source: [packages/engine/src/scene/probes.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/probes.ts).

Interface `ReflectionProbeOptions`.

The options of `scene.createReflectionProbe` and `probe.set`. Each call sets every option, and an option left out takes its default.

| Member | Description |
| --- | --- |
| `readonly box: { readonly min: Vec3; readonly max: Vec3; }` | The box that the probe lights, from its corner of least x, y and z to the opposite corner, in meters in the world. Surfaces inside it reflect what the probe captured, and reflections meet its sides, as a room's walls stand. |
| `readonly position?: Vec3` | The point that the probe captures the scene from, inside its box. The default is its center. |
| `readonly blend?: number` | How far beyond the box's sides the probe fades out, in meters, 0 or more. The probe lights its whole box, and the next probe, or the environment, lights the rest. The default is 1. 0 gives a hard edge. |
| `readonly intensity?: number` | The factor of the probe's light, 0 or more. The default is 1. |
| `readonly boxProjection?: boolean` | True makes reflections meet the box's sides, which suits rooms and streets. False reads the probe as light from far away, as an environment, which suits open ground. The default is true. |
| `readonly refresh?: 'once' \| 'always'` | `'once'` captures the scene when the probe is made or moved, and when `probe.capture()` asks. `'always'` captures it again and again, one probe a frame in turns, so moving objects show. The default is `'once'`. |
| `readonly layers?: number` | The layers of the objects that the probe's captures draw. The default is the default layer. |
| `readonly priority?: number` | Where boxes overlap, the probe with the higher priority lights the surfaces in both, and of two of the same priority, the smaller box. The default is 0. |

## `SkyBackground`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `SkyBackground`.

The analytic sky as a background: `scene.setBackground({ sky: { sunPosition } })`.

| Member | Description |
| --- | --- |
| `sky: SkyOptions` | The sky's settings. |

## `SkyLayer`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `SkyLayer`.

A sky layer that `scene.setSkyLayer` installed over the background. `set` changes its values, and `scene.clearSkyLayer` removes it.

| Member | Description |
| --- | --- |
| `set(values: SkyLayerValues): void` | Changes the layer's opacity, the share of the sun that it hides, or both. |

## `SkyLayerOptions`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `SkyLayerOptions`, which extends `SkyLayerValues`.

Options of `scene.setSkyLayer`: the layer's WGSL, compiled by the null3D Vite plugin, and its first values.

| Member | Description |
| --- | --- |
| `readonly wgsl: CompiledWgsl` | The layer's WGSL, which declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer`. It draws over the background, under every object, on every GPU path. `SkyLayerInput` gives the fragment's direction, the core sky's cloud settings, the sketch time and the share of the sun that the layer hides. |

## `SkyLayerValues`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `SkyLayerValues`.

The values of a sky layer that `scene.setSkyLayer` takes, and that a later call changes: its opacity, the share of the sun that it hides, and how often the sky's environment map captures it. A value that a later call leaves out keeps its own.

| Member | Description |
| --- | --- |
| `readonly opacity?: number` | How much of the layer's color draws, from 0 for none to 1 for all of it. The default is 1. |
| `readonly sun?: number` | How much of the sun the layer hides, from 0 for none to 1 for all of it. The core sky dims its disc and glow by the rest, and the layer reads the share to dim its own. The default is 0. |
| `readonly refresh?: number` | How often, in seconds, the sky's environment map captures a layer that its own clock moves: a second by default. The map lights reflections and the diffuse light of the sky from what it holds, so a layer that drifts needs the map to follow it. Give 0 for a layer that stands still: its map then fills only when the sky or the layer's values change. A shorter time follows a faster layer at a higher cost, one fill of the map spread over a few frames. |

## `SkyOptions`

Source: [packages/engine/src/scene/background.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/background.ts).

Interface `SkyOptions`.

The settings of the analytic sky, the Preetham daylight model with a sun disc and drifting clouds. A call that leaves a setting out takes its default.

| Member | Description |
| --- | --- |
| `sunPosition?: readonly [number, number, number]` | A point toward the sun. Its direction places the sun. A point far below the horizon, hundreds of thousands of units down, also dims the sky. The default is the sun 2 degrees above the horizon toward -Z: `[0, 0.0349, -0.9994]`. |
| `turbidity?: number` | The haze in the air, 0 or more. The default is 2. |
| `rayleigh?: number` | The scattering by the air's molecules, which makes the sky blue, 0 or more. The default is 1. |
| `mieCoefficient?: number` | The scattering by haze, 0 or more. The default is 0.005. |
| `mieDirectionalG?: number` | How much the haze scatters toward the sun, from 0 to 1 (below 1). The default is 0.8. |
| `cloudCoverage?: number` | The share of the sky that clouds cover, from 0 to 1. 0 draws no clouds. The default is 0.4. |
| `cloudDensity?: number` | How solid the clouds are, 0 or more. The default is 0.4. |
| `cloudElevation?: number` | The height of the clouds, from 0 to 1: higher clouds look smaller. The default is 0.5. |
| `cloudScale?: number` | The size of the clouds' pattern, more than 0: larger values make smaller clouds. The default is 0.0002. |
| `cloudSpeed?: number` | How fast the clouds drift as `time` grows. The default is 0.00002. |
| `time?: number` | The time in seconds that moves the clouds, such as the sketch's `time`. The default is 0, so the clouds stand still until a sketch sets it. |
| `showSunDisc?: boolean` | Whether the sky shows the sun's disc. The default is true. |
| `secondSunPosition?: readonly [number, number, number]` | A point toward the sun of a second sky, which adds its light to this sky's at `secondSkyWeight`, with the same air and clouds. `timeOfDay` fades the moon's sky in over the sunset's sky with it. The default is straight up. |
| `secondSkyWeight?: number` | The weight of the second sky's light beside this sky's, 0 or more. Both then take the background's `intensity`. The default is 0, no second sky, which costs nothing. |

## `timeOfDay`

Source: [packages/engine/src/scene/time-of-day.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts).

```ts
function timeOfDay(time: number | TimeOfDayPreset, options: TimeOfDayOptions = {}, out: TimeOfDay = emptyTimeOfDay()): TimeOfDay
```

Works out the settings of a time of day: an hour from 0 to 24, or a named preset. The sun rises at 6, stands highest at 12 and sets at 18. After sunset the sky dims to a deep blue, and then to a navy night sky lit from the moon's place, and the moon takes over as the main light.

Each value comes from the model of the sky that the background draws, so the fog takes that sky's horizon color by day and its average at dusk. With the physical model it takes the sky's mean light by day and through dusk, then the moon sky's horizon light at night. Throws a `RangeError` for an hour that is not a finite number, or an unknown preset.

Give it `out`, an object of a previous call, and it writes the new settings into that object: a day cycle then allocates nothing, so a sketch can move the time in every frame. `bun run bench:allocation --time-of-day` checks that. Without it the call makes a new object. `emptyTimeOfDay()` makes the first one to pass.

```ts
const day = emptyTimeOfDay();
timeOfDay('goldenHour', {}, day);
scene.setBackground({ sky: day.sky }, { intensity: day.skyIntensity });
scene.setEnvironment(skyLight, { intensity: day.skyIntensity });
sun.setDirection(...day.light.direction);
sun.setColor(day.light.color);
sun.setIntensity(day.light.intensity);
scene.setFog({ color: day.fog.color, density: 0.01, sunGlow: day.fog.sunGlow });
post.set({ exposure: day.exposure });
```

## `TimeOfDay`

Source: [packages/engine/src/scene/time-of-day.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts).

Interface `TimeOfDay`.

The settings of one time of day, which `timeOfDay` works out. Apply them to the sky background, the sky's environment, the main directional light, the fog and the exposure.

| Member | Description |
| --- | --- |
| `hours: number` | The hour, from 0 up to 24. |
| `sky: { sunPosition: [number, number, number]; turbidity: number; rayleigh: number; mieCoefficient: number; mieDirectionalG: number; secondSunPosition: [number, number, number]; secondSkyWeight: number; }` | The sky's settings for `scene.setBackground({ sky })`: its sun and its air. At night the sky's sun stands at the moon's place, so the sky is lit from there and its disc is the moon. As night falls the second sky, the moon's, fades in over the sunset's sky; at other times its weight is 0. |
| `atmosphere: TimeOfDayAtmosphere` | The physical sky's settings for `scene.setBackground({ atmosphere })`: the real sun and its light, and at night the moon, which lights the air too, and the stars. Spread it into the scene's own settings, such as its clouds and `aerialPerspective`. |
| `skyIntensity: number` | The factor of the sky's light for the background's and the environment's `intensity`. It dims the analytic sky after sunset, as its model alone keeps a glow. The physical sky dims by itself, so with the physical model it is 1. |
| `light: { direction: [number, number, number]; color: [number, number, number]; intensity: number; }` | The main directional light: the sun while it is up, and the moon at night. `direction` points from the light into the scene, as `setDirection` takes it. `color` is linear. |
| `fog: { color: [number, number, number]; sunGlow: number; }` | The fog's linear color and the glow toward the main light, for `scene.setFog`. With the analytic model the color is the sky's horizon by day and its average at dusk. With the physical model it is the sky's mean light by day and through dusk, then the moon sky's horizon light at night. |
| `ambient: { color: [number, number, number]; intensity: number; }` | A linear ambient color and intensity of the sky's average light, for a scene that has no environment. A scene lit by the sky's environment needs no ambient light. |
| `exposure: number` | The exposure for `post.set({ exposure })`, higher as the light dims. |

## `TimeOfDayAtmosphere`

Source: [packages/engine/src/scene/time-of-day.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts).

Interface `TimeOfDayAtmosphere`.

The physical sky's settings that a time of day gives, in the form that `timeOfDay` writes them: a call fills the arrays in place, so they are not read-only.

| Member | Description |
| --- | --- |
| `sunPosition: [number, number, number]` | The sun's place, in a unit direction, as `scene.setBackground({ atmosphere })` takes it. |
| `sunIntensity: number` | The sun's own light, in the units of the physical sky. |
| `moonPosition: [number, number, number]` | The moon's place, opposite the sun and never below the height that lights the sky. |
| `moonIntensity: number` | The moon's light on the air, 0 while the sun is up. |
| `stars: number` | The stars' brightness, rising from 0 as night falls. |

## `TimeOfDayOptions`

Source: [packages/engine/src/scene/time-of-day.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts).

Interface `TimeOfDayOptions`.

The options of `timeOfDay`. An option left out takes its default.

| Member | Description |
| --- | --- |
| `heading?: number` | The turn of the sun's path about +Y, in radians. At 0 the sun rises toward +X, stands toward -Z at noon and sets toward -X. The default is 0. |
| `noonElevation?: number` | How high the noon sun stands above the horizon, in radians, from above 0 to π/2. The default is π/3, 60 degrees. |
| `model?: 'analytic' \| 'physical'` | The sky that the light, the fog, the ambient light and the exposure match: `'analytic'`, the analytic sky of `scene.setBackground({ sky })`, or `'physical'`, the physical sky of `scene.setBackground({ atmosphere })`. The default is `'analytic'`. |

## `TimeOfDayPreset`

Source: [packages/engine/src/scene/time-of-day.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/time-of-day.ts).

```ts
type TimeOfDayPreset = 'afternoon' | 'goldenHour' | 'blueHour' | 'night';
```

The named times of `timeOfDay`: `'afternoon'` (15:00), `'goldenHour'` (17:36, the sun 5 degrees up), `'blueHour'` (18:24, the sun 5 degrees down) and `'night'` (23:00, under the moon).
