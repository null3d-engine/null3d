---
id: api/reference/lights
title: "Lights: API reference"
generated: true
summary: "Every export of the Lights API, from the engine's doc comments."
---

# Lights: API reference

> [Lights](../lights.md) explains these exports. The engine's doc comments make this page.

## `AmbientLight`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `AmbientLight`, which extends `Light`.

Light that reaches every surface equally.

## `AmbientLightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `AmbientLightOptions`, which extends `LightOptions`.

Options for `scene.createAmbientLight`.

| Member | Description |
| --- | --- |
| `intensityUnit?: 'lux'` | The unit of the intensity: `'lux'`, the light that reaches every surface. The intensity is in lux already, so it stays as it is. |

## `DirectionalLight`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `DirectionalLight`, which extends `Light`.

Light from one direction, like sunlight. It travels along the light's -Z axis, which `setDirection`, `lookAt` and the light's parents turn. Its position does not matter.

Up to four directional lights light surfaces at once. The first one you created among those that are visible and share a layer with the camera casts the shadows, when `castShadows` is on, and up to three more light as fill and rim lights, without shadows. A fifth directional light gives no light.

| Member | Description |
| --- | --- |
| `setDirection(x: number, y: number, z: number): void` | Turns the light so that its light travels along (x, y, z), relative to its parent. |
| `setCastShadows(cast: boolean): void` | Makes the light cast shadows, or stop. The default is false. The first directional light you created among those that are visible and share a layer with the camera casts them. The light draws none while the quality setting `castShadows` is false. The light draws them again when the setting returns. |
| `setHeroShadow(hero: Object3D \| null, tileSize?: 1024 \| 2048 \| 4096): void` | Gives `hero` its own shadow map, or takes it away with `null`. The map is a tile of the shadow atlas, fitted tightly to the object along the light, so its shadow keeps far finer texels than the cascades give it. Surfaces near the object read that tile in place of the cascades. The object casts shadows; its light is this light. `tileSize` gives the tile's texels on each side, 1,024, 2,048 or 4,096. Leaving it out keeps the light's value, which starts as the quality preset's `heroTileSize`. |
| `setShadow(shadow: DirectionalShadowOptions): void` | Changes how the light's shadows draw. Settings that `shadow` leaves out keep their values. A new cascade count or map size makes the shadow map again, so set them at setup. |

## `DirectionalLightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `DirectionalLightOptions`, which extends `LightOptions`.

Options for `scene.createDirectionalLight`.

| Member | Description |
| --- | --- |
| `intensityUnit?: 'lux'` | The unit of the intensity: `'lux'`, the light that reaches a surface facing the light, such as 100,000 for direct sunlight. The intensity is in lux already, so it stays as it is. |
| `direction?: Vec3` | The direction the light travels, relative to the parent. The default, (0, -1, 0), points straight down. It sets the light's rotation, so it wins over `rotation`. |
| `castShadows?: boolean` | True makes the light cast shadows, like `setCastShadows(true)`. The default is false. The first directional light created casts them. |
| `shadow?: DirectionalShadowOptions` | How the light's shadows draw, like `setShadow`. Each setting has a default. |

## `DirectionalShadowOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `DirectionalShadowOptions`.

The shadows of a directional light. The camera's view splits into cascades by distance, and each cascade has a shadow map of its own.

