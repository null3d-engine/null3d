// The light tracer against light that can be worked out another way: the box room's own tracer,
// closed rooms whose light is a plain sum, the engine's formulas for its lamps, and the shape of
// the sky. Each room answers the tracer's four questions with a few lines of its own.
import { describe, expect, it } from 'bun:test';
import {
	LIGHT_KIND_POINT,
	LIGHT_KIND_RECT,
	LIGHT_KIND_TUBE,
} from '../../packages/engine/src/generated/core.ts';
import type { LampIrradiance, TracedLamp } from './light-lamps.ts';
import { COLOURED_ROOM, hitRoom, type Room, surfaceAxes, traceRoom } from './light-reference.ts';
import {
	BOUNCES,
	type LightScene,
	partAt,
	SOURCES,
	type TracedLight,
	traceLight,
} from './light-tracer.ts';
import type { Surface } from './surface-rules.ts';

// The engine's formula comes by a name that the type check does not follow, because its types need the
// browser's, which this folder's check leaves out.
const LIGHT_PROBES: string = '../../packages/engine/src/scene/light-probes.ts';
const { lampIrradiance } = (await import(LIGHT_PROBES)) as { lampIrradiance: LampIrradiance };

const MATTE: Surface = {
	diffuse: [0.7, 0.7, 0.7],
	specular: [0, 0, 0],
	blended: [0, 0, 0],
	grazing: 0,
	roughness: 0.045,
	emission: [0, 0, 0],
};

/** A scene that nothing stands in, under a white sky. */
const OPEN: LightScene = {
	cast: (_, count, hits) => void hits.distances.fill(-1, 0, count),
	surface() {},
	blocked: (_, count, __, out) => void out.fill(0, 0, count),
	sky: (_, __, ___, out) => void out.fill(1),
	suns: [],
	lamps: [],
	lampBody: 0,
	lampIrradiance,
};

/** The inside of a ball of radius 1, whose walls all have one surface. Its light is the same everywhere. */
function ball(surface: Surface, extra: Partial<LightScene> = {}): LightScene {
	const cast: LightScene['cast'] = (rays, count, hits) => {
		for (let i = 0; i < count; i++) {
			const [x, y, z, dx, dy, dz] = rays.subarray(i * 6, i * 6 + 6) as unknown as number[] & {
				length: 6;
			};
			const b = x! * dx! + y! * dy! + z! * dz!;
			const t = -b + Math.sqrt(Math.max(0, b * b - (x! * x! + y! * y! + z! * z! - 1)));
			hits.distances[i] = t;
			const point = [x! + t * dx!, y! + t * dy!, z! + t * dz!];
			hits.points.set(point, i * 3);
			hits.normals.set(
				point.map((v) => -v),
				i * 3,
			);
		}
	};
	return {
		...OPEN,
		cast,
		surface: (_, out) => void Object.assign(out, surface),
		sky: () => {
			throw new Error('no light leaves a closed ball');
		},
		...extra,
	};
}
/** A point on the ball's wall, seen from inside. */
const ON_BALL = [0, -1, 0, 0, 1, 0];

/** The box room of tests/lib/light-reference.ts as the tracer sees it. */
function box(room: Room): LightScene {
	let met: number[] = [];
	return {
		...OPEN,
		cast(rays, count, hits) {
			met = [];
			for (let i = 0; i < count; i++) {
				const at = (k: number) => rays[i * 6 + k] as number;
				const hit = hitRoom(room, [at(0), at(1), at(2)], [at(3), at(4), at(5)]);
				hits.distances[i] = hit ? hit.t : -1;
				met.push(hit?.surface ?? -1);
				if (!hit) continue;
				hits.points.set(hit.point, i * 3);
				hits.normals.set(surfaceAxes(hit.surface).normal, i * 3);
			}
		},
		surface: (index, out) =>
			void Object.assign(out, MATTE, { diffuse: [...room.albedos[met[index] as number]!] }),
	};
}

/** The light of one source and bounce count, as the mean of its channels. */
const part = (light: TracedLight, source: (typeof SOURCES)[number], bounce: number): number => {
	const at = partAt(SOURCES.indexOf(source), bounce);
	return (light.parts[at]! + light.parts[at + 1]! + light.parts[at + 2]!) / 3;
};
const trace = (scene: LightScene, places: number[], paths = 32_768) =>
	traceLight(scene, places, { paths, seed: 3 });

