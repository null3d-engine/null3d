# D-566: Parts of the lit shaders join on first use

Status: decided and built.

Summary: colored shadows, wetness, surface masks, hexagon tiling, the light probe grid, the fog that takes the sky's color and the cheap light under the surface are parts of the lit shaders. A built shader holds a short form of each part's functions, which gives what a scene without the part shows. The engine puts the full functions in as text when a scene first asks. A scene without a part downloads no code for it and runs no test for it, and no part adds a shader build.

## Question

Many looks change a few lines of the shader that draws every lit surface, and most scenes use few of them. How does such a look reach the shader without a cost to the scenes that do not use it: not in the start's download, not in the frame's time, and not in the count of shader builds?

## Rule

- A scene that does not use a look draws with shaders that hold neither its code nor a test for it.
- The look adds no permutation bit and no template with builds of its own. A bit doubles the builds of each lit material, and every build costs time in the shader build and bytes in the package.
- The look works on WebGPU, compatibility mode and WebGL2, in the engine's own materials and in custom ones.
- An edit of the shader library that no longer fits a part stops the shader build.

## Data

| Way | A scene without the look | Shader builds |
| --- | --- | --- |
| A branch in every lit shader | Downloads the code and runs the test. The tint's branch alone cost up to 7% of the GPU time of a frame ([D-548](D-548-tinted-shadows.md)) | None more |
| A permutation bit | Pays nothing | Twice as many for each bit |
| Templates of their own | Pays nothing | All of the lit material's again. The lookup under the surface alone added about half as many shader builds as the engine had |
| A join of text on first use | Pays nothing | One more for each GPU path |

How the data was produced: the shares of the frame time come from the GPU check of D-548, and the counts of builds from the shader manifest's lists.

## Look

The options draw the same picture. With the join, a material that asks for a part after the first frame draws without it until the code has arrived, for one or a few frames.

## Decision

- A function of the shader library that a part changes has a short form, and a full form under `OBJECT_PARTS`. `object_parts.wgsl` is the one build of the full forms. No pass draws with it.
- A sketch's call that needs a part names it among the features to preload: a material with `wetness`, `hexTiling`, `surfaceMasks` or `shadowTransmission`, a light probe grid, or a fog without a color under the physical sky. The light under the surface asks through its templates, as only the thread that draws knows whether the blur has taps.
- The thread that draws loads the joiner and the build, and puts the functions into every shader that has the short ones, with the functions, structs, constants and resources that they call and the shader lacks. All parts of a scene go into each shader, and a value in the material's row still switches a part off for one material.
- Before the first frame, pipelines wait for the code, so the first frame is whole. After it, a pipeline whose shader changes builds again in the background, and the old one draws until then.
- The stored list of a start's pipelines ends with a word that names the code, so the next start loads the code beside its early builds.
- The soft edges of shadows join the same way ([D-508](D-508-soft-sun-shadows.md)) after the parts, because they change functions that the colored shadows add.
- A part reads three copies of a map through the shader's own function, which the join keeps under a second name. So a part never copies the way that a shader reads its textures.
- The shader build joins every part into every built shader that has a short form, and stops where one does not fit.
- `preload` names no feature for the parts. A game that must fetch nothing while it plays makes a material with each look before its first frame, hidden or not.

One file holds every part. A file for each part was rejected: a scene that uses one of them downloads a few kilobytes more, and in return the joiner knows one build, and the parts share the functions that they call.

## Consequences

- A new look that few scenes use, and that changes values rather than the shape of the shader, becomes a part: a short form in the library, the full form under `OBJECT_PARTS`, a call in `object_parts.wgsl`, a line in `PART_FUNCTIONS` and a call that asks for it.
- A part's functions take plain numbers and vectors. The compiler for WebGL2 splits a struct in a parameter list into its fields, whose number differs between builds.
- `late-code.ts` holds what the start needs to ask for the code, and `part-joiner.ts`, `sun-joiner.ts` and `shader-text.ts` load with it.
