// A waterfall's spray and mist, as `createWaterfall` makes them: three particle systems placed and
// turned as the fall's emitters say, whose births `setSpray` scales and whose light `setLight`
// sets, and none at all for a fall with no spray. The context is a stand-in that records what the
// add-on asked the engine for, so the test needs no GPU.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SketchContext } from '@null3d/engine';
import { type FallSheet, fallEmitters } from './fall';
import { CLEAR, createWaterfall, SINK_DEPTH, type WaterfallOptions } from './waterfall';

/** What one stand-in particle buffer was told. */
interface BufferRecord {
	/** The births a second that the last frame asked for. */
	rate?: number;
	position?: number[];
	rotation?: number[];
	/** The draw order among blended objects that the add-on set, if any. */
	order?: number;
	values: Record<string, unknown>[];
	destroyed: boolean;
}

/** A sketch context that records the meshes, materials and particle buffers that the add-on makes. */
function fakeContext() {
	const buffers: BufferRecord[] = [];
	const destroyed: string[] = [];
	const shaders: { uniforms: Record<string, unknown> }[] = [];
	const meshes: { mesh: { uvs: Float32Array } }[] = [];
	/** The textures that the add-on made and has not destroyed. */
	const textures = new Set<object>();
	const ctx = {
		time: { now: 0, dt: 1 / 60 },
		scene: {
			createMesh: (options: { mesh: { uvs: Float32Array } }) => {
				meshes.push(options);
				return { destroy: () => destroyed.push('object') };
			},
			createParticleBuffer: async () => {
				const record: BufferRecord = { values: [], destroyed: false };
				buffers.push(record);
				return {
					emitted: 0,
					object: {
						setPosition: (...xyz: number[]) => {
							record.position = xyz;
						},
						setRotation: (...xyzw: number[]) => {
							record.rotation = xyzw;
						},
						setRenderOrder: (order: number) => {
							record.order = order;
						},
						setParent() {},
					},
					configureEmitter() {},
					set: (values: Record<string, unknown>) => record.values.push(values),
					emitFrame: (frame: Float64Array) => {
						record.rate = frame[2];
					},
					destroy: () => {
						record.destroyed = true;
					},
				};
			},
		},
		geometry: {
			fromArrays: (arrays: object) => ({ ...arrays, destroy: () => destroyed.push('mesh') }),
		},
		materials: {
			shader: (options: { uniforms: Record<string, unknown> }) => {
				shaders.push(options);
				return {
					set: (values: Record<string, unknown>) => {
						for (const [name, value] of Object.entries(values))
							options.uniforms[name] = Array.isArray(value) ? [...value] : value;
					},
					destroy: () => destroyed.push('material'),
				};
			},
		},
		textures: {
			fromData: () => {
				const texture = { destroy: () => textures.delete(texture) };
				textures.add(texture);
				return texture;
			},
		},
	};
	return { ctx: ctx as unknown as SketchContext, buffers, destroyed, shaders, meshes, textures };
}

/** A creek 5 m wide that falls 16 m off a lip at (2, 3), running along +x. */
const FALL: WaterfallOptions = {
	lip: [2, 3],
	direction: [1, 0],
	halfWidth: 2.5,
	level: 1,
	speed: 2,
	drop: 16,
	spread: 0.3,
};
const SHEET: FallSheet = { ...FALL, level: 1, speed: 2, spread: 0.3 } as FallSheet;

/** A fall made in a stand-in context, with the context's records. */
async function fallWith(options: Partial<WaterfallOptions> = {}) {
	const context = fakeContext();
	const fall = await createWaterfall(context.ctx, { ...FALL, ...options });
	return { ...context, fall };
}

describe('a waterfall’s apron', () => {
	it('starts as far up the river as it is told, and fades in over that reach', async () => {
		const { shaders, meshes } = await fallWith({ apron: 3, spray: 0 });
		// The material fades the apron in over the seconds that the water takes to cross it.
		expect(shaders[0]?.uniforms.apron).toBeCloseTo(3 / (FALL.speed as number), 6);
		// The mesh's earliest water left the apron's upstream end that many seconds before the lip.
		const uvs = meshes[0]?.mesh.uvs as Float32Array;
		let earliest = 0;
		for (let k = 1; k < uvs.length; k += 2) earliest = Math.min(earliest, uvs[k] as number);
		expect(earliest).toBeCloseTo(-3 / (FALL.speed as number), 5);
	});
});

