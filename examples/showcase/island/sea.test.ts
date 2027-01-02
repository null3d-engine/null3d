// The bay's shore map covers the whole active shore band: the surf band reaches about 66 m out into
// the water and the wash about 35 m up the sand, and the map's border fade must stay outside it.
import { describe, expect, it } from 'bun:test';
import { type ShoreMap, shoreEdge } from '@null3d/water';
import { PLANT_LAYER } from '../../lib/layers';
import { BAY } from './island';
import { SHORE, seaMirrorLayers, seaSegments } from './sea';

const BOX: ShoreMap = {
	origin: SHORE.origin,
	size: SHORE.size,
	width: SHORE.width,
	height: SHORE.height,
	cell: [SHORE.size[0] / SHORE.width, SHORE.size[1] / SHORE.height],
	data: new Float32Array(0),
};

describe('the bay’s shore box', () => {
	it('keeps the beach, the breakers and the wash at full shore strength', () => {
		let least = 1;
		for (let t = 0; t <= 1; t += 0.005) {
			const angle = BAY.from + BAY.sweep * t;
			// The active band runs about 66 m out into the water and 35 m up the sand.
			for (let off = -70; off <= 40; off += 5) {
				const x = BAY.x + Math.cos(angle) * (BAY.radius + off);
				const z = BAY.z + Math.sin(angle) * (BAY.radius + off);
				least = Math.min(least, shoreEdge(x, z, BOX));
			}
		}
		expect(least).toBe(1);
	});
});

describe('the lowest tier’s coarser sea', () => {
	it('halves the surface segments and draws the sky alone into the mirror', () => {
		expect(seaSegments(192, true)).toBe(96);
		expect(seaSegments(192, false)).toBe(192);
		expect(seaSegments(40, true)).toBe(32);
		expect(seaMirrorLayers(true)).toBe(0);
		expect(seaMirrorLayers(false)).toBe(1 | PLANT_LAYER);
	});
});
