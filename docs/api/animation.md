---
id: api/animation
title: Animation
summary: "The animator; play, crossFade, clip weights, start times, 1D blends, layers, joint masks, additive clips, joint overrides and look-at, events; property animation of lights, cameras and materials, glTF's KHR_animation_pointer; morph weights."
---

# Animation

Characters animate on the job workers, in the engine's WebAssembly core. Each frame, the job workers advance every animated object's clips, sample them, blend them, and compose the joints into skinning matrices. Your sketch's thread does none of this work, and a crowd spreads across every job worker. Your sketch has no update call to make.

<details>
<summary>Technical details: Animation at a glance</summary>

```mermaid
flowchart LR
    calls["Your sketch:<br/>play, crossFade, stop,<br/>clip and layer weights,<br/>blend values, joint rotations,<br/>look-at targets"] --> state["Each object's clips:<br/>times, weights and fades,<br/>joint overrides"]
    file["A clip in a file:<br/>keys at any times"] -->|"once, at load,<br/>on a job worker"| clip["The engine's clip:<br/>keys at one fixed rate"]
    state --> step
    clip --> step["Each frame, on the job workers:<br/>advance, sample 4 joints at once,<br/>blend layers, turn joints, compose"]
    step --> matrices["One skinning matrix<br/>per joint"]
    step --> events["Events reach<br/>your handlers"]
```

</details>

The animation calls are in [animation.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/animation.ts).

## Models from glTF files

