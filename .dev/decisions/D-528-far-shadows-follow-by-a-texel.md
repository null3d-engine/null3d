# D-528: A far shadow map follows its casters by the texel

Status: decided and built.

Summary: a far cascade draws before its turn once a caster in its box may have moved by more than a texel since the cascade last drew, whether the caster travels or sways. In the Creek demo's opening view the far map draws in 262 of 960 frames at Low, before in all 960, and the shadow triangles fall from 1.27 to 0.52 million a frame. The Island demo gains nothing yet: its far maps still draw in every frame, cause not known.

## Question

[D-16](D-16-moving-casters-and-bias.md) draws a far cascade in every frame while a moving caster touches its box. Every plant that sways counts as one, so in a scene with plants the far cascades never kept their layers. Which casters need a draw before the cascade's turn, and when?

## Rule

- No shadow trails its caster by more than the map can show, which is one texel.
- One rule for all that moves, with no option for the author.
- It counts real time, so a low frame rate does not let shadows trail further.
- The nearest cascade draws in every frame, and the far ones keep their separate turns.

## Data

Creek and Island in Chrome on a Mac, WebGPU, the opening view in a window of 617 by 1,130 points, the wind blowing. Draws of each far map in 960 frames at about 60 frames a second, and the shadow triangles of all maps in a mean frame:

| Scene and preset | Far map draws before | After | Triangles a frame before | After |
| --- | --- | --- | --- | --- |
| Creek, Low | 960 | 262 | 1.27 million | 0.52 million |
| Creek, Medium | 960 | 442 | 1.89 million | 1.05 million |
| Island, Low | 960 | 960 | 1.20 million | 1.21 million |
| Island, Medium | 960 in each of two far maps | 960 in each of two far maps | 4.09 million | 3.72 million |

Island still draws its far maps in every frame, and the cause is not known. Its cars drive at 8 to 12 m/s, which passes a texel of Low's far map in about every second frame, so the cars alone do not explain it. The rule changes only when a map draws, not what it draws, so it does not account for the lower triangle count at Medium.

In a test with a driving box, the shadow in a kept layer strayed from its place by about 3 pixels more than one that draws in every frame, where a texel covers 4.4 pixels. That test runs on WebGPU and WebGL2, and one with a swaying box runs in compatibility mode too.

Two causes kept Creek's far map busy, measured at Low on the build before this one:

| Left out | Draws in 960 frames |
| --- | --- |
| Nothing | 960 |
| Following moving casters | 834 |
| Drawing every cascade in a still view | 960 |
| Both | 240, the cascade's turns |

A still view draws every cascade in each frame so that its list of draws settles ([D-312](D-312-the-far-cascades-interval-against-a-still-view.md)). The engine did not count wind in a shader as motion, so it took a view of swaying plants for a still one.

## Look

A shadow that trails by less than a texel is the shadow that the map can show. A caster that moves faster gets its draws, as before. No one has compared the shadows of plants in a gust side by side in motion yet.

## Decision

1. **A sum for each far cascade.** Each frame adds the largest move of any caster in the box that the layer holds. The cascade draws once the sum passes one texel, and the sum starts again. The sum is never less than the way of any one caster.
2. **Casters that travel** count by their matrices of two frames: the way of the bounding sphere's middle, and the turn and growth about it. A batch with more rows than are worth measuring counts as moving by any distance.
3. **Casters that sway** count by the most that their material moves a vertex in a second. A material gives it with `setSwaySpeed`. The grass and cloth add-ons give their own. One that gives none makes the cascades draw in every frame, so no shadow trails unnoticed.
4. **Figures with a skeleton or morph targets** count by the way of their body plus a limb that moves at 3 m/s. This bound is a choice. The engine keeps one pose, so it cannot measure the limbs, and keeping a second one costs memory for every figure. A faster limb may trail by more than a texel until the turn.
5. **Small casters** of up to four texels across do not count. Their shadow in that map is a faint spot.
6. **A caster that appears or disappears** makes the cascade draw at once.
7. **A light that turns** makes a cascade draw once the turn would move a shadow by a texel. Before, a kept layer waited for its turn.
8. **A view that holds swaying casters is not still**, so its cascades keep their turns.

Rejected:

- **Follow every caster that travels in every frame**, as D-16 did. A person who walks far away moves less than a texel between two turns.
- **An option for the author.** The texel gives the answer in every scene.
- **A second pose for each figure**, to measure its limbs.

## Consequences

- `Material.setSwaySpeed` and the wind add-on's `field.pace` are new. The guide's page on shadows and the skill explain them.
- A scene with cars in its far cascade still draws it in most frames.
- `followMovingCasters: false` keeps every far cascade to its turns, as before.
