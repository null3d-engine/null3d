// The types of the light-map placement module (placement.js), which is plain JavaScript, so that
// Node runs it as it stands in the asset tool. It is public as `@null3d/engine/light-map-placement`.

/** A node's light map as Needle's `MeshRenderer` names it. */
export interface NeedleLightMap {
	/** The map's index among the light maps of the file. */
	index: number;
	/** The scale of the node's coordinates, across and down. */
	scale: [number, number];
	/** The offset of the node's coordinates, across and down, with the vertical one from the top. */
	offset: [number, number];
}

/** The scale and offset of a light map's coordinates as the engine's material takes them. */
export interface LightMapPlacement {
	/** What the coordinates are multiplied by: the material's `lightMapRepeat`. */
	readonly repeat: readonly [number, number];
	/** What is added after: the material's `lightMapOffset`. */
	readonly offset: readonly [number, number];
}

/**
 * The light map that a node's `NEEDLE_components` extension names through its `MeshRenderer`
 * component, or undefined for a node without one, or one whose index is not a whole number of 0 or
 * more. A scale or offset member that is not a finite number takes its default: 1 for a scale, 0
 * for an offset.
 */
export declare function needleLightMap(extension: unknown): NeedleLightMap | undefined;

/**
 * The scale and offset that the engine's material gives a light map's coordinates for a Needle
 * placement. Needle counts its vertical offset from the top, so the engine's is one less the scale
 * and Needle's offset.
 */
export declare function needlePlacement(lightMap: {
	readonly scale: readonly [number, number];
	readonly offset: readonly [number, number];
}): LightMapPlacement;