`assets.loadGltf` reads a model's skins, its clips and its morph targets. Each copy that `scene.instantiate` makes gets an animator on its group, which plays the model's clips. `prefab.clips` lists their names. The [character demo](https://github.com/null3d-engine/null3d/tree/main/examples/character) blends a character's clips by its speed, and swings its sword on an upper-body layer. The loader's animation code is in [gltf-animation.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/gltf-animation.ts).

![A cartoon knight with a round shield walks in a snowy yard and leaves footprints.](../images/api/animation/character.webp)

The animated characters demo: a knight walks in a snowy yard, and its steps leave prints.

```ts
const knight = await assets.loadGltf('/models/knight.glb');
const hero = scene.instantiate(knight, { position: [0, 0, 0] });
hero.animator().play('Idle');
```

The engine builds one skeleton for the whole model. Its joints are every node that a skin names or a clip moves, every node below those, and every node above them. These nodes become joints, not objects, so `copy.find` does not find them. So each copy in a crowd costs one object per mesh, and its joints cost no objects.

- A skinned mesh goes in the copy's group, and its joints move its vertices, as glTF asks.
- A mesh without a skin on a node that a clip moves, or below a joint, moves with its node's joint. A sword in a hand, a helmet on a head and a box that a clip spins all follow their joints.
- A node that no clip moves keeps its place. One below a joint goes in the copy's group, where the joints rest.
- A light on a node that a clip moves is left out, and development builds warn about it.

A clip without a name is named `animation_` and its index among the file's clips, from 0: the third clip becomes `animation_2`. When two clips share a name, the second becomes `Name 2`, the third `Name 3`, and so on.

`scene.clone(copy)` gives the clone an animator of its own, with no clip playing. `scene.createInstances(prefab, count)` draws a model's meshes in their rest pose: instance batches do not animate. Batches do not skin either. A skinned mesh whose rest pose differs from its bind pose draws in its bind pose, and development builds warn.

A model's morph targets load with their default weights, and its clips animate the weights, as [Morph targets](#morph-targets) says. A node's own `weights` replace its mesh's.

### Load cost

The engine keeps each clip at one fixed rate of keys, so a model's clips are ready when `loadGltf` resolves. Files from `bunx @null3d/cli assets optimize` store every clip at that rate, so they load with copies alone. [The asset pipeline](../guides/assets-pipeline.md#what-it-does-to-clips) says how.

<details>
<summary>Technical details: how a clip reaches its fixed rate</summary>

The loader hands every clip to the job workers, which put it at that rate between frames. A track whose keys already sit at the rate is copied, and the job workers resample the others. In the single-threaded mode, the sketch's thread does this work a few milliseconds at a time.

In Chrome on a MacBook Pro, on the engine's test page, the KayKit Knight's 76 clips took 16.5 ms on two job workers from its source file. From the command's output they took 8 ms, and its binary part is about half as large after Brotli: 405 KB against 838 KB.

</details>

## Seeing the skeleton

`debug.skeleton(object)` draws the joints of an animated object, such as a copy's group, in the frame's pose. It draws a line from each joint of a skin to its parent joint. A line is blue at the joint and green at its parent. Pass a color to draw every line in that color.

Call it in `onUpdate`, as every debug drawing call. Only development builds draw it.

![Lines from blue to green trace the joints of a running fox; one yellow line traces a waving arm.](../images/api/animation/skeleton-lines.webp)

debug.skeleton with the default colors and with one color.

```ts
return {
  onUpdate() {
    debug.skeleton(hero);
  },
};
```

## Playing clips

An object that a model with animations created has an animator. `object.animator()` returns it, and `animator.clips` lists the names of the clips it can play. The animator is in [animation.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/animation.ts).

```ts
const anim = hero.animator();
anim.play('idle');
anim.onEvent('footstep', () => page.post('sound', 'step'));

return {
  onUpdate() {
    const moving = input.isDown('KeyW');
    if (moving !== wasMoving) anim.crossFade(moving ? 'run' : 'idle', 0.25);
    wasMoving = moving;
  },
};
```

`play(name, options)` starts a clip. It takes these options:

| Option | Default | What it does |
| --- | --- | --- |
| `fade` | 0 | Seconds over which the clip fades in, while the other clips of its layer fade out. With 0, the clip takes over at once. |
| `loop` | `true` | `false` plays the clip once and holds its last frame. |
| `speed` | 1 | The rate of the clip's time. A negative speed plays the clip backward from its end. |
| `layer` | 0 | The layer, from 0 to 3. |
| `additive` | `false` | `true` adds the clip's change on top of the other layers. |
| `time` | the first frame | Seconds into the clip at which it starts. A repeating clip wraps the time into its length. A clip that plays once holds the time within its length. |
| `weight` | 1 | The clip's own weight, 0 or more. A play with a weight joins the other clips of its layer instead of fading them out, as [Clip weights](#clip-weights) shows. |
| `transition` | `'blend'` | How a play with a fade switches what its layer plays. `'blend'` cross-fades the layer's old clips with the new one, and samples both while the fade runs. `'inertial'` samples only the new clip: the pose the layer leaves carries on at its own speed and eases into the new clip, as [Inertial transitions](#inertial-transitions) shows. It needs a fade above 0, no `weight`, a clip to switch from, and a new clip that does not already play on the layer. An additive play always cross-fades. |

`crossFade(name, duration, options)` is `play` with a fade of `duration` seconds, and takes `play`'s other options, such as `layer`, `loop` and `weight`. It always cross-fades, whatever its `transition`, so it shows the mix of the clips while the fade runs. A cross-fade always takes over its layer, with a weight too.

A clip that already plays on its layer keeps its time when you play it again, and fades back in from its current weight. So calling `play` with the same clip again does no harm. A clip that played once and reached its end starts again.

A plain play fades out only the plain clips of its layer, and an additive play only the additive clips. So a walk keeps playing when a breath starts on its layer as an additive clip.

Keep the options of the plays that a game repeats in frozen constants. The animator reads a frozen options object once and keeps what it read, so a clip switch allocates nothing. The same holds for the points of `playBlend`.

<details>
<summary>Technical details: why a frozen options object allocates nothing</summary>

From an object that is not frozen, the animator reads at every play. The browser then makes a new 12-byte number for each fraction it reads.

</details>

```ts
const TO_RUN = Object.freeze({ fade: 0.3, weight: 0.75 });
const GAIT = Object.freeze({ walk: 1.4, run: 4 });
const SMOOTH = Object.freeze({ fade: 0.2 });

anim.play('run', TO_RUN);
anim.playBlend(GAIT, SMOOTH);
```

A crowd whose characters all start a clip at once steps in time. Give each character a start time of its own:

```ts
for (const [k, knight] of knights.entries()) {
  knight.animator().play('walk', { time: k * 0.37 });
}
```

`stop(name, { fade })` fades a clip out on every layer. A fade out starts from the clip's current weight, so a quick change of mind does not jump. `stop()` with no name stops every clip. A clip that stops at once, or fades out fully, leaves the pose.

With no clip playing, the object holds its rest pose.

`setTimeScale(scale)` sets the rate of every clip of the object. Set it to 0 to pause the object's animation.

## Clip weights

Each clip has a weight of its own. A play with a `weight` joins the clips that already play on its layer, and the layer blends them by their weights. Where the weights add up to less than 1, the rest pose makes up the remainder.

```ts
const anim = knight.animator();
anim.play('walk', { weight: 0.7 });
anim.play('run', { weight: 0.3 });

return {
  onUpdate() {
    const run = Math.min(speed / 4, 1);
    anim.setWeight('walk', 1 - run);
    anim.setWeight('run', run);
  },
};
```

`setWeight(name, weight)` sets the weight of a clip that plays, on every layer that plays it. It writes the weight into engine memory, so you can change it every frame at no cost. A clip at weight 0 leaves the pose. It keeps playing, and its time moves on.

A fade multiplies the weight: a clip at weight 0.5 that fades in reaches 0.5. In development builds, `setWeight` on a clip that does not play throws E1218.

Clips that blend by weight keep their own times. A walk and a run of different lengths then step at different moments, and the feet slide. A 1D blend keeps their steps together.

## Inertial transitions

A cross-fade from one clip to another samples both clips for the whole fade. It mixes their poses, so a walk fading into a run passes through half of each gait, where the feet slide. An inertial transition never mixes them: it samples only the new clip. The pose that the layer leaves carries on at its own speed, and it eases into the new clip.

```ts
const TO_RUN = Object.freeze({ fade: 0.3, transition: 'inertial' });
const TO_WALK = Object.freeze({ fade: 0.3, transition: 'inertial' });

return {
  onUpdate() {
    const moving = input.isDown('KeyW');
    if (moving !== wasMoving) anim.play(moving ? 'run' : 'walk', moving ? TO_RUN : TO_WALK);
    wasMoving = moving;
  },
};
```

At the switch, the animator records the pose that the layer is leaving. It records the rate at which that pose moves. The new clip then plays alone. Each frame of the fade, the old pose carries on at that rate.

The layer's pose moves toward the new clip's by the ease `x²(3 - 2x)` of the fade's share `x`. The pose reaches the new clip exactly when the fade ends.

An inertial transition needs a fade above 0 and no `weight`. The layer must play a clip to switch from, and the new clip must not already play on that layer. A play that joins its layer keeps the weighted blend. So do a layer with a 1D blend and an additive clip.

`crossFade` always cross-fades too.

A transition costs one extrapolated pose and its velocity per joint of the layer. A scene that never uses one pays nothing, and a transition that starts allocates nothing. The switch is in [actions.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/animation/actions.rs).

## 1D blends

A 1D blend mixes clips by one value, such as the character's speed. `playBlend(points, options)` gives each clip a point on a line. At a clip's point, that clip plays in full. Between two points, the two clips around the value share it.

Past the first or the last point, that point's clip plays in full.

`setBlend(value, layer)` moves the value. It writes engine memory, so you can call it every frame at no cost.

```ts
const anim = knight.animator();
anim.playBlend({ idle: 0, walk: 1.4, run: 4 }, { fade: 0.2 });

return {
  onUpdate() {
    anim.setBlend(speed);      // 2.7 m/s: walk and run share the pose half and half
  },
};
```

The clips of a blend share one phase, as PlayCanvas's blend trees and Godot's cyclic blend spaces keep them. Each clip's time moves at its length over the length of the blend's clips, averaged by their weights. At 2.7 m/s above, a walk of 1.07 s and a run of 0.73 s each take 0.9 s for a cycle. So both feet land together, whatever the value.

`playBlend` takes these options:

| Option | Default | What it does |
| --- | --- | --- |
| `value` | the layer's value | The blend value to start from. Each layer's value starts at 0. |
| `fade` | 0 | Seconds over which the blend fades in, while the other clips of its layer fade out. |
| `loop` | `true` | `false` plays the clips once and holds their last frames. |
| `speed` | 1 | The rate of the blend: 1 moves it through one cycle in the averaged length. A negative speed plays it backward. |
| `layer` | 0 | The layer, from 0 to 3. |
| `phase` | the layer's phase | The share of the cycle, from 0 to 1, at which the clips start. |

A blend holds 1 to 8 clips, each at a point of its own. Without a `phase`, a blend starts at the phase of the layer's blend. Failing that, it takes the phase of the first of its clips that the layer plays. So a switch from a walk to a blend with the walk keeps the step.

`play` or `crossFade` on the layer ends the blend. Each of its clips then keeps the weight and the rate it had, and fades out. A call to `setWeight` on a clip of a blend multiplies its share of the blend.

## Layers and joint masks

Each animator has four layers, numbered 0 to 3. Layer 0 blends its clips with the rest pose. Each layer above replaces the pose of the layers below, by the layer's weight. The [character demo](https://github.com/null3d-engine/null3d/tree/main/examples/character) swings its sword on an upper-body layer.

`setLayerMask(layer, joints)` limits a layer to some joints: each named joint and every joint below it. Pass the name of a joint, or an array of names. `null` gives the layer every joint again.

```ts
anim.play('walk');
anim.play('wave', { layer: 1, fade: 0.2 });
anim.setLayerMask(1, 'Spine');   // the spine, the arms and the head wave; the legs walk
anim.setLayerWeight(1, 0.8);
```

`setLayerWeight(layer, weight)` takes a weight from 0 to 1, and each layer starts at 1. It writes the weight into engine memory, so you can change it every frame at no cost. A layer whose clips fade in or out replaces less of the pose below while they fade.

## Additive clips

An additive clip adds its change from its first frame to the pose of the layers. A clip that leans the spine forward then leans any pose forward, whether the character walks or stands. Breathing, aiming and flinching are typical additive clips.

```ts
anim.play('walk');
anim.play('breathe', { layer: 2, additive: true });
anim.setLayerWeight(2, 0.5);     // half the breath
```

The engine works out the additive form of a clip the first time you play it as additive. It keeps that form for every later play. The clip's layer weight and joint mask scale the change.

## Joint overrides

Your sketch can turn a character's joints on top of its clips. A soldier then aims its rifle while it walks, and a head turns to follow the player. The job workers apply the turns after they blend the clips, and before they compose the skinning matrices.

`anim.joint(name)` returns a joint's index. The joint calls take an index or a name. Look up the index once in the setup, and keep it.

```ts
const anim = soldier.animator();
anim.play('walk');
const spine = anim.joint('Spine');
const twist = quat.create();

return {
  onUpdate() {
    quat.setAxisAngle(twist, [0, 1, 0], Math.sin(time.now) * 0.4);
    anim.addJointRotation(spine, twist);   // twists on top of the walk
  },
};
```

- `setJointRotation(joint, rotation, weight)` sets the joint's rotation relative to its parent, as a quaternion. The joint turns from its animated rotation toward it by the weight, from 0 to 1. At 1, the default, the joint takes the rotation.
- `addJointRotation(joint, rotation, weight)` turns the joint by the rotation in its own frame, on top of its animated rotation. The weight scales the turn.
- `clearJoint(joint)` removes both kinds of rotation from the joint.

The joints below a turned joint follow it, and so do the meshes that hang on them. A rotation holds in every frame until `clearJoint` removes it, or a new call replaces it. The calls write engine memory, so calling them every frame costs nothing and allocates nothing. An object holds 8 joint rotations at once.

A joint with a set rotation and an added one takes two of them. The overrides are in [joints.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/animation/joints.rs).

### Looking at a point

`lookAt(target, options, weight)` turns a chain of joints so that the last one aims at a point in the world. The engine aims again in each frame from the animated pose, until `lookAt(null)` stops it. So a soldier keeps its rifle on a target while its walk sways its body. Call `lookAt` every frame to follow a moving point.

The [look-at demo](https://github.com/null3d-engine/null3d/tree/main/examples/look-at) turns seven knights' heads toward a wisp of light.

![Seven knights in a ring turn their heads toward a floating wisp of light.](../images/api/animation/look-at-ring.webp)

Joint overrides that look at a point.

```ts
const AIM = Object.freeze({ joints: ['Spine', 'Chest', 'Neck'], limit: 0.8 });
let aim = 0;

return {
  onUpdate(dt) {
    aim = Math.min(1, aim + dt * 2);          // raise the aim over half a second
    anim.lookAt(enemyPosition, AIM, aim);
  },
};
```

| Option | Default | What it does |
| --- | --- | --- |
| `joints` | none | The joints that turn, parents first, up to 4. Each one must be below the joint before it. The last one aims. |
| `limit` | π / 3 | The most that each joint turns away from its animated pose, in radians. Give one number for every joint, or an array with one per joint. |
| `shares` | equal | How the turn splits between the joints, one number per joint. |
| `forward` | `[0, 0, 1]` | The direction that the last joint aims, in the object's space when the model was bound. |

The first call needs `joints`. Later calls without options keep the chain, so `anim.lookAt(point)` only moves the target. A frozen options object is read once, as with `play`.

Each joint takes its share of the turn that the joints before it left, up to its limit. The last joint then finishes the aim, within its limit. A target far behind the character turns each joint as far as its limit allows. The weight blends each joint between its animated rotation and the turned one, so an eased weight raises and lowers an aim smoothly.

The last joint aims where the model faced when it was bound: +Z, for a glTF model that follows the format's rules. Give `forward` for a joint that aims elsewhere, such as a hand that holds a gun along +X. The engine aims from the object's place in the frame that it draws. So a moving soldier aims without a frame of lag.

### Order and cost

In each frame, the clips blend first, then each joint rotation applies in the order of its slot, then the look-at turns its chain. A look-at therefore aims from a pose that the joint rotations already turned.

A scene that never calls a joint call pays nothing: the engine makes the table of joint overrides at the first call. After that, an object without overrides costs a few reads in each frame. A joint rotation costs one quaternion blend. A look-at costs a few matrix products for each joint between the skeleton's root and the chain's last joint.

The calls allocate nothing, but in a crowd, a weight that is a fraction and changes in each frame can make garbage for the collector. To stop this, call the joint calls from a small function of its own that takes only objects and whole numbers. The default weight, 1, never allocates. The same holds for every engine call that takes a fraction, such as `setPosition` or `setLayerWeight`.

<details>
<summary>Technical details: why a fraction can allocate, and how to stop it</summary>

The browser inlines a small call into the function that makes it. In a large frame step, it may stop doing so, and then it passes each fraction as a new 12-byte number object. One knight per frame does not matter; a crowd of them makes garbage for the collector. The rotation and the target cross in arrays, so they never box. Give the small function only objects and whole numbers, such as the animator and its index, and let it read the frame's fractions from an array:

```ts
const now = new Float64Array(1);
const aimCrowd = (anim: Animator, k: number) => {
  anim.lookAt(enemyPosition, undefined, 0.5 + 0.5 * Math.sin(now[0] + k));
};

return {
  onUpdate() {
    now[0] = time.now;
    for (let k = 0; k < crowd.length; k++) aimCrowd(crowd[k], k);
  },
};
```

</details>

## Events

`onEvent(name, handler)` calls `handler` each time a playing clip reaches an event of that name. It returns a function that removes the handler. The handler gets the event's `name`, its `clip` and its `layer`. The animator passes the same object to every handler, so copy what you keep.

Events come from the clip's data. The animator also reports two events of its own:

- `'loop'` fires each time a repeating clip starts again.
- `'finished'` fires once when a clip that plays once reaches its end.

The [character demo](https://github.com/null3d-engine/null3d/tree/main/examples/character) listens for `'finished'` and stops the sword swing when it ends.

Each event fires once each time the clip's time passes it, however long the frame was, within the frame's event cap. An event at a clip's last frame fires as the clip loops, as one at its first frame does. Backward clips fire events too, in their order of play.

One frame reports at most 1,024 events across every animated object, `'loop'` and `'finished'` included. The animator drops the later events of that frame, and development builds warn once. A crowd that needs more gives events to fewer characters, or times its sounds from the sketch's own clock.

Handlers run on your sketch's thread at the start of the next frame, before `onFixedUpdate` and `onUpdate`. So your update code sees what the clips reached in the frame before. A clip that a handler plays starts in that frame.

## Property animation

A clip can move values other than bones and morph weights. A glTF file with `KHR_animation_pointer` moves a material's color or opacity, and where its maps sit on the texture coordinates. It also moves a light's intensity or color, or a node's visibility. These tracks follow the clip's time, speed, fades and weights.

A sketch starts the same kind of animation in code with `scene.animateProperty`. The [animated values demo](https://github.com/null3d-engine/null3d/tree/main/examples/property-animation) moves a lamp, a material and a camera with keyframes. The code is in [property-animation.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/scene/property-animation.ts).

```ts
const pulse = scene.animateProperty(lamp, 'light.intensity', {
  times: [0, 1, 2], values: [0, 5, 0], loop: true,
});

return {
  onUpdate() {
    pulse.setSpeed(2);
  },
};
```

`animateProperty(target, path, keyframes)` takes a light, a camera, a material or an object, and returns the animation that it starts. The path names the value:

| Target | Paths |
| --- | --- |
| Light | `light.intensity`, `light.color`, `light.range`, `light.decay`, `light.angle` and `light.penumbra` |
| Camera | `camera.fov` in degrees, `camera.near`, `camera.far`, and `camera.height` for an orthographic camera |
| Material | The values that `setUniform` takes, such as `material.opacity`, `material.color` or `material.roughness`, and `material.uvOffset` or `material.uvScale` for where its maps sit on the texture coordinates |
| Object | `position`, `rotation` as a quaternion `[x, y, z, w]`, `scale` and `visible` |

The prefix is optional, so `'intensity'` names a light's intensity too. A directional light has no range or cone, and a perspective camera has no view height.

`keyframes` holds the time of each key in seconds, and the value of each key. One key holds one number for an intensity, two for where the maps sit on the texture coordinates, three for a color, a position or a scale, and four for a rotation. The values of the keys follow one another. A cubic key holds three times as many numbers: an in-tangent, the value and an out-tangent.

| Option | Default | What it does |
| --- | --- | --- |
| `interpolation` | `'linear'` | Moves the value between keys along a straight line, holds it with `'step'`, or follows glTF's cubic spline with `'cubic'` |
| `loop` | `true` | `false` plays the animation once and holds its last key |
| `speed` | 1 | The rate of the animation's time. A negative rate plays it backward |
| `time` | the first key | The time at which it starts |
| `paused` | `false` | `true` starts it paused |

The returned animation can be placed, sped up, paused, looped and stopped, and `stop()` leaves the target at its last value. [PropertyAnimation](reference/animation.md#propertyanimation) lists its calls and values.

An animation of a material changes every object that uses the material, as a change through `set` does. A value that an animation writes costs nothing per frame. The engine samples the tracks on the sketch's thread, after the job workers advanced the clips, so a sketch has no update call to make. A material keeps a transform for each of its maps, and `uvOffset` and `uvScale` move every map of the material together.

### Files with KHR_animation_pointer

The loader reads a pointer to a node's transform, its morph weights, or its visibility under `KHR_node_visibility`. It also reads a pointer to a material's values, and to a light's intensity, color or range. A base color factor moves the material's color, and its fourth number moves the opacity. The offset and scale of a base color texture's or an emissive texture's `KHR_texture_transform` move that map's own transform, and leave the material's other maps as the file places them.

Each track joins its clip, so `animator().play(name)` plays it with the clip's other tracks. A clip at less than full weight mixes the value with the value that the file gave the property.

```ts
const copy = scene.instantiate(await assets.loadGltf(url));
copy.animator().play('Cube Animation');
```

A pointer that the engine does not read leaves the value as the file has it. Development builds warn about each one. The names show the kind.

The engine leaves out a camera's values, because it reads no cameras from files. It leaves out an animated texture transform's rotation, and an animated transform of every texture but a base color or an emissive one. It leaves out a light's inner cone angle. It also leaves out `normalTexture/scale`, and the pointers of `KHR_materials_ior`, `KHR_materials_volume`'s attenuation color and distance, and `KHR_materials_iridescence`'s thickness range.

It leaves out the values of extensions that it does not draw. A file's own transforms stay per map, so a file that places its maps differently draws that way.

## Clips

A clip moves the joints of one skeleton. Each track of a clip moves one joint's translation, rotation or scale. The engine keeps each clip's keys at one fixed rate.

- A clip whose keys all lie on one grid of at most 30 keys per second keeps that grid exactly. Files exported at 24, 25 or 30 frames per second lose nothing.
- Other clips get 30 keys per second, spaced so that the last key falls on the clip's end. A clip exported at 60 keys per second keeps every second key. Where a joint turns fast between keys, the new keys can cut a corner slightly.
- A track moves in a straight line from key to key. A step track jumps instead: it holds each key's value until the next key.

## Blending

An object blends up to eight clips in a frame, each at its own time and weight. Two layers that each cross-fade between two clips, with an additive clip on top, fit with room to spare. So does a three-clip blend that cross-fades to another while a second layer cross-fades between two clips.

When all eight are busy, a new clip takes the place of a clip that fades out, the one that counts least. Only when no clip fades out does it take the place of the clip that counts least at that moment.

Within a layer, the engine blends clips joint by joint:

- A clip counts only for the joints and channels it has tracks for. A clip that moves only an arm leaves the legs to the other clips.
- Each clip moves the blend so far by its share of the weights so far.
- In layer 0, where the weights add up to less than 1, the joint's rest pose makes up the remainder.

<details>
<summary>Technical details: how clips are stored and blended</summary>

The key before any time is a direct index, with no search.

Rotations take 8 bytes per key: four 16-bit integers. Translations and scales take 12 bytes per key.

A track whose value never changes is stored once. So is a track whose keys move by under a millionth of its largest value, or under a millionth when its values lie within 1. Exporters leave rounding noise of that size in tracks that do not move.

A cubic spline track, as glTF stores one, keeps an in-tangent and an out-tangent with each key. The engine follows glTF's cubic spline through the keys, and stores it at 30 keys per second. When the file's keys lie on a coarser grid, the engine keeps them and adds keys between them on a finer grid. Keys every half second, for example, get 14 keys between each two.

Rotations between keys and rotations in a blend use a corrected form of normalized linear interpolation. It stays within 0.0001 radians of spherical interpolation for rotations up to 2 radians apart.

The keys are stored in [clip.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/animation/clip.rs) and put at the rate in [resample.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/animation/resample.rs). Blends are composed in [pose.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/animation/pose.rs). The frame step over every clip, its sampling and its blends is in [system.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/animation/system.rs).

</details>

## Skinned meshes

A skinned mesh's vertices follow the joints of an animated object. Each vertex names up to four joints, with a weight for each. Its skinned place is the sum of its joints' skinning matrices applied to it, each times its weight. The mesh's own world matrix then places it. Skinned meshes cast and receive shadows that follow their poses.

On WebGPU, a custom material's [skinning builds](../guides/custom-shaders.md) download the first time the material draws a skinned mesh. A page whose custom materials never draw one never downloads them. The mesh draws once they have arrived, so call `await scene.warmUp()` in the setup to load them before play.

<details>
<summary>Technical details: where skinning runs, and how skinned meshes cull</summary>

On both GPU paths, the vertex shader of each pass that draws a skinned mesh skins it. The shadow passes skin it again. Each frame uploads the animated objects' skinning matrices to one float texture, 48 bytes per joint. Every material skins in the vertex shader, custom materials included.

Skinned meshes that share a mesh and a material draw in one instanced draw in each pass, so a crowd costs few draw calls. The skinning shader is [skin.wgsl](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-shaders/wgsl/skin.wgsl), driven by [skinning.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/skinning.rs).

On the devices that the engine was measured on, skinning in each pass's vertex shader was as fast as skinning once per frame, or faster. Those measurements skinned once per frame with a compute pass on WebGPU and with transform feedback on WebGL2.

On WebGPU, a compute pass, the skinning pass, skins two kinds of mesh once per frame instead. It runs before the shadow passes and the scene passes. The first kind is morphed meshes, which it morphs first. The second is meshes that a debug view draws, or that a [full shader](../guides/custom-shaders.md#full-shaders) of the sketch's draws.

Neither has a skinning build of its vertex shader.

The passes then draw the skinned vertices as a plain mesh. Each mesh that the pass skins draws on its own, as it has vertices of its own. The pass skips a mesh that no view draws in a frame, neither the camera nor a shadow cascade. It also skips a mesh whose pose and morph weights did not change since its last skin.

The `?skinning=compute` switch makes the pass skin every skinned mesh, to compare the two ways ([Testing](../guides/testing.md#switches-for-tests)).

A skinned mesh culls with a sphere that its pose moves. The engine keeps a sphere for each joint around the vertices it moves. Each frame it moves those spheres with the pose and takes the sphere around them all. So a limb that swings out never leaves the mesh's bounds.

The work is one matrix product per joint, however many vertices the mesh has.

</details>

### Limits of skinning

- On WebGPU, each copy that the skinning pass skins or morphs keeps its skinned vertices in GPU memory, even when copies share a mesh. Positions take 32-bit floats. Normals and tangents take 8 bits per component, as unit directions, which is as precise as the asset tool's optimized meshes store them. The other attributes keep their types. With `?skinning=compute`, a knight of the [S5 benchmark](../porting/threejs-overview.md#what-gets-faster) takes 20 bytes per vertex, so its 500 knights of about 5,000 vertices take about 50 MB.
- Those vertices fill at most 8 GPU buffers, each as large as the device lets a shader read. That is 1 GiB in all at WebGPU's default limit of 128 MiB per buffer.
- Skinned meshes fill at most 32 mesh buffers. Each mesh buffer holds meshes with one set of vertex attributes, up to that same size.
- A scene past either limit draws nothing in its frames, and gives [E1501](../errors/E1501.md), which names the limit. The canvas keeps the last whole frame, and the scene draws again once it fits.
- Meshes that the vertex shaders skin count toward neither limit, on WebGPU or on WebGL2.
- The engine's animation table starts with room for 65,536 joints, for every animated object. It grows when it needs more, up to 1,048,576 joints ([Limits of the scene](scene.md#limits)). Each joint takes 96 bytes of the engine's memory and 48 bytes of GPU memory, so 1,048,576 joints take about 100 MB and 50 MB.

## Crowds

A crowd of copies of one model draws in one instanced draw per part. Its cost is the work of its animation and its vertices. The [battle comparison](https://github.com/null3d-engine/null3d/tree/main/examples/compare/battle) draws hundreds of soldiers and mechs, each with its own skeleton and animation.

`animator.setUpdateInterval(frames)` sets the frames between two updates of one character's pose. The value 1, the default, updates it in every frame. A larger number, up to 64, samples and composes it once every that many frames. It holds the last pose in between.

`animator.updateInterval` reads the value back.

Give a character the camera sees from far more frames between its updates. Hold the ones near the camera at 1, so they never step. The `farAnimationInterval` quality setting, which the [governor](quality.md#the-frame-budget-governor) may raise, gives the interval for far characters:

```ts
return {
  onUpdate() {
    const far = quality.governor.farAnimationInterval;
    for (let k = 0; k < crowd.length; k++)
      crowd[k].animator().setUpdateInterval(distance(k) > NEAR ? far : 1);
  },
};
```

The clips keep their real speed. Each update covers the frames that it skipped, so a slower rate does not slow a character down. Its pose holds between updates, so a far character steps a little. Its events reach your handlers on its next update, up to `frames` frames late.

A scene that never calls `setUpdateInterval` updates every character in every frame. A character that stands still is posed again in every frame at 1. At 1 it costs the job workers as much as a moving one. A slower rate saves the CPU work of sampling, blending and composing on the frames it skips. The matrix upload is skipped whenever a pose does not change, as a separate saving.

Its skinning work also stays, because the vertex shader of each pass that draws it skins it again, shadows included. Only a mesh that the skinning pass skins skips a pose that did not change. Those are morphed meshes, and meshes that a debug view or a full shader of the sketch draws ([Limits of skinning](#limits-of-skinning)).

## Morph targets

A morph target is another shape of a mesh, such as a smile or a blink. Each object of a mesh with targets blends them in by its own weights. A weight of 0 leaves a target out, 1 adds all of it, and other numbers scale it. The [morph targets demo](https://github.com/null3d-engine/null3d/tree/main/examples/morph-flowers) opens a bed of tulips in a wave.

![A raised bed of tulips, some open and some closed, in a garden in the morning sun.](../images/api/animation/morph-tulips.webp)

One morph target per tulip head. The targets are made in code, not loaded from a file.

The call `setMorphWeight` sets a weight by the target's number or name. The call `getMorphWeight` reads it back. The mesh geometry's `morphTargetNames` lists the names in target order, such as `prefab.find('Face')?.mesh?.morphTargetNames`.

The scene holds 65,536 morph weights in all: each object of a mesh with targets takes one per target. Past that, creating the object throws [E1102](../errors/E1102.md). Give crowd meshes fewer targets.

A target can move positions, normals and tangents, and change vertex colors, as a glTF file's `COLOR_0` targets do. A morphed vertex color stays between 0 and 1, as the glTF specification asks. A target that leaves out `COLOR_0` while another target of the mesh has it changes no color. A mesh from a glTF file has the file's targets and default weights.

A mesh that you build takes its targets from `morphTargets` in [geometry.fromArrays](geometry.md#morph-targets). The weight table is in the core's [morph.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-core/src/morph.rs), and the morph pass is in the render crate's [morph.rs](https://github.com/null3d-engine/null3d/blob/main/crates/null3d-render/src/morph.rs).

```ts
const head = scene.instantiate(face).find('Head') as Mesh;
head.setMorphWeight('Smile', 0.6);
head.setMorphWeight(1, Math.sin(time.now) * 0.5 + 0.5);
```

A clip of a glTF file can animate a mesh's weights. While it plays, it blends its weights with the object's own. A clip at full weight sets the weights, and a fade blends the two. The object's own weights hold when no clip animates them.

The call `setMorphWeight` sets the object's own weight, so a weight that you set shows in full only where no clip animates it. Layers and joint masks work on weights too: a layer masked to a node's name takes that node's weights.

On WebGPU, the skinning pass morphs each morphed mesh once per frame, before its joints skin it, and every weight draws. On WebGL2, the vertex shader of each pass morphs it, and each object draws only its weights farthest from 0. The others draw as 0. WebGL2 morphs in every pass that draws the mesh, the shadow cascades too, so the cap bounds the work of each pass. The [`morphTargets` setting](../concepts/quality-preset-tables.md#settings-of-each-preset) sets how many: 8 on Low, 16 on Medium, 32 on High and 64 on Ultra.

`createEngine({ morphTargets })` sets another number, from 1 to 256.

<details>
<summary>Technical details: the morph shaders' download</summary>

The first morphed mesh that a WebGL2 page draws loads the morph shaders, about 20 KB after compression, and draws once they arrive. On WebGPU, it loads the skinning pass's shaders. `createEngine`'s `preload` option loads either before the first frame ([Loading screens](../guides/loading-screens.md#loading-everything-up-front)).

</details>

Every `materials.standard` and `materials.unlit` morphs on every GPU path, also with an alpha mask, [light through a thin surface](material-layers.md#light-through-thin-surfaces), transmission, light under the surface or a clear coat. The mesh's shadow, its depth prepass and its [outline](post.md#outlines) follow the same shape.

A morphed object culls with a sphere that its weights grow: each target's longest move times the size of its weight. On WebGL2, a custom material draws a morphed mesh, and its shadow, in the shape at rest: neither a surface function nor a full shader can read the weights there. The console says so in development.

## Speed compared with three.js

The engine takes animation off the main thread, and does less work and stores less data for each key than three.js:

| | three.js | null3D |
| --- | --- | --- |
| Where clips are sampled | The main thread, one bone at a time | The job workers, four joints per SIMD operation, characters in parallel |
| Finding the keys | A search of each track's key times | A direct index, from the clip's fixed rate |
| Memory per rotation key | 20 bytes: four floats and a time | 8 bytes: four 16-bit integers |
| Rotations between keys and in blends | Spherical interpolation | Corrected normalized interpolation |

## Errors

| Code | When |
| --- | --- |
| [E1218](../errors/E1218.md) | A clip, layer or joint that the object's animation does not have; an option out of range, such as a negative weight or an update interval outside 1 to 64; a path that `animateProperty` does not take, or keyframes with the wrong number of values for it; `setWeight` on a clip that does not play; a blend of no clips, of more than eight, or with two clips at one point; `animator()` on an object with no clips; a morph target that the mesh does not have; a joint rotation past the 8 that an object holds; a look-at chain of no joints or more than 4, or whose joints are not one chain parents first; a first `lookAt` without options |
| [E1203](../errors/E1203.md) | A fade, speed, start time, weight, blend point, blend value, phase, morph weight, time scale, joint rotation, look-at target, limit or share that is NaN or infinite |
| [E1416](../errors/E1416.md) | A glTF file whose skins or clips break glTF's rules, such as key times that fall back or a skin that names a node twice, or whose skins and clips move more than 1,024 nodes |
| [E1101](../errors/E1101.md) | An animator call after its object was destroyed |
| [E1501](../errors/E1501.md) | A crowd of skinned meshes past WebGPU skinning's limits (see [Limits of skinning](#limits-of-skinning)) |

Development builds run every check in this table. Release builds keep only the checks that guard engine memory, such as a clip name that the object does not have, and skip the rest, such as range checks and `setWeight` on a clip that does not play.

## Related pages

- [The cookbook](../cookbook/index.md#a-third-person-camera-for-an-animated-character): a recipe for a camera that follows a character.
- [The cookbook](../cookbook/index.md#a-crowd-of-animated-characters): a recipe for many animated copies.
- [The cookbook](../cookbook/index.md#morph-targets-from-a-model): a recipe that blends morph target weights.

## API reference

[The API reference](reference/animation.md) lists every export of this page with its type and description. The engine's doc comments make it.
