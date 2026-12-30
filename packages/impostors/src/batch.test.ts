import { describe, expect, test } from 'bun:test';
import type { InstanceBatch, MeshArrays, Texture } from '@null3d/engine';
import type { ImpostorLeafLight } from './bake';
import { createImpostors, ImpostorBatch, type ImpostorContext } from './batch';
import cardsShader from './cards.wgsl';
import cardsFlatShader from './cards-flat.wgsl';
import type { OctahedralAtlas } from './octahedral';
import { encodeImpostorSurface } from './surface';

/** A stand-in for the engine's instance batch: its row arrays, and the ranges marked dirty. */
function fakeBatch(count: number) {
	const marks: [number, number][] = [];
	const radii: number[] = [];
	const destroyed: string[] = [];
	return {
		destroyed,
		count,
		positions: new Float32Array(count * 3),
		scales: new Float32Array(count * 3),
		values: new Float32Array(count * 4),
		marks,
		radii,
		markDirty(start = 0, rows = count - start) {
			marks.push([start, rows]);
		},
		setBoundingRadius(radius: number) {
			radii.push(radius);
		},
		destroy() {
			destroyed.push('cards');
		},
	};
}

/** A context whose factories record what they were given, over a stand-in batch. */
function fakeContext(
	count: number,
	engine: ImpostorContext['engine'] = { capabilities: { vertexTextures: true } },
) {
	const batch = fakeBatch(count);
	const seen: {
		sheets: MeshArrays[];
		drawn?: unknown;
		wgsl?: unknown;
		levels?: { mesh: unknown; error: number; flatToSun?: boolean }[];
		uniformCells?: readonly number[];
		uniformOffset?: readonly number[];
		leafMask?: readonly number[];
		through?: readonly [unknown, unknown] | undefined;
		alphaMode?: string;
		alphaToCoverage?: boolean | string;
		castsStill?: boolean;
		doubleSided?: boolean;
		instances?: Record<string, unknown>;
		setCells?: readonly number[];
	} = { sheets: [] };
	const ctx: ImpostorContext = {
		scene: {
			createInstances: (mesh: unknown, _count: number, options: Record<string, unknown>) => {
				seen.drawn = mesh;
				seen.instances = options;
				return batch as unknown as InstanceBatch;
			},
		} as unknown as ImpostorContext['scene'],
		materials: {
			shader: (options: {
				wgsl?: unknown;
				uniforms?: {
					cells?: readonly number[];
					offset?: readonly number[];
					leafMask?: readonly number[];
				};
				diffuseTransmission?: number;
				diffuseTransmissionColor?: unknown;
				alphaMode?: string;
				alphaToCoverage?: boolean | string;
				castsStill?: boolean;
				doubleSided?: boolean;
			}) => {
				seen.wgsl = options.wgsl;
				seen.uniformCells = options.uniforms?.cells;
				seen.uniformOffset = options.uniforms?.offset;
				seen.leafMask = options.uniforms?.leafMask;
				seen.through =
					'diffuseTransmission' in options
						? [options.diffuseTransmission, options.diffuseTransmissionColor]
						: undefined;
				seen.alphaMode = options.alphaMode;
				seen.alphaToCoverage = options.alphaToCoverage;
				seen.castsStill = options.castsStill;
				seen.doubleSided = options.doubleSided;
				return {
					setUniform: (_name: string, value: readonly number[]) => {
						seen.setCells = value;
					},
					destroy: () => batch.destroyed.push('material'),
				} as never;
			},
		} as unknown as ImpostorContext['materials'],
		geometry: {
			fromArrays: (arrays: MeshArrays) => {
				seen.sheets.push(arrays);
				return {
					corners: (arrays.positions as Float32Array).length / 3,
					setLevels: (levels: NonNullable<typeof seen.levels>) => {
						seen.levels = levels;
					},
					destroy: () => batch.destroyed.push('sheet'),
				} as never;
			},
		},
		engine,
	};
	return { ctx, batch, seen };
}

const ATLAS: OctahedralAtlas = { columns: 3, rows: 3 };