describe('a waterfall’s fade into a cloud', () => {
	it('vanishes below the height it is given, and never without one', async () => {
		const into = await fallWith({ fadeBelow: -9.5, spray: 0 });
		expect(into.shaders[0]?.uniforms.fadeBelow).toBe(-9.5);
		const slow = await fallWith({ fadeBelow: -9.5, fadeDepth: 6, spray: 0 });
		expect(slow.shaders[0]?.uniforms.sinkDepth).toBe(6);
		// The shader takes the depth it fades over from the add-on's one constant, which is the
		// 2.5 m that the docs give.
		expect(into.shaders[0]?.uniforms.sinkDepth).toBe(SINK_DEPTH);
		expect(SINK_DEPTH).toBe(2.5);
		const docs = readFileSync(join(import.meta.dirname, '../../../docs/api/water.md'), 'utf8');
		expect(docs).toContain(`| \`fadeDepth\` | A number above 0, in meters | ${SINK_DEPTH} |`);
		const open = await fallWith({ spray: 0 });
		expect(open.shaders[0]?.uniforms.fadeBelow as number).toBeLessThan(-1e6);
	});

	it('tells its material the lip’s direction across the water, to its right', async () => {
		const { shaders } = await fallWith({ direction: [0, -2], spray: 0 });
		const across = shaders[0]?.uniforms.across as number[];
		// Water running along -z has its right toward +x, as the column's mesh lays it out.
		expect(across[0]).toBeCloseTo(1, 9);
		expect(across[1]).toBe(0);
		expect(across[2]).toBeCloseTo(0, 9);
	});

	it('bursts into mist above the cloud, over the part of the drop that shows', async () => {
		// The lip stands at 1 m and the fall drops 16 m; the cloud's top is at -5 m.
		const cloud = -5;
		const into = await fallWith({ fadeBelow: cloud });
		const open = await fallWith({});
		const mistOf = (buffers: BufferRecord[]) =>
			((buffers[2] as BufferRecord).position as number[])[1] as number;
		expect(mistOf(into.buffers)).toBeGreaterThan(cloud);
		expect(mistOf(open.buffers)).toBeLessThan(cloud);
		// The plume gathers above the cloud too: the cloud draws first, so a puff inside it would
		// show over its tops as a pale disc.
		const plumeOf = (buffers: BufferRecord[]) =>
			((buffers[3] as BufferRecord).position as number[])[1] as number;
		expect(plumeOf(into.buffers)).toBeGreaterThan(cloud);
		expect(plumeOf(open.buffers)).toBeLessThan(cloud);
		// The material breaks the water up over the same shown part, down to a little below the
		// cloud's top, within the depth it fades over.
		const shownBelow = (into.shaders[0]?.uniforms.drop as number) - (1 - cloud);
		expect(shownBelow).toBeGreaterThan(0);
		expect(shownBelow).toBeLessThan(SINK_DEPTH);
		expect(open.shaders[0]?.uniforms.drop).toBe(16);
	});

	it('takes the clear water’s color and depth from its options', async () => {
		const plain = await fallWith({ spray: 0 });
		expect(plain.shaders[0]?.uniforms.clear).toBe(CLEAR);
		const river = await fallWith({ clearColor: [0.1, 0.2, 0.3], clearDepth: 1.5, spray: 0 });
		expect(river.shaders[0]?.uniforms.glass).toEqual([0.1, 0.2, 0.3]);
		expect(river.shaders[0]?.uniforms.clear).toBe(1.5);
		const docs = readFileSync(join(import.meta.dirname, '../../../docs/api/water.md'), 'utf8');
		expect(docs).toContain(`| \`clearDepth\` | A number above 0, in meters | ${CLEAR} |`);
	});

	it('hands its shader the stones that part the water, and none by default', async () => {
		const plain = await fallWith({ spray: 0 });
		expect(plain.shaders[0]?.uniforms.stonesA).toEqual([0, 0, 0, 0]);
		expect(plain.shaders[0]?.uniforms.stonesB).toEqual([0, 0, 0, 0]);
		const three = await fallWith({
			stones: [
				[-1, 0.4],
				[0.2, 0.5],
				[1.5, 0.3],
			],
			spray: 0,
		});
		expect(three.shaders[0]?.uniforms.stonesA).toEqual([-1, 0.4, 0.2, 0.5]);
		expect(three.shaders[0]?.uniforms.stonesB).toEqual([1.5, 0.3, 0, 0]);
		await expect(fallWith({ stones: [[0, 0]], spray: 0 })).rejects.toThrow(/stones/);
		await expect(fallWith({ stones: Array(5).fill([0, 1]), spray: 0 })).rejects.toThrow(/stones/);
	});

	it('refuses a height that is not a number', async () => {
		await expect(fallWith({ fadeBelow: Number.NaN, spray: 0 })).rejects.toThrow(/fadeBelow/);
		await expect(fallWith({ fadeDepth: 0, spray: 0 })).rejects.toThrow(/fadeDepth/);
		await expect(fallWith({ clearDepth: -1, spray: 0 })).rejects.toThrow(/clearDepth/);
		for (const color of [
			[0.1, 0.2],
			[0.1, 0.2, Number.NaN],
			[0.1, -0.2, 0.3],
		])
			await expect(fallWith({ clearColor: color as never, spray: 0 })).rejects.toThrow(
				/clearColor/,
			);
	});
});