| Member | Description |
| --- | --- |
| `cascades?: number` | The cascades, a whole number from 1 to 4. More cascades keep shadows sharp further from the camera, and each draws the shadow casters once more. The default is the quality preset's `shadowCascades`. |
| `mapSize?: number` | Texels on each side of each cascade's shadow map: 256, 512, 1,024, 2,048 or 4,096. The default is the quality preset's `shadowMapSize`. |
| `bias?: number` | How far each receiving surface moves toward the light before its shadow test, in world units, at least 0. One texel of the surface's cascade caps it. A surface takes this times the tangent of its angle to the light, up to twice it. Raise it when surfaces show stripes of shadow on themselves. The default is 0.01, 1 cm when a world unit is a meter, as the engine takes it. A scene in another unit, such as inches, scales it or scales its models to meters. |
| `normalBias?: number` | How far each receiving surface moves along its normal before its shadow test, in world units, at least 0. One texel of the surface's cascade caps it. A surface takes this times the sine of its angle to the light. The default is 0.02, 2 cm when a world unit is a meter. A scene in another unit scales it or scales its models to meters. |
| `distance?: number \| 'auto'` | The distance from the camera in meters, along its view, out to which shadows fall, above 0, or `'auto'`, the default. `'auto'` follows the farthest visible receiver: the engine finds the farthest surface that receives shadows in the camera's view each frame and rounds it up on a ladder of 1.25 times per step, so shadows in a small scene get much finer texels. A number fixes the distance. The engine finds the receiver on the CPU, in the frame that it draws. The camera's far plane ends the shadows sooner, and they fade out over the last tenth of the distance. |
| `contactDistance?: number` | How far contact shadows reach from each surface toward the light, in world units, at least 0. They are short shadows found in the camera's depth, which show where small objects touch the ground: stones, feet, wheels, crates. 0 turns them off for this light. The quality preset's `contactShadowSteps` decides whether they draw. The default is 0.3, 30 cm when a world unit is a meter. A scene in another unit scales it or scales its models to meters. |
| `hero?: Object3D \| null` | An object whose shadow the light draws into a tile of its own, at a much finer scale than the cascades, or `null` for none. The tile fits the object's bounds along the light, and surfaces near the object read it in place of the coarser cascades, so a car, a character or a product keeps a sharp shadow. The object must cast shadows. The tile takes a layer of the shadow atlas, which the point and spot lights share, and every layer of the atlas takes the tile's size. The default is none. |
| `heroTileSize?: 1024 \| 2048 \| 4096` | Texels on each side of the hero's tile: 1,024, 2,048 or 4,096. The default is the quality preset's `heroTileSize`. The tile's texels are finer as the number grows. A larger object needs a larger number to keep the ratio of its shadow's detail to the cascades'. The atlas holds the tile, so a larger number takes more memory for every tile of the atlas, and a hero that moves draws the larger tile again in every frame. |
| `intensity?: number` | How much of the light's shadow it draws, from 0 for none to 1, the default, for all of it. The shader mixes each shadow lookup toward full light by the rest, so a change needs no new shader. |
| `angularSize?: number` | The size of the light in the sky, as the angle in radians across its disc, from 0 to 0.2. Above 0, each shadow's edge is sharp where the caster touches the surface and widens with the distance between them, as real shadows do. The real sun's angle is 0.0093, which widens an edge by about 1 cm for each meter to the caster. A larger angle gives the softer light of a hazy sun. The quality setting `softShadowSamples` gives the samples of each edge, and 0 there keeps every edge at the fixed width of `shadowFilter`. The default is 0, which costs nothing. |

## `HemisphereLight`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `HemisphereLight`, which extends `Light`.

Light from the sky above and the ground below, which fades from one color to the other with the way a surface faces. The sky lies along the light's +Y axis. `setColor` sets the sky color.

| Member | Description |
| --- | --- |
| `setGroundColor(color: ColorInput): void` | Sets the ground color. It allocates nothing. |

## `HemisphereLightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `HemisphereLightOptions`, which extends `NodeOptions`.

Options for `scene.createHemisphereLight`.

| Member | Description |
| --- | --- |
| `skyColor?: ColorInput` | The color of the light from above. The default is white. |
| `groundColor?: ColorInput` | The color of the light from below. The default is white. |
| `intensity?: number` | A factor that scales both colors. The default is 1. |
| `intensityUnit?: 'lux'` | The unit of the intensity: `'lux'`, the light that reaches a surface. The intensity is in lux already, so it stays as it is. |

## `LampFile`