/** An impostor batch over a stand-in context, with the cards at `positions`. */
function cardsOf(
	positions: readonly number[],
	atlas: OctahedralAtlas = ATLAS,
	turn?: readonly number[],
	castsStill?: boolean,
	more: {
		depth?: number;
		room?: number;
		offset?: readonly [number, number, number];
		alphaMode?: 'mask' | 'blend';
		leafLight?: ImpostorLeafLight;
	} = {},
) {
	const { ctx, batch, seen } = fakeContext(positions.length / 3);
	const cards = createImpostors(ctx, {
		color: {} as Texture,
		surface: {} as Texture,
		atlas,
		positions,
		size: [2, 3],
		...(turn !== undefined && { turn }),
		...(castsStill !== undefined && { castsStill }),
		...more,
	});
	return { cards, batch, seen };
}

/** The WGSL of each function in a source, without comments. */
function functionsOf(source: string): Map<string, string> {
	const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
	const fn = /\bfn\s+([A-Za-z_]\w*)\s*\([^)]*\)(?:\s*->\s*[^{]+)?\{/g;
	const found = new Map<string, string>();
	for (let match = fn.exec(text); match; match = fn.exec(text)) {
		let i = fn.lastIndex;
		let depth = 1;
		while (i < text.length && depth > 0) {
			if (text[i] === '{') depth++;
			else if (text[i] === '}') depth--;
			i++;
		}
		found.set(match[1] as string, text.slice(fn.lastIndex, i - 1));
	}
	return found;
}

/** The texture built-in calls that `start` can reach through calls. */
function vertexTextureCalls(source: string, start = 'vertexOffset'): string[] {
	const fns = functionsOf(source);
	const bodies: string[] = [];
	const seen = new Set<string>();
	const queue = [start];
	while (queue.length > 0) {
		const name = queue.pop() as string;
		if (seen.has(name)) continue;
		seen.add(name);
		const body = fns.get(name);
		if (body === undefined) continue;
		bodies.push(body);
		for (const call of body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g))
			if (fns.has(call[1] as string)) queue.push(call[1] as string);
	}
	const calls = new Set<string>();
	for (const body of bodies)
		for (const call of body.matchAll(/\b(texture[A-Z]\w*)\s*\(/g)) calls.add(call[1] as string);
	return [...calls].sort();
}

describe('createImpostors', () => {
	test('stands one card on each position, at the size it is given', () => {
		const { cards, batch } = cardsOf([1, 2, 3, -4, 5, -6]);
		expect(cards.count).toBe(2);
		expect(Array.from(batch.positions)).toEqual([1, 2, 3, -4, 5, -6]);
		expect(Array.from(batch.scales)).toEqual([2, 3, 1, 2, 3, 1]);
		// Every card uploads once, after the setup writes.
		expect(batch.marks).toEqual([[0, 2]]);
	});

	test("gives the material the atlas's cells and the mask that a bake needs", () => {
		const { seen } = cardsOf([0, 0, 0]);
		// The card's width spans the stored depth, as a share of its height, so it places the
		// card's shadow lookup, and the three nearest views blend until a sketch asks for one.
		expect(seen.uniformCells).toEqual([3, 3, 0, 2 / 3]);
		expect(seen.alphaMode).toBe('mask');
		// A far card's alpha changes within each pixel, so its fade centers on the cutoff and keeps
		// the card's cover as it shrinks.
		expect(seen.alphaToCoverage).toBe('centered');
		expect(seen.castsStill).toBe(true);
		// A card is one flat quad: a single-sided one would be culled whole by the shadow pass,
		// whose casters draw with front faces culled.
		expect(seen.doubleSided).toBe(true);
	});

	test('lets light through the leaves only where the bake found some', () => {
		// A material without the option draws with the builds that do not light its back.
		const solid = cardsOf([0, 0, 0]);
		expect(solid.seen.through).toBeUndefined();
		expect(solid.seen.leafMask).toEqual([0, 0, 0, 0]);
		const leafLight = { share: 0.1, color: [0.7, 1, 0.3], mask: [-3, 4, 0.2] } as const;
		const leafy = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { leafLight });
		expect(leafy.seen.through).toEqual([0.1, [0.7, 1, 0.3]]);
		expect(leafy.seen.leafMask).toEqual([-3, 4, 0.2, 0]);
	});

	test('scales the stored depth with each card, as a share of the height of `size`', () => {
		// A card that `batch.scales` makes ten times taller than `size` reads its shadows ten
		// times as deep: the shader multiplies the share by the card's own height.
		const { seen } = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { depth: 6 });
		expect(seen.uniformCells?.[3]).toBe(2);
	});

	test('places the picture where the bake centred it, as a share of the card', () => {
		// The default centres the picture halfway up the card, as a painted picture stands.
		const flat = cardsOf([0, 0, 0]);
		expect(flat.seen.uniformOffset).toEqual([0, 0.5, 0, 0]);
		// A bake's offset is in its own world units, which the shader scales with each card.
		const moved = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { offset: [1, 2, 3] });
		expect(moved.seen.uniformOffset).toEqual([1 / 2, 2 / 3, 3 / 2, 0]);
	});

	test("grows each card's culling sphere to its picture's reach from the origin", () => {
		// A picture as tall as the card reaches its corners from the quad's middle, half its height
		// up: the sphere about the origin holds that.
		const flat = cardsOf([0, 0, 0]);
		const reach = (room: number) => 0.5 * 3 + 0.5 * Math.hypot(2, 3 * room);
		expect((flat.batch.radii[0] as number) * 3).toBeCloseTo(reach(1), 6);
		// A bake's picture leaves room for the object from every view, so it reaches below the
		// origin and, seen from above, out along the ground: the sphere grows with it.
		const tall = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { room: 1.8 });
		expect((tall.batch.radii[0] as number) * 3).toBeCloseTo(reach(1.8), 6);
		expect(tall.batch.radii).toHaveLength(1);
		// A picture centred off the origin reaches farther still, by the offset's own length.
		const offset = [1, 2, 3] as const;
		const moved = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { room: 1.8, offset });
		expect((moved.batch.radii[0] as number) * 3).toBeCloseTo(
			Math.hypot(...offset) + 0.5 * Math.hypot(2, 3 * 1.8),
			6,
		);
		// The corners that move to a bake's stored depth stay inside the picture's sphere. A larger one
		// brings a card nearer to the camera by its bounds, and so starts its draw range later.
		const deep = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { room: 1.8, depth: 4 });
		expect((deep.batch.radii[0] as number) * 3).toBeCloseTo(
			0.5 * 3 + 0.5 * Math.hypot(2, 3 * 1.8),
			6,
		);
	});

	test('gives a card with stored depth more corners near the camera, and four far away', () => {
		const { seen } = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { depth: 4 });
		expect(seen.drawn).toMatchObject({ corners: 81 });
		expect(seen.levels).toHaveLength(1);
		expect(seen.levels?.[0]?.mesh).toMatchObject({ corners: 4 });
		// The error covers one pixel where the card is that many pixels tall.
		expect(1 / (seen.levels?.[0]?.error as number)).toBeCloseTo(40, 6);
		// The sun's views draw the quad at every distance, since each sheet lies square to it.
		expect(seen.levels?.[0]?.flatToSun).toBe(true);
		// The engine plans no levels for the sheets, since the shader shapes them.
		expect(seen.sheets.map((sheet) => sheet.levels)).toEqual([false, false]);
	});

	test('draws flat cards where a vertex shader cannot read a texture, as on Adreno WebGPU', () => {
		const engine = { capabilities: { vertexTextures: false } };
		const { ctx, seen } = fakeContext(1, engine);
		createImpostors(ctx, {
			color: {} as Texture,
			surface: {} as Texture,
			atlas: ATLAS,
			positions: [0, 0, 0],
			size: [2, 3],
			depth: 4,
		});
		expect(seen.wgsl).toBe(cardsFlatShader);
		expect(seen.wgsl).not.toBe(cardsShader);
		expect(seen.drawn).toMatchObject({ corners: 4 });
		expect(seen.sheets).toHaveLength(1);
		expect(seen.levels).toBeUndefined();
	});

	test('keeps relief-shaped cards where the GPU reads textures in its vertex stage', () => {
		{
			const { ctx, seen } = fakeContext(1, { capabilities: { vertexTextures: true } });
			createImpostors(ctx, {
				color: {} as Texture,
				surface: {} as Texture,
				atlas: ATLAS,
				positions: [0, 0, 0],
				size: [2, 3],
				depth: 4,
			});
			expect(seen.wgsl).toBe(cardsShader);
			expect(seen.drawn).toMatchObject({ corners: 81 });
			expect(seen.levels).toHaveLength(1);
		}
	});

	test('keeps cards-flat.wgsl equal to cards.wgsl without its relief blocks', async () => {
		const dir = import.meta.dir;
		const full = await Bun.file(`${dir}/cards.wgsl`).text();
		const flat = await Bun.file(`${dir}/cards-flat.wgsl`).text();
		const stripped = full
			.replace(/[ \t]*\/\/ <relief>\n[\s\S]*?[ \t]*\/\/ <\/relief>\n/g, '')
			.replace(/\n{3,}/g, '\n\n');
		expect(flat).toBe(stripped);
		// No texture function is reachable from the vertex stage, as Adreno WebGPU cannot compile one.
		expect(vertexTextureCalls(flat)).toEqual([]);
		// A shared module could hide a vertex texture read from this scan.
		expect(flat).not.toMatch(/^\s*#import\b/m);
	});

	test('finds texture reads reachable from the vertex stage, through calls too', async () => {
		const full = await Bun.file(`${import.meta.dir}/cards.wgsl`).text();
		expect(vertexTextureCalls(full)).toContain('textureSampleLevel');
		const nested = `fn helper(d: vec2f) -> vec4f { return textureSampleGrad(tex, s, d, d, d); }
fn onlyFragment(d: vec2f) -> vec4f { return textureSample(tex, s, d); }
fn vertexOffset(i: VertexInput) -> vec3f { let _ = helper(i.uv); return vec3f(0.0); }`;
		expect(vertexTextureCalls(nested)).toEqual(['textureSampleGrad']);
	});

	test('keeps one flat quad for a painted picture and for a card that blends', () => {
		for (const more of [{}, { depth: 4, alphaMode: 'blend' }] as const) {
			const { seen } = cardsOf([0, 0, 0], ATLAS, undefined, undefined, more);
			expect(seen.drawn).toMatchObject({ corners: 4 });
			expect(seen.sheets).toHaveLength(1);
			expect(seen.levels).toBeUndefined();
		}
	});

	test('covers the unit square once with the triangles of every sheet, all facing +z', () => {
		const { seen } = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { depth: 4 });
		for (const sheet of seen.sheets) {
			const at = sheet.positions as Float32Array;
			const list = sheet.indices as Uint16Array;
			let sum = 0;
			for (let i = 0; i < list.length; i += 3) {
				const [a, b, c] = [0, 1, 2].map((k) => 3 * (list[i + k] as number)) as [
					number,
					number,
					number,
				];
				const x = (v: number) => (at[v] as number) - (at[a] as number);
				const y = (v: number) => (at[v + 1] as number) - (at[a + 1] as number);
				const twice = x(b) * y(c) - x(c) * y(b);
				expect(twice).toBeGreaterThan(0);
				sum += twice / 2;
			}
			expect(sum).toBeCloseTo(1, 6);
		}
	});

	test('lets a scene withdraw the still-caster claim for cards it turns itself', () => {
		const { seen } = cardsOf([0, 0, 0], ATLAS, undefined, false);
		expect(seen.castsStill).toBe(false);
	});

	test('draws the nearest view alone when a sketch asks for one', () => {
		const { cards, seen } = cardsOf([0, 0, 0]);
		cards.setViews(1);
		expect(seen.setCells).toEqual([3, 3, 1, 2 / 3]);
		cards.setViews(3);
		expect(seen.setCells).toEqual([3, 3, 0, 2 / 3]);
		expect(() => cards.setViews(2 as 1)).toThrow(RangeError);
	});

	test('makes a batch cast and receive the shadows that a sketch asks for', () => {
		const { ctx, seen } = fakeContext(1);
		createImpostors(ctx, {
			color: {} as Texture,
			surface: {} as Texture,
			atlas: ATLAS,
			positions: [0, 0, 0],
			layers: 2,
			castShadows: true,
			receiveShadows: true,
		});
		expect(seen.instances).toMatchObject({ layers: 2, castShadows: true, receiveShadows: true });
	});

	test('draws one quad that stands on its bottom edge, with its texture coordinates', () => {
		const { seen } = cardsOf([0, 0, 0]);
		const quad = seen.sheets[0] as MeshArrays;
		expect(Array.from(quad.positions as Float32Array)).toEqual([
			-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0,
		]);
		expect(Array.from(quad.uvs as Float32Array)).toEqual([0, 0, 1, 0, 0, 1, 1, 1]);
		expect(Array.from(quad.indices as Uint16Array)).toEqual([0, 1, 3, 0, 3, 2]);
	});

	test('refuses an atlas that is not a whole number of cells', () => {
		const { ctx } = fakeContext(1);
		expect(() =>
			createImpostors(ctx, {
				color: {} as Texture,
				surface: {} as Texture,
				atlas: { columns: 2.5, rows: 3 },
				positions: [0, 0, 0],
			}),
		).toThrow(RangeError);
	});

	test('refuses positions that are not three numbers per card, or none at all', () => {
		const { ctx } = fakeContext(1);
		const options = { color: {} as Texture, surface: {} as Texture, atlas: ATLAS };
		expect(() => createImpostors(ctx, { ...options, positions: [0, 0] })).toThrow(RangeError);
		expect(() => createImpostors(ctx, { ...options, positions: [] })).toThrow(RangeError);
	});

	test('writes each card its turn to the row values, and 0 where none is given', () => {
		const { batch } = cardsOf([0, 0, 0, 1, 0, 0, 2, 0, 0], ATLAS, [0.5, 0, 0]);
		// The shader reads each row's first value as the card's turn.
		expect(Array.from(batch.values)).toEqual([0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	});

	test('refuses a turn count that does not match the cards', () => {
		const { ctx } = fakeContext(1);
		expect(() =>
			createImpostors(ctx, {
				color: {} as Texture,
				surface: {} as Texture,
				atlas: ATLAS,
				positions: [0, 0, 0],
				turn: [1, 2],
			}),
		).toThrow(RangeError);
	});

	test('marks the cards that a change names dirty', () => {
		const { cards, batch } = cardsOf([0, 0, 0, 1, 0, 0, 2, 0, 0]);
		batch.marks.length = 0;
		cards.markDirty(1, 2);
		expect(batch.marks).toEqual([[1, 2]]);
	});

	test('wraps the engine batch it draws with', () => {
		const { cards, batch } = cardsOf([0, 0, 0]);
		expect(cards).toBeInstanceOf(ImpostorBatch);
		expect(cards.batch).toBe(batch as unknown as InstanceBatch);
	});

	test('frees its cards before the sheets and the material that they draw with', () => {
		const { cards, batch } = cardsOf([0, 0, 0]);
		cards.destroy();
		expect(batch.destroyed).toEqual(['cards', 'sheet', 'material']);
		const deep = cardsOf([0, 0, 0], ATLAS, undefined, undefined, { depth: 4 });
		deep.cards.destroy();
		expect(deep.batch.destroyed).toEqual(['cards', 'sheet', 'sheet', 'material']);
	});
});

describe('encodeImpostorSurface', () => {
	test('writes the parts of a normal across and up the picture, its depth and its coverage', () => {
		const out = encodeImpostorSurface([0, 0, 1], 0.5, 1);
		// A normal toward the viewer has no part across or up the picture, which is the byte 128.
		expect(Array.from(out)).toEqual([128, 128, 128, 255]);
	});

	test('keeps the length of a mean normal', () => {
		const out = encodeImpostorSurface([0.5, -0.25, 0], 0, 0.5);
		expect(Array.from(out)).toEqual([191, 96, 0, 128]);
	});

	test('clamps a depth or coverage outside 0 and 1', () => {
		const out = encodeImpostorSurface([0, 1, 0], 2, -1);
		expect(out[2]).toBe(255);
		expect(out[3]).toBe(0);
	});
});