describe('the light tracer', () => {
	it('gives a card under an open white sky the sky and nothing more', () => {
		const [light] = trace(OPEN, [0, 0, 0, 0, 1, 0], 512);
		expect(light!.total[0]).toBeCloseTo(1, 6);
		expect(part(light!, 'sky', 0)).toBeCloseTo(1, 6);
		expect(light!.error).toBeLessThan(1e-6);
	});

	it('finds the same light in the box room as the room tracer, bounce by bounce', () => {
		for (const x of [-2.4, 0, 2.4]) {
			const [light] = trace(box(COLOURED_ROOM), [x, 1e-4, 0, 0, 1, 0]);
			const room = traceRoom(COLOURED_ROOM, x, 0, 65_536, 5);
			// The room's floor has an albedo of 0.7, and the tracer's card is white.
			for (const [bounce, of] of [room.direct, room.once, room.twice, room.later].entries())
				for (let c = 0; c < 3; c++)
					expect(Math.abs(light!.parts[partAt(0, bounce) + c]! - of[c]! / 0.7)).toBeLessThan(0.012);
		}
	});

	it('keeps every bounce of a closed room, where a glowing wall sums to a plain series', () => {
		const glowing = { ...MATTE, emission: [0.3, 0.3, 0.3] as [number, number, number] };
		const [light] = trace(ball(glowing), ON_BALL);
		// Each meeting with the wall adds its glow, and each bounce keeps 0.7 of the light.
		expect(part(light!, 'glow', 0)).toBeCloseTo(0.3, 5);
		expect(part(light!, 'glow', 1)).toBeCloseTo(0.3 * 0.7, 2);
		expect(part(light!, 'glow', 2)).toBeCloseTo(0.3 * 0.49, 2);
		expect(light!.total[0]).toBeGreaterThan(0.99);
		expect(light!.total[0]).toBeLessThan(1.01);
		// Direct light and one bounce hold about half of it, as in any closed room of that albedo.
		const early = part(light!, 'glow', 0) + part(light!, 'glow', 1);
		expect(early / light!.total[0]).toBeCloseTo(1 - 0.49, 2);
	});

	it('counts the paths that its bounce limit cuts', () => {
		const white = { ...MATTE, diffuse: [1, 1, 1] as [number, number, number] };
		const [light] = traceLight(ball(white), ON_BALL, { paths: 256, bounces: 8 });
		expect(light!.cut).toBe(256);
	});

	it('neither makes nor loses light on a white, rough surface with no shine', () => {
		// A white ball sends all light on, so the light of a glow stays at the count of its walls.
		const white: Surface = { ...MATTE, diffuse: [1, 1, 1], roughness: 1, emission: [1, 1, 1] };
		const [light] = traceLight(ball(white), ON_BALL, { paths: 65_536, bounces: 4 });
		expect(Math.abs(light!.total[0] - 4)).toBeLessThan(0.05);
		expect(light!.error).toBeLessThan(0.05);
	});

	it('takes the light that the shine reflects from the diffuse light, and sends it on', () => {
		const glow: [number, number, number] = [1, 1, 1];
		const shiny: Surface = {
			...MATTE,
			diffuse: [0, 0, 0],
			specular: [0.04, 0.04, 0.04],
			blended: [0.04, 0.04, 0.04],
			grazing: 1,
			roughness: 0.5,
			emission: glow,
		};
		const kept = (surface: Surface) => {
			const [light] = traceLight(ball(surface), ON_BALL, { paths: 65_536, bounces: 2 });
			return part(light!, 'glow', 1);
		};
		const mirror = kept(shiny);
		const both = kept({ ...shiny, diffuse: [1, 1, 1] });
		// The mirror part alone sends back a few percent, and white under it stays near all.
		expect(mirror).toBeGreaterThan(0.03);
		expect(mirror).toBeLessThan(0.12);
		expect(both).toBeGreaterThan(0.93);
		expect(both).toBeLessThan(1.03);
	});

	it('gives a card the sun by its angle, and none behind a wall', () => {
		const sun = { toward: [0, 0.6, 0.8], color: [3, 2, 1], halfAngle: 0.005 } as const;
		const [light] = trace(
			{ ...OPEN, sky: (_, __, ___, out) => void out.fill(0), suns: [sun] },
			[0, 0, 0, 0, 1, 0],
		);
		for (let c = 0; c < 3; c++)
			expect(light!.total[c]!).toBeCloseTo((0.6 * sun.color[c]!) / Math.PI, 3);
		expect(part(light!, 'sun', 0)).toBeGreaterThan(0);
		const walled = {
			...OPEN,
			sky: OPEN.sky,
			suns: [sun],
			blocked: (_: unknown, count: number, __: unknown, out: Uint8Array) =>
				void out.fill(1, 0, count),
		};
		expect(part(trace(walled, [0, 0, 0, 0, 1, 0], 64)[0]!, 'sun', 0)).toBe(0);
	});

	const lamp: TracedLamp = {
		kind: LIGHT_KIND_POINT,
		color: [4, 3, 2],
		position: [0.4, 2, 0.3],
		forward: [0, -1, 0],
		xAxis: [1, 0, 0],
		yAxis: [0, 0, 1],
		range: 12,
		decay: 2,
		angle: 1,
		penumbra: 0,
		width: 1.6,
		height: 0.7,
		radius: 0.05,
	};
	const LAMPS: Record<string, TracedLamp> = {
		'a point light': lamp,
		'a rectangle': { ...lamp, kind: LIGHT_KIND_RECT, yAxis: [0, 0, -1] },
		'a tube': { ...lamp, kind: LIGHT_KIND_TUBE, forward: [1, 0, 0] },
	};
	for (const [name, one] of Object.entries(LAMPS))
		it(`gives ${name} the light of the engine's own formula, alone and among others`, () => {
			const dark = {
				...OPEN,
				sky: (_: number, __: number, ___: number, out: Float64Array) => void out.fill(0),
			};
			const other: TracedLamp = { ...lamp, position: [-3, 1, 0], color: [1, 1, 1] };
			for (const lamps of [[one], [one, other]]) {
				const expected = [0, 0, 0];
				for (const each of lamps) {
					const own = new Float32Array(3);
					lampIrradiance(each, 0.1, 0, -0.2, 0, 1, 0, own);
					for (let c = 0; c < 3; c++) expected[c]! += own[c]! / Math.PI;
				}
				const [light] = trace({ ...dark, lamps }, [0.1, 0, -0.2, 0, 1, 0], 65_536);
				for (let c = 0; c < 3; c++)
					expect(Math.abs(light!.total[c]! / expected[c]! - 1)).toBeLessThan(0.02);
				expect(part(light!, 'lamps', 0)).toBeGreaterThan(0);
			}
		});

	it('leaves out the body of a point lamp from its shade, by the distance that the scene gives', () => {
		const reaches: number[] = [];
		const scene: LightScene = {
			...OPEN,
			lamps: [lamp],
			lampBody: 0.5,
			blocked(_, count, reach, out) {
				reaches.push(...reach.subarray(0, count));
				out.fill(0, 0, count);
			},
		};
		trace(scene, [0.4, 0, 0.3, 0, 1, 0], 4);
		for (const reach of reaches) expect(reach).toBeCloseTo(1.5, 5);
		expect(reaches.length).toBe(4);
	});

	it('names an error that shrinks as paths grow, and holds the truth within a few of it', () => {
		const glowing = { ...MATTE, emission: [0.3, 0.3, 0.3] as [number, number, number] };
		const [few] = trace(ball(glowing), ON_BALL, 1024);
		const [many] = trace(ball(glowing), ON_BALL, 65_536);
		expect(many!.error).toBeLessThan(few!.error / 4);
		for (const light of [few!, many!])
			expect(Math.abs(light.total[0] - 1)).toBeLessThan(4 * light.error);
	});

	it('keeps the points of one call apart', () => {
		const [up, down] = trace(
			{ ...OPEN, sky: (_, y, __, out) => void out.fill(y > 0 ? 1 : 0) },
			[0, 0, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0],
			512,
		);
		expect(up!.total[0]).toBeCloseTo(1, 6);
		expect(down!.total[0]).toBe(0);
	});

	it('names its parts in the order that it writes them', () => {
		expect(partAt(SOURCES.length - 1, BOUNCES.length - 1) + 3).toBe(48);
	});
});
