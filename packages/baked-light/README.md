# Baked light for null3D

`@null3d/baked-light` holds the format contract for a baked light map. The null3D engine and the asset tool share it, so a tool outside the engine reads and writes the same file. The modules are plain JavaScript, with a declaration file beside each. The package has no dependencies and needs no engine.

## Entry points

| Entry point | What it holds |
| --- | --- |
| `@null3d/baked-light/payload` | The file's members, its reader, its payload sizes and its memory figures |
| `@null3d/baked-light/stats` | The zero and near-black figures, the direction figures, the diffs and the guarded direction weight |
| `@null3d/baked-light/half-float` | `toHalfFloat` and `halfToFloat` |
| `@null3d/baked-light/placement` | The Needle light map renderer and the placement that it gives |

## Install

```sh
bun add @null3d/baked-light
```

## Use

```ts
import { readLightMap, readLightMapPayloads } from '@null3d/baked-light/payload';
```

A tool that reads or writes a baked light map imports the package directly. The engine re-exports the stats and placement modules as `@null3d/engine/light-map-stats` and `@null3d/engine/light-map-placement`, so existing imports keep working.

The file format is in the [baked light data guide](https://github.com/null3d-engine/null3d/blob/main/docs/guides/baked-light-data.md).