describe('a waterfall’s particle systems', () => {
	it('makes the froth, the mist and the plume where the fall’s emitters stand, turned with the lip', async () => {
		const { buffers, fall } = await fallWith();
		const places = fallEmitters(SHEET);
		expect(buffers).toHaveLength(places.length);
		for (let k = 0; k < places.length; k++) {
			const place = places[k] as (typeof places)[number];
			const record = buffers[k] as BufferRecord;
			expect(record.position).toEqual([...place.position]);
			// Water that runs along +x: a quarter turn about the vertical axis, which takes the
			// emitter's +z, out from the cliff, to +x. The opposite turn would throw the froth back
			// over the river.
			const rotation = record.rotation as number[];
			expect(rotation[0]).toBe(0);
			expect(rotation[1] as number).toBeCloseTo(Math.SQRT1_2, 6);
			expect(rotation[2]).toBe(0);
			expect(rotation[3] as number).toBeCloseTo(Math.SQRT1_2, 6);
			// The mist and the plume draw after the column, over its lower part, so the water
			// dissolves into them. The froth and the drops sort with it by distance.
			const wraps = place.kind === 'mist' || place.kind === 'plume';
			expect(record.order).toBe(wraps ? 1 : undefined);
		}
		fall.destroy();
	});

	it('scales every system’s births with setSpray, and refuses an amount out of range', async () => {
		const { buffers, fall } = await fallWith({ spray: 0.5 });
		const places = fallEmitters(SHEET);
		// Each frame tells a system's buffer the births it asks for, which the stand-in keeps.
		const rates = () => {
			fall.update();
			return buffers.map((record) => record.rate as number);
		};
		const own = places.map((place) => place.rate);
		const expectRates = (amount: number) => {
			const now = rates();
			for (let k = 0; k < own.length; k++)
				expect(now[k] as number).toBeCloseTo((own[k] as number) * amount, 9);
		};
		expectRates(0.5);
		fall.setSpray(2);
		expectRates(2);
		fall.setSpray(0);
		expectRates(0);
		expect(() => fall.setSpray(3.5)).toThrow(/spray must be from 0 to 3, and it is 3.5/);
		expect(() => fall.setSpray(-1)).toThrow(/spray must be from 0 to 3/);
		expectRates(0);
		fall.destroy();
	});

	it('gives every system the light that setLight names, and the white water its glow', async () => {
		const { buffers, fall, shaders } = await fallWith();
		fall.setLight([0.2, 0.3, 0.4]);
		expect(shaders[0]?.uniforms.glow).toEqual([0.2, 0.3, 0.4]);
		for (const record of buffers) {
			const last = record.values.at(-1) as { colorOverLife: number[][] };
			expect(last.colorOverLife).toEqual([
				[0.2, 0.3, 0.4],
				[0.2, 0.3, 0.4],
			]);
		}
		fall.destroy();
	});

	it('scales the mist and the plume with the mist option, and leaves them out at 0', async () => {
		const places = fallEmitters(SHEET);
		const atFoot = (kind: string) => kind === 'mist' || kind === 'plume';
		// At 2 the foot's systems are born twice as fast, and the froth and the drops as before.
		const doubled = await fallWith({ mist: 2 });
		doubled.fall.update();
		for (let k = 0; k < places.length; k++) {
			const place = places[k] as (typeof places)[number];
			const share = atFoot(place.kind) ? 2 : 1;
			expect((doubled.buffers[k] as BufferRecord).rate as number).toBeCloseTo(
				place.rate * share,
				9,
			);
		}
		doubled.fall.destroy();
		// At 0 a scene's own cloud draws the foot's mist, so the fall makes only its froth and drops,
		// each from its own place, and setSpray still scales them.
		const none = await fallWith({ mist: 0 });
		const kept = places.filter((place) => !atFoot(place.kind));
		expect(none.buffers).toHaveLength(kept.length);
		none.fall.setSpray(2);
		none.fall.update();
		for (let k = 0; k < kept.length; k++) {
			const record = none.buffers[k] as BufferRecord;
			expect(record.position).toEqual([...(kept[k] as (typeof kept)[number]).position]);
			expect(record.rate as number).toBeCloseTo((kept[k] as (typeof kept)[number]).rate * 2, 9);
		}
		none.fall.destroy();
		await expect(fallWith({ mist: 4 })).rejects.toThrow(/mist must be from 0 to 3, and it is 4/);
	});

	it('makes no particle system for a fall with no spray', async () => {
		const { buffers, fall } = await fallWith({ spray: 0 });
		expect(buffers).toHaveLength(0);
		// Nothing to raise, and nothing fails.
		fall.setSpray(1);
		fall.setLight([1, 1, 1]);
		fall.destroy();
	});

	it('removes its systems, and its sheet before the mesh and the material that it draws', async () => {
		const { buffers, destroyed, textures, fall } = await fallWith();
		// One picture for the puffs, and one for the drops of every emitter.
		expect(textures.size).toBe(2);
		fall.destroy();
		expect(textures.size).toBe(0);
		expect(buffers.every((record) => record.destroyed)).toBe(true);
		expect(destroyed).toEqual(['object', 'mesh', 'material']);
	});
});
