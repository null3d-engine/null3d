// Where a model's node places its light map, as a Needle export writes it: the map's index among the
// file's light maps, and the scale and offset of the node's light map coordinates. The engine's glTF
// reader and the asset tool read the placement here, so the tool samples a map where the engine
// draws it.
//
// The module imports nothing and runs no code at its load, so Node runs it as it stands in the asset
// tool, and the glTF worker's bundle takes only the reader.

/**
 * The light map that a node's `NEEDLE_components` extension names through its `MeshRenderer`
 * component: the map's index, and the scale and offset of the node's coordinates as Needle writes
 * them. Undefined for a node without one, or one whose index is not a whole number of 0 or more. A
 * scale or offset member that is not a finite number takes its default: 1 for a scale, 0 for an
 * offset.
 *
 * @param {unknown} extension The node's `NEEDLE_components` object.
 * @returns {import('./placement').NeedleLightMap | undefined}
 */
export function needleLightMap(extension) {
	const components = /** @type {{ builtin_components?: unknown } | undefined} */ (extension)
		?.builtin_components;
	if (!Array.isArray(components)) return undefined;
	for (const value of components) {
		const component = /** @type {Record<string, unknown> | undefined} */ (value);
		if (component?.name !== 'MeshRenderer') continue;
		const index = component.lightmapIndex;
		if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) return undefined;
		const held = /** @type {Record<string, unknown>} */ (component.lightmapScaleOffset ?? {});
		return {
			index,
			scale: [finite(held.x, 1), finite(held.y, 1)],
			offset: [finite(held.z, 0), finite(held.w, 0)],
		};
	}
	return undefined;
}

/**
 * The scale and offset that the engine's material gives a light map's coordinates for a Needle
 * placement: it multiplies the coordinates by the scale, then adds the offset. Needle counts its
 * vertical offset from the top of the map, so the engine's vertical offset is one less the scale
 * and Needle's offset.
 *
 * @param {{ readonly scale: readonly [number, number], readonly offset: readonly [number, number] }} lightMap
 * @returns {import('./placement').LightMapPlacement}
 */
export function needlePlacement(lightMap) {
	return {
		repeat: lightMap.scale,
		offset: [lightMap.offset[0], 1 - lightMap.scale[1] - lightMap.offset[1]],
	};
}

/**
 * `value` when it is a finite number, else `fallback`.
 *
 * @param {unknown} value
 * @param {number} fallback
 */
function finite(value, fallback) {
	return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