Source: [packages/engine/src/lamps/lamp-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/lamps/lamp-file.ts).

Interface `LampFile`.

Import from `@null3d/engine/lamps`.

A lamp that `readLampFile` read.

| Member | Description |
| --- | --- |
| `readonly peak: number` | The strength in candela where the lamp is brightest, with the file's factors applied. |
| `readonly lumens: number` | The light that the lamp gives out in all directions, in lumens, summed over the file's grid. |
| `readonly pattern: LightPattern` | The pattern for a point light's `map`, 1 where the lamp is brightest. |
| `cone(angle: number): LightImagePixels` | A flat picture for the `map` of a spot light with a cone of `angle` radians, as the light's own `angle` gives it: above 0 and at most 1.4. The middle of the picture is the lamp's straight down. The light outside the cone is lost. |

## `Light`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `Light`, which extends `Object3D`.

A light: a scene object that lights the objects around it. Each kind of light has a class of its own. Setters allocate nothing, colors included, so `onUpdate` can animate lights.

In development builds, a setter with a value out of its range throws E1108, one that is not finite throws E1203, and a call on a destroyed light throws E1101. A color that `setColor` cannot read throws E1204. A light's picture throws E1112 for a texture that cannot serve as one, and E1501 when the 32 places are full.

| Member | Description |
| --- | --- |
| `setColor(color: ColorInput): void` | Sets the color. It allocates nothing, so a sketch can change the color in every frame. |
| `setIntensity(intensity: number): void` | Sets the factor that scales the color, in the unit that the light was created with. |
| `destroy(): void` | Removes the light at the next frame. Its children become roots. |

## `LightImagePixels`

Source: [packages/engine/src/scene/light-images.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-images.ts).

Interface `LightImagePixels`.

Pixels of a picture that a light shows, for `RectAreaLight.setImage` and `SpotLight.setMap`: rows from the top, four numbers per pixel. A spot light's map also takes an engine texture. The engine keeps the picture's detail up to 512 texels a side, and a larger picture is resampled down to that.

| Member | Description |
| --- | --- |
| `width: number` | The width in pixels. |
| `height: number` | The height in pixels. |
| `data: Uint8Array \| Uint8ClampedArray \| Float32Array` | The pixels' red, green, blue and alpha: sRGB bytes, or linear numbers from 0 up in a `Float32Array`. Alpha is ignored. |

## `LightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `LightOptions`, which extends `NodeOptions`.

Options every light takes, besides the options of every node.

| Member | Description |
| --- | --- |
| `color?: ColorInput` | The light's color. The default is white. |
| `intensity?: number` | A factor that scales the color: lux for directional and ambient lights, candela for point and spot lights, and nits for rectangle and tube lights, unless the options name another unit. The default is 1. |

## `LightPattern`

Source: [packages/engine/src/scene/light-images.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/light-images.ts).

Interface `LightPattern`, which extends `LightImagePixels`.

The pattern that a real lamp throws in every direction, for `PointLight.setMap`. `readLampFile` of `@null3d/engine/lamps` makes it from a lamp maker's file.

| Member | Description |
| --- | --- |
| `data: Float32Array` | The pixels' red, green, blue and alpha in linear numbers, 1 where the lamp is brightest. |
| `readonly everyDirection: true` | Marks a picture of the whole sphere of directions around a light. |

## `LightShadowOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `LightShadowOptions`.

The shadows of a point or spot light. A spot light draws its casters' depth into a tile of the shadow atlas, a view from the light that holds its cone. A point light draws into six tiles, one for each face of a cube around it.

