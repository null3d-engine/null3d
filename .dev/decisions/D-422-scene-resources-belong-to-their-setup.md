# D-422: Scene resources belong to their setup

Status: decided, and built. `engine.swapScene` frees every material, mesh, texture, prefab and model, and a material that a swap freed throws E1101 that names the swap.

Summary: Every material, texture, mesh, prefab and model belongs to the setup that made it. A swap frees all of them, and the new setup makes its own. The engine cannot skip a resource that a page keeps: the new scene does not exist yet. A kept material therefore receives E1101 with the fix, rather than silent reuse.

## Question

How does a page reuse a resource across `engine.swapScene`, and why does the engine free a material that the next setup still references?

## Rule

A resource belongs to the setup that made it. `engine.swapScene` frees every material, texture, mesh, prefab and model, including those that an earlier setup made. The new setup makes its own. A call that uses a material that a swap freed throws E1101. Its message names the swap and says to make the material again in each setup.

## Data

**The reproduction.** A page caches a `Material` in a module-level variable, as a venue viewer does when it reuses materials between venues. The same sketch module runs again after a swap, so the variable still holds the object.

1. The first setup with the cache makes an unlit material and stores it.
2. The page swaps to a mesh scene. The swap runs the old sketch's `onDestroy`, then `disposeScene`: it destroys the old scene's contents and prefabs, then calls `geometry.destroyAll`, `materials.destroyAllForSwap` and `textures.destroyAll`. The cached material belongs to the previous setup, so it is freed.
3. The page swaps back to the same sketch module. Its setup reads the cached material.
4. A call that uses the material, such as `scene.createMesh`, reads its id and throws E1101. The message names the swap and says to make the material again, so the reader sees the cause. The swap rejects and the engine draws an empty scene.

**Why the engine cannot skip a referenced material.** `disposeScene` destroys the old scene's objects before it sweeps the resources. The new scene does not exist until its setup runs. The engine therefore sees no new scene reference. Only the page's JavaScript reference remains, and the engine cannot read it.

## Look

The options change no pixels. They differ only in which calls fail and with what message.

## Decision

1. **Resources belong to the setup that made them.** `Materials.destroyAllForSwap` frees each material through `destroyForSwap`, which marks it as freed by a swap. The material's id getter then throws E1101 with this message: "a call used a material of `<call>()` after `engine.swapScene()` freed it. A swap frees the materials that the previous setup made; make the material again in each setup."
2. **A model's teardown marks its materials too.** A swap destroys each tracked model with `Prefab.destroyForSwap`, which frees each live material that the load made through `destroyForSwap`. A material from `assets.loadGltf` therefore names the swap. A sketch that frees a model itself calls `prefab.destroy()`, whose materials keep the plain message.
3. **The setup's context states the lifetime.** The TSDoc on `materials`, `geometry`, `textures` and `assets` says that a swap frees what an earlier setup made. `swapScene`'s TSDoc states the same contract.
4. **The E1101 page and fix give the swap case.** A material that a swap freed throws in every build. The fix says to make the material again, or to keep its options and build a new one.
5. **A test drives the cross-scene case.** The scene-swap browser test caches a material in one setup, swaps away, then back. It asserts the E1101 rejection, that the message holds the swap's words, that the scene is empty, and that a fresh material recovers. Unit tests cover a material built through `ctx.materials` and one that a loaded model owns, and one that a sketch destroyed before the swap.

The options that this record rejects:

- **A keep list on `swapScene`.** A page would name resources to keep across the swap. The engine would track objects outside the scene across setups, and every setup would have to know which resources it inherited. A stale reference would then be legal for one resource and fatal for another, which is harder to learn than one rule.
- **Skip materials that the next scene references.** The new scene does not exist when the sweep runs, so the engine has no set of referenced materials to test. Only JavaScript references remain, and the engine cannot see them.
- **Lazy revival.** A call on a freed material would make it again, but the slot now names another material. A revival would bind the old handle to the wrong material. It would need a generation for every slot and hide the ownership mistake that the error names.
- **Keep the old message for a swapped material.** A page would read "after its destroy()" and look for a destroy that never ran. The swap's own words name the event and the fix.

## Consequences

- `Materials.destroyAllForSwap` frees every material that a swap owns, through `destroyForSwap`, which marks it as freed by a swap.
- A swap destroys each tracked model with `Prefab.destroyForSwap`, so a material that `assets.loadGltf` made also names the swap. A model that the sketch destroyed itself keeps the message of `destroy`.
- A material that a swap freed throws the swap's E1101 in every build. One that a sketch destroyed keeps the message of `destroy`.
- The engine's own post tables follow the same lifetime. A scene's grading table and lookup table are textures of that setup. `disposeScene` clears both handles in the core before `textures.destroyAll`, so no frame of the next setup names a texture that the store freed. `GradeTable.write` makes a texture when it has none or the store freed the one it held. A later setup that asks for a white balance therefore bakes its own table.
- A frame group follows the same lifetime. The frame's texture work can free the array that the previous frame's light probe grid named. The frame therefore reads the grid again before it rebinds a view whose environment or probe array changed. The binding then names the grid that the store holds, never the texture that the same list destroyed.
- The scene-swap browser test swaps a graded, mapped scene in twice with an ungraded scene between them. The graded scenes also set an environment and a light probe grid, and the ungraded scenes set neither. The ungraded scene sets a lookup table after a few frames, which builds the final pass's group again. The test asserts that both graded scenes draw the same grade and that no failure or warning names a freed texture.
- The engine, sketch and error docs state the lifetime, and the develop skill's recipes and performance references repeat the rule.
- A page that caches materials caches their options instead, and builds a new `Material` in each setup. A cache of texture descriptions works the same way.
