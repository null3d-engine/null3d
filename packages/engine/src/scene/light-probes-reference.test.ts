// The bake's later bounces beside exact light: the engine's own live grid of a room, baked with no
// browser, against the path tracer of the tests' light reference.
import { describe, expect, it } from 'bun:test';
import {
	hitRoom,
	PALE_LANE,
	type Rgb,
	type Room,
	surfaceAxes,
	traceRoom,
	type Vec3,
	WHITE_ROOM,
} from '../../../../tests/lib/light-reference';
import {
	type BakeProbesOptions,
	bakeProbes,
	type LightProbeGridData,
	PROBE_CHANNELS,
	sampleGrid,
} from './light-probes';

/**
 * The scene that a bake of `room` casts its rays in. Its walls and its floor are solid, so a ray that
 * starts past them starts inside a wall.
 */
function roomScene(room: Room): Parameters<typeof bakeProbes>[0] {
	return {
		raycastBatchFaces(
			rays: Float32Array,
			_options: unknown,
			hits: {
				distances: Float32Array;
				instances?: Int32Array;
				points?: Float32Array;
				normals?: Float32Array;
			},
			backFacing: Uint8Array,
		) {
			for (let s = 0; s < rays.length / 6; s++) {
				const [ox, oy, oz, dx, dy, dz] = rays.subarray(s * 6, s * 6 + 6);
				backFacing[s] = Number(
					Math.abs(ox as number) > room.width / 2 ||
						Math.abs(oz as number) > room.depth / 2 ||
						(oy as number) < 0,
				);
				hits.distances[s] = backFacing[s] ? 0.1 : -1;
				if (backFacing[s]) continue;
				const hit = hitRoom(
					room,
					[ox as number, oy as number, oz as number],
					[dx as number, dy as number, dz as number],
				);
				if (!hit) continue;
				const { normal } = surfaceAxes(hit.surface);
				hits.distances[s] = hit.t;
				if (hits.instances) hits.instances[s] = hit.surface;
				hits.points?.set(hit.point, s * 3);
				hits.normals?.set(normal, s * 3);
			}
		},
	} as unknown as Parameters<typeof bakeProbes>[0];
}

/** The engine's live probe grid of `room`, whose probes stand `spacing` meters apart. */
function bakeRoom(
	room: Room,
	spacing: number,
	options: Partial<BakeProbesOptions> = {},
): LightProbeGridData {
	const [hw, hd] = [room.width / 2 - 0.01, room.depth / 2 - 0.01];
	return bakeProbes(roomScene(room), {
		box: { min: [-hw, 0.01, -hd], max: [hw, room.height - 0.01, hd] },
		spacing,
		samples: 128,
		distance: 1000,
		liveBounce: true,
		albedo: (_, surface) => room.albedos[surface],
		...options,
	}).finish();
}

/** The light that a surface at `point` sends back by a live grid, under a white sky of radiance 1. */
function gridLight(grid: LightProbeGridData, point: Vec3, normal: Vec3, albedo: Rgb): Rgb {
	const out = new Float32Array(4);
	sampleGrid(
		grid.coefficients,
		grid.validity,
		grid.skyVisibility,
		grid.counts,
		grid.origin,
		grid.spacing,
		...point,
		...normal,
		new Float32Array(PROBE_CHANNELS),
		out,
		true,
	);
	const sky = out[3] as number;
	return [0, 1, 2].map(
		(c) => (albedo[c] as number) * ((out[c] as number) / Math.PI + sky),
	) as unknown as Rgb;
}

describe('the probe bake beside the reference', () => {
	/** The heights on the -x wall where a grid of `bounces` is compared, and its share of the exact light. */
	const share = (room: Room, spacing: number, heights: readonly number[], bounces: number) => {
		const grid = bakeRoom(room, spacing, { bounces });
		let [mine, exact] = [0, 0];
		for (const height of heights) {
			const at = [-room.width / 2, height, 0] as const;
			mine += gridLight(grid, at, [1, 0, 0], room.albedos[1])[0];
			exact += traceRoom(room, height, 0, 16_384, 3, [1, 1, 1], 1).total[0];
		}
		return mine / exact;
	};

	it("gives a white room's walls the light of every bounce", () => {
		const heights = [0.5, 1, 1.5, 2, 2.5];
		expect(share(WHITE_ROOM, 0.5, heights, 1)).toBeLessThan(0.86);
		const all = share(WHITE_ROOM, 0.5, heights, 8);
		expect(all).toBeGreaterThan(0.93);
		expect(all).toBeLessThan(1.05);
	});

	it("gives the plaster of a pale lane the light of every bounce, at the Island's spacing", () => {
		const heights = [2, 3, 4, 5, 6];
		expect(share(PALE_LANE, 3, heights, 1)).toBeLessThan(0.84);
		const all = share(PALE_LANE, 3, heights, 8);
		expect(all).toBeGreaterThan(0.95);
		expect(all).toBeLessThan(1.05);
	});
});