| Member | Description |
| --- | --- |
| `bias?: number` | How far each receiving surface moves toward the light before its shadow test, in world units, at least 0. A spot or point light applies it in full, however fine its tile's texels are. A surface takes this times the tangent of its angle to the light, up to twice it. Raise it when surfaces show stripes of shadow on themselves. The default is 0.01, 1 cm when a world unit is a meter, as the engine takes it. A scene in another unit, such as inches, scales it or scales its models to meters. |
| `normalBias?: number` | How far each receiving surface moves along its normal before its shadow test, in world units, at least 0. A spot or point light applies it in full, however fine its tile's texels are. A surface takes this times the sine of its angle to the light. The default is 0.02, 2 cm when a world unit is a meter. A scene in another unit scales it or scales its models to meters. |
| `intensity?: number` | How much of the light's shadow it draws, from 0 for none to 1, the default, for all of it. The shader mixes each shadow lookup toward full light by the rest, so a change needs no new shader. |
| `angularSize?: number` | The size of the light as a glowing disc, as the angle in radians across it, from 0 to 0.2. Above 0, each shadow's edge is sharp where the caster touches the surface and widens with the distance between them, as real shadows do. A street lamp's globe, about 0.2 m across at 3 m, is 0.067 rad. The quality setting `softShadowSamples` gives the samples of each edge, and 0 there keeps every edge at the fixed width of `shadowFilter`. The default is 0, which costs nothing. |

## `PointLight`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `PointLight`, which extends `Light`.

Light from a point in every direction, which fades with distance and ends at its range.

| Member | Description |
| --- | --- |
| `setRange(range: number): void` | Sets the distance in meters where the light ends, above 0. |
| `setDecay(decay: number): void` | Sets how fast the light fades with distance, at least 0: 2 is the physical rate. |
| `setCastShadows(cast: boolean): void` | Makes the light cast shadows, or stop. The default is false. Point lights cast them where the quality preset's `pointLightShadows` is on, and each takes six tiles of `shadowTiles`. |
| `setShadow(shadow: LightShadowOptions): void` | Changes how the light's shadows draw. Settings that `shadow` leaves out keep their values. |
| `setMap(map: LightPattern \| null): void` | Throws a real lamp's pattern in every direction, or `null` to go back to even light. The pattern comes from a lamp maker's file, which `readLampFile` of `@null3d/engine/lamps` reads. It is 1 where the lamp is brightest, so an intensity in candela is the light's strength there. The pattern's straight down lies along the light's own -Y axis, and its horizontal angles start at the light's -Z axis, so the light's rotation turns it. Lights that show the same pattern object share one of the 32 places for pictures, so keep the pattern as it is while a light shows it. Set it at setup or now and then, not in every frame. |
| `destroy(): void` | Removes the light at the next frame, and its hold on its pattern's place. |

## `PointLightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `PointLightOptions`, which extends `LightOptions`.

Options for `scene.createPointLight`.

| Member | Description |
| --- | --- |
| `intensityUnit?: 'lumen'` | The unit of the intensity and of `setIntensity`: `'lumen'`, the light's whole output, such as 800 for a 60 W bulb. The engine divides it by 4π for a point light, and by π for a spot light at any cone angle, as Filament does. Without it, the intensity is in candela. |
| `range: number` | The distance in meters where the light ends, above 0. Every point light needs one, because the engine finds the lights near each surface by their ranges. |
| `decay?: number` | How fast the light fades with distance, at least 0. The default, 2, is the physical rate. |
| `castShadows?: boolean` | True makes the light cast shadows, like `setCastShadows(true)`. The default is false. Point lights cast them where the quality preset's `pointLightShadows` is on, as on High and Ultra. |
| `shadow?: LightShadowOptions` | How the light's shadows draw, like `setShadow`. Each setting has a default. |
| `map?: LightPattern` | The pattern that the light throws in every direction, as `setMap` takes it: the `pattern` of a lamp file that `readLampFile` of `@null3d/engine/lamps` read. The color and intensity scale it. Without it, the light is the same in every direction. |

## `readLampFile`

Source: [packages/engine/src/lamps/lamp-file.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/lamps/lamp-file.ts).

```ts
function readLampFile(file: string | ArrayBuffer | Uint8Array): LampFile
```

Import from `@null3d/engine/lamps`.

