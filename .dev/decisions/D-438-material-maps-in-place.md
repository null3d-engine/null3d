# D-438: A material's maps change in place, and a prefab gives its file's material values

Status: decided and built: `material.setMaps`, the light map values that `set` takes, `prefab.materialValues` and `prefab.mapsOf`. The browser check of the picture and the material count, and the demo, are pending. Task: Velvet Pool first frame, item 4.

Summary: A standard material's or a decal's maps change in place with `material.setMaps({...})`. A game that adds baked light to a loaded model then takes no new material places. The call `set` also takes `probeReflections`, `lightMapOffset`, `lightMapRepeat` and `lightMapDecode`. A prefab gives each file material's name, values and maps in file order, so a game needs no second download to read them.

## Question

A game that bakes light for its venue rebuilds the venue's materials with light maps. Today it makes a new material for each light-mapped model, 152 for its venue. It also fetches each model file again to read the material values. How does a game give a loaded model's materials a light map, without new materials and without a second download?

## Rule

- A material with a light map that `setMaps` gave draws the same picture as a material created with that light map, on both GPU paths.
- The swap takes no new place in the table of 1,024 materials, and the scene's material count stays the same.
- A swap never changes what a material's pipeline is built from in a way that its creation would refuse. A map that needs a feature the material lacks is refused with an error that says how to fix it.
- The values that the prefab gives make the same material that the loader made.

## Data

Pending: the browser check of the picture and the material count on both GPU paths.

How the data was produced: the unit tests in `packages/engine/src/scene/materials.test.ts` compare a swapped material with a material created with the same maps. They compare the rows, the maps and the flags. The loader test in `packages/engine/src/scene/gltf-load.test.ts` makes a file's material from `prefab.materialValues` and compares it with the loader's.

## Look

The options look the same: a swapped material and a new material with the same maps draw the same picture.

## Decision

The core's `setMaterialMap` already puts a texture in a material's slot in place. It marks the draw tables for a rebuild in the next frame. The rebuild works out each material's pipeline key from its live maps, and its bind groups and WebGL2's shared texture units from its slots. So a swap needs no new material and no new core call.

A material that gains its first map moves to the shader variant that samples maps, as a new material with that map would.

The call `setMaps` takes the map options of `materials.standard` and `lightMapDirection`. A texture sets a map, `null` takes it away, and a map left out stays.

It applies the rules of a new material to the merged set of maps. Development builds throw E1217 for a map that a new material would refuse, and production builds leave it out. It also refuses three kinds of change:

- A map that needs a feature bit that the material lacks. That is a layer's map without its layer, a transmission or thickness map without transmission, and the diffuse transmission maps without diffuse transmission. These bits choose the shader builds and the slot layout, so the map cannot draw on the material's pipeline. The error names the option to create the material with, such as `clearcoat: 0`.
- A normal map on a material created with a bump map, and the bump map, the displacement map and `parallax`. They set how the material bends its normals and moves its vertices, which the material fixes at creation.
- The maps of an unlit material, a shadow catcher and a custom material. Their textures stay as created.

Production builds keep the old map where development builds refuse one of these. A light map that goes takes its direction with it, unless the call gives a direction. The drawing rules already leave out a direction without its light map.

A light map with another bake scale writes the light map strength again, as the intensity that the page set times the new scale. The material keeps that intensity on the script side for this.

The Needle RGBM decode of a light map is a flag in the material's row, which the shader reads at each pixel. It chose no shader build. So `set` changes `lightMapDecode`, and a swap between a plain and an RGBM light map gives both calls. The core's creation-only feature bit for it is gone.

The light map's placement and the probe setting are row values or row flags too, so `set` takes `probeReflections`, `lightMapOffset` and `lightMapRepeat`. A new material takes the placement and the decode without a light map too, so one rule holds for creation and `set`. The values wait in the row for a light map that `setMaps` gives.

The prefab keeps the record that the loader makes each file material from: its name, whether it is unlit, its values and its maps. The values leave out what depends on the part that draws the material. That is vertex colors, flat shading, the node's light map, and the normal map's green turned over for a part without tangents. The call `prefab.mapsOf(material)` replaces the private field that the game read, and its maps cover every texture slot.

Each entry also lists the materials that draw it. A part draws a copy of the material where it has vertex colors, shades flat, has a node's light map or lacks tangents. One loop over the list reaches every copy.

Options rejected:

- A new material for each light-mapped model, as the game does today. It takes 152 places of 1,024 for the venue, and a place for each scale of a model.
- Swapping a map that changes a feature bit, by rebuilding the material's pipeline in place. The feature bits fix the slot layout that other maps already fill, so the swap would have to move maps between slots. A material created with the feature is the cheaper and clearer path.
- Re-reading the model file for the material values. It costs a download for each model, which is the cost that the game wants to drop.

## Consequences

- `packages/engine/src/scene/resources.ts` adds `setMaps` and `MapChanges`. `set` takes `probeReflections`, `lightMapOffset`, `lightMapRepeat` and `lightMapDecode`.
- The core drops the RGBM feature bit from `materials.rs`, and `constants.rs` exports the RGBM row flag that `set` changes.
- `packages/engine/src/scene/prefab.ts` adds `materialValues`, `mapsOf` and `PrefabMaterialValues`, and `PrefabMaps` covers every texture slot. `gltf.ts` makes its materials from that record.
- The materials page, the assets page, the baked light guide and the materials concept page describe the swap. So do the develop skill's quick reference and the three.js mapping. D-63 and D-412 point here.