Reads a lamp maker's photometric file (ANSI/IES LM-63, with the ending .ies) from its text or its bytes. It reads every edition of the format, from files with no line that names an edition on, and the lamps' usual grid of angles, photometric type C. A broken file, and one of type A or B, throws E1452 with the reason. It takes a few tens of milliseconds, so read each file once, at setup.

## `RectAreaLight`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `RectAreaLight`, which extends `Light`.

Light from a rectangle of even brightness, such as a window, a screen or a studio panel. Its light leaves the side that its -Z axis points to, and ends at its range. Surfaces show its whole shape in their highlights, and soft light near it. Its intensity is the rectangle's brightness in nits. It casts no shadows.

| Member | Description |
| --- | --- |
| `setRange(range: number): void` | Sets the distance in meters from the light's middle where its light ends, above 0. |
| `setSize(width: number, height: number): void` | Sets the width along the light's X axis and the height along its Y axis, in meters. |
| `setDirection(x: number, y: number, z: number): void` | Turns the light so that its light leaves along (x, y, z), relative to its parent. |
| `setImage(image: LightImagePixels \| null): void` | Shows a picture over the light's area, such as a shop window or a screen, or `null` to go back to one color. The color and intensity tint it. The light gives out its intensity times the picture's average color, so a mostly dark picture lights little around it. The picture's top row lies along the light's +Y axis, and it reads the right way round from the lit side. The engine keeps the picture's detail up to 512 texels a side, so shiny surfaces show it sharp and rough ones blurred. Up to 32 pictures show at once, and every kind of light shares those places. A copy shares its light's place. A new picture allocates and takes up to a few tens of milliseconds, so set it at setup or now and then, not in every frame. |
| `destroy(): void` | Removes the light at the next frame, and frees its picture's place. |

## `RectAreaLightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `RectAreaLightOptions`, which extends `LightOptions`.

Options for `scene.createRectAreaLight`.

| Member | Description |
| --- | --- |
| `width?: number` | The width in meters, along the light's X axis, above 0. The default is 1. The light's scale does not change it. |
| `height?: number` | The height in meters, along the light's Y axis, above 0. The default is 1. |
| `range: number` | The distance in meters from the light's middle where its light ends, above 0. Every area light needs one, because the engine finds the lights near each surface by their ranges. |
| `direction?: Vec3` | The direction the light leaves the rectangle in, relative to the parent: its -Z axis. The default, (0, -1, 0), points straight down. It sets the light's rotation, so it wins over `rotation`. |
| `target?: Vec3` | A point the light faces. It wins over `direction`. |
| `image?: LightImagePixels` | A picture that the light shows over its area, such as a shop window or a screen, as `setImage` takes it. Without it, the light has one color. |

## `SpotLight`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `SpotLight`, which extends `Light`.

Light from a point in a cone, which fades with distance and ends at its range. The cone points along the light's -Z axis, which `setDirection`, `lookAt` and the light's parents turn.

| Member | Description |
| --- | --- |
| `setRange(range: number): void` | Sets the distance in meters where the light ends, above 0. |
| `setDecay(decay: number): void` | Sets how fast the light fades with distance, at least 0: 2 is the physical rate. |
| `setAngle(angle: number): void` | Sets the angle in radians from the light's direction to the edge of its cone: up to π/2. |
| `setPenumbra(penumbra: number): void` | Sets the part of the cone, from 0 to 1, over which the light fades out toward the edge. |
| `setMap(map: LightImagePixels \| Texture \| null): void` | Projects a picture over the light's cone, such as a window frame, a gobo pattern or a projected photograph, or `null` to go back to one color. The color and intensity tint it. The picture fills the square around the cone: a circle in its middle lands on the cone's edge, where the light ends. The picture's top row lies along the world's up, so rolling the light about its own axis leaves the picture as it is. The engine keeps the picture's detail up to 512 texels a side, so a small gobo costs less memory than a detailed photograph. Give sRGB pixels, or a texture that the engine copies once: a texture larger than 512 texels a side is reduced, and one that changes every frame, such as a video's or a render pass's, throws E1112, because the copy would show a single frame. The picture blurs where its detail is finer than the screen's pixels, as on a surface far from the camera. Up to 32 pictures show at once, and every kind of light shares those places. A copy that `scene.clone` makes shares its light's place, and every other light that you give a map takes a place of its own. A new picture takes up to a few tens of milliseconds, so set it at setup or now and then, not in every frame. |
| `destroy(): void` | Removes the light at the next frame, and frees its picture's place. |
| `setDirection(x: number, y: number, z: number): void` | Turns the light so that its light travels along (x, y, z), relative to its parent. |
| `setCastShadows(cast: boolean): void` | Makes the light cast shadows, or stop. The default is false. The quality preset's `shadowTiles` caps the lights that cast them at once: the lights that look largest from the camera cast them first. |
| `setShadow(shadow: LightShadowOptions): void` | Changes how the light's shadows draw. Settings that `shadow` leaves out keep their values. |

## `SpotLightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `SpotLightOptions`, which extends `Omit<PointLightOptions, 'map'>`.

Options for `scene.createSpotLight`.

| Member | Description |
| --- | --- |
| `direction?: Vec3` | The direction the light travels, relative to the parent. The default, (0, -1, 0), points straight down. It sets the light's rotation, so it wins over `rotation`. |
| `target?: Vec3` | A point the light turns toward. It wins over `direction`. |
| `angle?: number` | The angle in radians from the light's direction to the edge of its cone, above 0 and at most π/2. The default is π/3. |
| `penumbra?: number` | The part of the cone, from 0 to 1, over which the light fades out toward the edge. The default, 0, gives a sharp edge. |
| `map?: LightImagePixels \| Texture` | A picture that the light projects over its cone, such as a window frame, a gobo pattern or a projected photograph, as `setMap` takes it: sRGB pixels, or a texture. The color and intensity tint it. Without it, the light has one color in the cone. |
| `castShadows?: boolean` | True makes the light cast shadows, like `setCastShadows(true)`. The default is false. The quality preset's `shadowTiles` caps the lights that cast them at once. |
| `shadow?: LightShadowOptions` | How the light's shadows draw, like `setShadow`. Each setting has a default. |

## `TubeLight`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Class `TubeLight`, which extends `Light`.

Light from a glowing tube, such as a neon or fluorescent tube, in every direction around it, out to its range. The tube runs along the light's -Z axis. Its intensity is the tube's brightness in nits, as for a rectangle light. It casts no shadows.

| Member | Description |
| --- | --- |
| `setRange(range: number): void` | Sets the distance in meters from the tube's middle where its light ends, above 0. |
| `setSize(length: number, radius: number): void` | Sets the tube's length along the light's -Z axis and its radius, in meters. |
| `setDirection(x: number, y: number, z: number): void` | Turns the tube so that it runs along (x, y, z), relative to its parent. |

## `TubeLightOptions`

Source: [packages/engine/src/scene/scene.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/scene.ts).

Interface `TubeLightOptions`, which extends `LightOptions`.

Options for `scene.createTubeLight`.

| Member | Description |
| --- | --- |
| `length?: number` | The tube's length in meters, along the light's -Z axis, above 0. The default is 1. The light's scale does not change it. |
| `radius?: number` | The tube's radius in meters, above 0. The default is 0.025, a thin neon tube. |
| `range: number` | The distance in meters from the tube's middle where its light ends, above 0. Every area light needs one, because the engine finds the lights near each surface by their ranges. |
| `direction?: Vec3` | The direction the tube runs along, relative to the parent: its -Z axis. The default, (0, -1, 0), stands the tube upright. It sets the light's rotation, so it wins over `rotation`. |
| `target?: Vec3` | A point the tube points toward. It wins over `direction`. |
