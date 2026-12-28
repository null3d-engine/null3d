import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { directionLevelSize, lightMapMemory, NEAR_BLACK_RADIANCE } from '@null3d/baked-light/stats';
import { floatExr } from '../../../../tests/pages/lib/float-exr';
import { jpegHeader, pngHeader } from '../../../../tests/pages/lib/image-headers';
import { textureBytes } from '../../textures/memory.js';
import { EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES, type ErrorCode } from '../errors/fixes';
import {
	BACKGROUND_VALUE_COUNT,
	BACKGROUND_VALUE_SUN_POSITION,
	TEXTURE_FORMAT_HALF_FLOAT,
	TEXTURE_STAT_MAX_SIZE,
	TEXTURE_STAT_MEMORY_BUDGET,
	TEXTURE_STAT_MEMORY_FLOOR,
	TEXTURE_STAT_TEXTURE_BYTES,
} from '../generated/core';
import type { CoreGlue } from '../shared/core';
import {
	hostHelperWorkers,
	startHelperWorkers,
	stopHelperWorkers,
	unhostHelperWorkers,
} from '../shared/helper-workers';
import { GENERATORS_PRELOAD } from '../shared/images';
import type { PanoramaAnswer, PanoramaRequest } from '../workers/panorama-worker';
import { Assets, type ModelMakers } from './assets';
import { SKY_MAP } from './builtin-environments';
import { Environment, type EnvironmentData } from './environment';
import { toHalfFloat } from './half-float';
import { LightProbeGridData } from './light-probes';
import { CoreMemory } from './memory';
import { type PanoramaWorkerHost, readPanoramaPixels } from './panorama';
import { panoramaFromPixels } from './panorama-files';
import { ResidencyGroups } from './residency';
import { ShaderPreloads } from './shader-preloads';
import {
	type DataTexels,
	type Texture,
	type TextureData,
	type TextureDataArray,
	type TextureOptions,
	type TextureReloader,
	Textures,
} from './textures';

const PAGE = 'https://game.example/levels/one.html';

/** What the fake server answers for each address: a body, an HTTP status, or a network failure. */
type Answer = string | Uint8Array | number | 'network';

/** Answers by address: one answer, or one per fetch, whose last answer then repeats. */
type Answers = Record<string, Answer | readonly Answer[]>;

const realFetch = globalThis.fetch;
const realDecode = globalThis.createImageBitmap;

/** The addresses fetched, in order, and the options of each decode. */
let fetched: string[];
let decoded: ImageBitmapOptions[];

/** Answers fetches from `answers` in turn, and decodes any body but 'broken' into a 4 x 2 image. */
function serve(answers: Answers): void {
	// A list's answers are taken one per fetch; a single answer is read each time, so a test may
	// change it after the first download.
	const queues = new Map<string, Answer[]>();
	const queueOf = (url: string): Answer[] | undefined => {
		const given = answers[url];
		if (!Array.isArray(given)) return undefined;
		let queue = queues.get(url);
		if (!queue) {
			queue = [...given];
			queues.set(url, queue);
		}
		return queue;
	};
	globalThis.fetch = (async (input: string | URL) => {
		const url = String(input);
		fetched.push(url);
		const queue = queueOf(url);
		const answer = queue
			? queue.length > 1
				? queue.shift()
				: queue[0]
			: (answers[url] as Answer | undefined);
		if (answer === undefined || answer === 'network') throw new TypeError('Failed to fetch');
		if (typeof answer === 'number') return new Response('', { status: answer });
		// A server gives a length for what it sends, so the progress handlers know the total.
		const length =
			typeof answer === 'string' ? new TextEncoder().encode(answer).length : answer.length;
		return new Response(answer as BodyInit, { headers: { 'content-length': String(length) } });
	}) as typeof fetch;
	globalThis.createImageBitmap = (async (blob: Blob, options: ImageBitmapOptions) => {
		decoded.push(options);
		if ((await blob.text()) === 'broken')
			throw new DOMException('The source image could not be decoded.');
		return { width: 4, height: 2, close() {} } as ImageBitmap;
	}) as typeof createImageBitmap;
}

/**
 * The part of a texture store that fills textures again: each load again of a file, each function
 * that makes texels again, and the texels that they gave.
 */
function refills() {
	const reloads: TextureReloader[] = [];
	const remakes: (() => void)[] = [];
	const remakeTargets: Texture[] = [];
	const filled: (TextureDataArray | readonly Uint8Array[])[] = [];
	const fillTargets: Texture[] = [];
	const fill = (texture: Texture, texels: TextureDataArray | readonly Uint8Array[]) => {
		fillTargets.push(texture);
		filled.push(texels);
	};
	const methods = {
		reloadsFrom(_: Texture, reload: TextureReloader) {
			reloads.push(reload);
		},
		remakesWith(texture: Texture, remake: () => void) {
			remakes.push(remake);
			remakeTargets.push(texture);
		},
		setTexels: fill,
		setData: fill,
	};
	return { reloads, remakes, remakeTargets, filled, fillTargets, methods };
}

/** Textures that record what `fromImage` and `setImage` got, and each texture's load again. */
function fakeTextures() {
	const made: [ImageBitmap, TextureOptions, number][] = [];
	const { reloads, remakes, remakeTargets, filled, fillTargets, methods } = refills();
	const set: [Texture, ImageBitmap, number][] = [];
	const datas: TextureData[] = [];
	const dataLevels: (DataTexels & { uvSet: 0 | 1 })[] = [];
	const volumes: [number, number, number, string, TextureDataArray, string][] = [];
	const volumeTargets: Texture[] = [];
	// The texture memory as a load sees it: no budget.
	const memory = { budgetBytes: 0 };
	const textures = {
		...methods,
		residency: new ResidencyGroups(),
		memory,
		maxSize: 4096,
		useDefaultCacheStore() {},
		cacheNamespace: async () => undefined,
		fromImage(image: ImageBitmap, options: TextureOptions, premultiplied: number) {
			made.push([image, options, premultiplied]);
			return { width: image.width } as Texture;
		},
		fromImageLoaded(image: ImageBitmap, options: TextureOptions, premultiplied: number) {
			made.push([image, options, premultiplied]);
			return Promise.resolve({ width: image.width } as Texture);
		},
		fromData(texture: TextureData) {
			datas.push(texture);
			return {
				width: texture.width,
				height: texture.height,
				uvSet: texture.uvSet ?? 0,
			} as Texture;
		},
		fromDataLevels(texture: DataTexels, options: TextureOptions) {
			dataLevels.push({ ...texture, uvSet: options.uvSet ?? 0 });
			return {
				width: texture.width,
				height: texture.height,
				uvSet: options.uvSet ?? 0,
			} as Texture;
		},
		fromVolumeData(
			width: number,
			height: number,
			depth: number,
			format: string,
			texels: TextureDataArray,
			call: string,
		) {
			const made = { width, height, depth, format } as Texture;
			volumes.push([width, height, depth, format, texels, call]);
			volumeTargets.push(made);
			return made;
		},
		fromCubeImages: (faces: readonly ImageBitmap[]) => ({ width: faces[0]?.width }) as Texture,
		setFaces(texture: Texture, faces: readonly ImageBitmap[]) {
			for (const face of faces) set.push([texture, face, 0]);
		},
		setImage(texture: Texture, image: ImageBitmap, premultiplied: number) {
			set.push([texture, image, premultiplied]);
		},
		memoryFloorBytes: () => 0,
	} as unknown as Textures;
	return {
		textures,
		made,
		reloads,
		remakes,
		remakeTargets,
		filled,
		fillTargets,
		set,
		datas,
		dataLevels,
		volumes,
		volumeTargets,
		memory,
	};
}

/**
 * The metadata of a light map whose payloads are `radiance.bin` and, with `direction`, a direction
 * file at the radiance's size, `direction.bin`.
 */
function lightMapJson(
	width: number,
	height: number,
	encoding: 'rgb8' | 'rgba16float',
	{ direction = false }: { direction?: boolean } = {},
): string {
	return JSON.stringify({
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width,
		height,
		encoding,
		radianceFile: 'radiance.bin',
		...(direction ? { directionFile: 'direction.bin' } : {}),
	});
}

/** A direction payload of `texels` texels that each point straight up. */
function unitDirections(texels: number): Uint8Array {
	const bytes = new Uint8Array(texels * 3);
	for (let at = 1; at < bytes.length; at += 3) bytes[at] = 127;
	return bytes;
}

/** The model makers of a loader whose engine memory has `room` bytes left under its maximum. */
function roomFor(room: number): ModelMakers {
	return { core: { glue: { heapRoom: () => room } } } as unknown as ModelMakers;
}

/** Fails a question about a texture that the stand-in core does not hold. */
function notLive(texture: number): never {
	throw new Error(`texture ${texture} is not live`);
}

/**
 * The engine's own textures over a core that stands in for the engine core, with room for one
 * texture of `side` texels a side and its levels, and a texture memory budget of `budget` bytes,
 * or none for 0. The core counts each texture's bytes as the engine core does: every level that
 * it holds, at four bytes a texel, or eight for half floats. Its textures come from data, which
 * the budget never shrinks, so its memory floor is their sum. As the engine core does, it fails a
 * question about a texture that was destroyed, and never gives its handle to another texture.
 */
function stubbedTextures(side: number, budget = 0) {
	const bytes = new Map<number, number>();
	let handles = 0;
	const glue = {
		setTextureReloadable: () => 0,
		createTexture: (
			width: number,
			height: number,
			depth: number,
			format: number,
			_mips: boolean,
			levels: number,
		) => {
			const handle = ++handles;
			const texel = format === TEXTURE_FORMAT_HALF_FLOAT ? 8 : 4;
			let total = 0;
			for (let k = 0; k < levels; k++)
				total += Math.max(1, width >> k) * Math.max(1, height >> k) * depth * texel;
			bytes.set(handle, total);
			return handle;
		},
		setTextureData: () => 1024,
		destroyTexture: (texture: number) => {
			bytes.delete(texture);
			return 0;
		},
		textureStat: (field: number, texture: number) =>
			field === TEXTURE_STAT_TEXTURE_BYTES
				? (bytes.get(texture) ?? notLive(texture))
				: field === TEXTURE_STAT_MAX_SIZE
					? side
					: field === TEXTURE_STAT_MEMORY_BUDGET
						? budget
						: field === TEXTURE_STAT_MEMORY_FLOOR
							? [...bytes.values()].reduce((sum, held) => sum + held, 0)
							: 0,
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	} as unknown as CoreGlue;
	// Room for the largest level and the next at four bytes a texel, past the first kilobyte.
	const pages = Math.ceil((1024 + side * side * 5) / 65536);
	const memory = new WebAssembly.Memory({ initial: pages });
	const textures = new Textures(new CoreMemory(glue, memory), () => {}, { frame: 0, now: 0 }, 0);
	return { textures };
}

beforeEach(() => {
	setErrorFixes(ERROR_FIXES);
	fetched = [];
	decoded = [];
});

afterEach(() => {
	globalThis.fetch = realFetch;
	globalThis.createImageBitmap = realDecode;
});

/**
 * The code and details of the error that `load` rejects with: its message up to the fix, which
 * starts after the details' closing period.
 */
async function codeOf(load: Promise<unknown>): Promise<string> {
	try {
		await load;
	} catch (error) {
		if (!(error instanceof EngineError)) return String(error);
		const fix = ERROR_FIXES[error.code];
		return error.message.slice(0, error.message.indexOf(` ${fix}`));
	}
	return 'resolved';
}

describe('assets', () => {
	test('resolves addresses against the page, and decodes as the texture options ask', async () => {
		serve({ 'https://game.example/levels/tex/brick.png': 'png' });
		const { textures, made } = fakeTextures();
		const assets = new Assets(textures, PAGE);
		const texture = await assets.loadTexture('tex/brick.png');
		expect(texture.width).toBe(4);
		expect(decoded[0]).toEqual({
			premultiplyAlpha: 'none',
			colorSpaceConversion: 'default',
			imageOrientation: 'flipY',
		});
		await assets.loadTexture('/levels/tex/brick.png', {
			colorSpace: 'linear',
			flipY: false,
			premultipliedAlpha: true,
			wrap: 'repeat',
		});
		expect(decoded[1]).toEqual({ premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
		expect(made[1]?.[1].wrap).toBe('repeat');
		expect(made.map(([, , premultiplied]) => premultiplied)).toEqual([0, 1]);
		const bitmap = await assets.loadImageBitmap(
			new URL('https://game.example/levels/tex/brick.png'),
		);
		expect(bitmap.height).toBe(2);
		expect(fetched).toEqual(Array(3).fill('https://game.example/levels/tex/brick.png'));
	});

	test('a load whose priority is out of range throws E1208 before it downloads', async () => {
		const { textures } = fakeTextures();
		const assets = new Assets(textures, PAGE);
		fetched.length = 0;
		expect(await codeOf(assets.loadTexture('/a.png', { priority: 200 }))).toStartWith(
			'E1208: assets.loadTexture() got the priority 200: give a whole number from -128 to 127.',
		);
		expect(await codeOf(assets.loadTexture('/a.png', { priority: 1.5 }))).toStartWith(
			'E1208: assets.loadTexture() got the priority 1.5',
		);
		expect(fetched).toEqual([]);
		// A model's load takes the same check, before it reads its file.
		const model = new Assets(fakeTextures().textures, PAGE, {} as unknown as ModelMakers);
		expect(await codeOf(model.loadGltf('/model.gltf', { priority: -200 }))).toStartWith(
			'E1208: assets.loadGltf() got the priority -200: give a whole number from -128 to 127.',
		);
		expect(fetched).toEqual([]);
	});

	test("a model's light-map check that is no mode throws E1208 before it downloads", async () => {
		const model = new Assets(fakeTextures().textures, PAGE, {} as unknown as ModelMakers);
		fetched.length = 0;
		const loud = 'loud' as unknown as 'warn';
		expect(await codeOf(model.loadGltf('/model.gltf', { lightMapUvCheck: loud }))).toStartWith(
			`E1208: assets.loadGltf() got the lightMapUvCheck "loud": give 'warn', 'error' or 'off'.`,
		);
		expect(fetched).toEqual([]);
	});

	test('a model with no textures still checks its progressive options', async () => {
		const model = new Assets(fakeTextures().textures, PAGE, {} as unknown as ModelMakers);
		fetched.length = 0;
		expect(
			await codeOf(model.loadGltf('/model.gltf', { progressive: true, holdBackLevels: 4 })),
		).toStartWith(
			'E1208: assets.loadGltf() got the holdBackLevels 4: give a whole number from 1 to 3.',
		);
		expect(await codeOf(model.loadGltf('/model.gltf', { holdBackLevels: 1 }))).toStartWith(
			'E1208: assets.loadGltf() got holdBackLevels 1 without progressive: true.',
		);
		expect(
			await codeOf(
				model.loadGltf('/model.gltf', {
					progressive: 'yes' as unknown as boolean,
				}),
			),
		).toStartWith("E1208: assets.loadGltf() got progressive 'yes': give true or false.");
		expect(fetched).toEqual([]);
	});

	test("a model's anisotropy that is not a whole number from 1 to 16 throws E1208 before it downloads", async () => {
		const model = new Assets(fakeTextures().textures, PAGE, {} as unknown as ModelMakers);
		fetched.length = 0;
		for (const [anisotropy, shown] of [
			[0, '0'],
			[17, '17'],
			[2.5, '2.5'],
			[Number.NaN, 'NaN'],
			['8', "'8'"],
		] as const)
			expect(
				await codeOf(model.loadGltf('/model.gltf', { anisotropy: anisotropy as number })),
			).toStartWith(
				`E1208: assets.loadGltf() got the anisotropy ${shown}: give a whole number from 1 to 16.`,
			);
		expect(fetched).toEqual([]);
	});

	test('the environment, cube, LUT, light probe and light map loads check the priority too', async () => {
		const assets = new Assets(fakeTextures().textures, PAGE);
		fetched.length = 0;
		const calls: [string, Promise<unknown>][] = [
			['assets.loadCubemap', assets.loadCubemap(Array(6).fill('/a.png'), { priority: 200 })],
			['assets.loadLut', assets.loadLut('/a.cube', { priority: 200 })],
			['assets.loadEnvironment', assets.loadEnvironment('/a.hdr', { priority: 200 })],
			['assets.loadLightProbeGrid', assets.loadLightProbeGrid('/a.json', { priority: 200 })],
			['assets.loadLightMap', assets.loadLightMap('/a.json', { priority: 200 })],
		];
		for (const [call, load] of calls)
			expect(await codeOf(load)).toStartWith(
				`E1208: ${call}() got the priority 200: give a whole number from -128 to 127.`,
			);
		expect(fetched).toEqual([]);
	});

	test('loads JSON and bytes', async () => {
		serve({
			'https://game.example/level.json': '{"enemies":3}',
			'https://game.example/bad.json': '{enemies',
			'https://game.example/blob.bin': 'abc',
		});
		const assets = new Assets(fakeTextures().textures, PAGE);
		expect(await assets.loadJson<{ enemies: number }>('/level.json')).toEqual({ enemies: 3 });
		const bytes = await assets.loadBinary('/blob.bin');
		expect([...new Uint8Array(bytes)]).toEqual([97, 98, 99]);
		expect(await codeOf(assets.loadJson('/bad.json'))).toStartWith(
			'E1412: assets.loadJson() could not read https://game.example/bad.json as JSON',
		);
	});

	test('warns in development when a JSON response is large, and names the binary pattern', async () => {
		const warnings: string[] = [];
		const warn = spyOn(console, 'warn').mockImplementation((text: string) => {
			warnings.push(text);
		});
		try {
			const large = `{"x":"${'a'.repeat(1 << 20)}"}`;
			serve({
				'https://game.example/big.json': large,
				'https://game.example/small.json': '{"x":1}',
			});
			const assets = new Assets(fakeTextures().textures, PAGE);
			await assets.loadJson('/small.json');
			expect(warnings).toHaveLength(0);
			await assets.loadJson('/big.json');
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain('https://game.example/big.json');
			expect(warnings[0]).toContain('assets.loadBinary()');
			// A second load of the same file warns once.
			await assets.loadJson('/big.json');
			expect(warnings).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});

	test('gives a namespace of the cache of derived data, which keeps nothing with the switch off', async () => {
		const assets = new Assets(
			{ ...fakeTextures().textures, cacheNamespace: async () => undefined } as unknown as Textures,
			PAGE,
		);
		const cache = assets.cache('@game/terrain', 3);
		expect([cache.name, cache.version]).toEqual(['@game/terrain', '3']);
		expect(assets.cache('@game/terrain', '3')).toBe(cache);
		await cache.put('tile:1', new Uint8Array([1, 2, 3]));
		expect(await cache.get('tile:1')).toBeUndefined();
	});

	test('reports each download in order, and loads take preloaded files from memory', async () => {
		serve({
			'https://game.example/a.png': 'a',
			'https://game.example/b.bin': 'b',
			'https://game.example/c.json': '1',
		});
		const { textures } = fakeTextures();
		const assets = new Assets(textures, PAGE);
		const events: string[] = [];
		const stop = assets.onProgress((loaded, total, url) =>
			events.push(`${loaded}/${total} ${url}`),
		);
		await assets.preload(['/a.png', '/b.bin', '/c.json', '/a.png']);
		expect(events).toEqual([
			'1/3 https://game.example/a.png',
			'2/3 https://game.example/b.bin',
			'3/3 https://game.example/c.json',
		]);
		await assets.loadTexture('/a.png');
		await assets.loadBinary('/b.bin');
		expect(await assets.loadJson<number>('/c.json')).toBe(1);
		expect(fetched.length).toBe(3);
		expect(events.length).toBe(3);
		// The next load of an address downloads again, and counts again.
		await assets.loadBinary('/b.bin');
		expect(events.at(-1)).toBe('4/4 https://game.example/b.bin');
		// Loads of one address at the same time share one download.
		await Promise.all([assets.loadBinary('/b.bin'), assets.loadBinary('/b.bin')]);
		expect(fetched.length).toBe(5);
		stop();
		await assets.loadBinary('/b.bin');
		expect(events.length).toBe(5);
	});

	test('a large file reports its bytes as they arrive, and its total from the response length', async () => {
		const size = 64 * 1024;
		const pieces = 4;
		const body = new Uint8Array(size).fill(7);
		let sent = 0;
		globalThis.fetch = (async () => {
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					if (sent >= pieces) {
						controller.close();
						return;
					}
					const from = (sent * size) / pieces;
					sent++;
					controller.enqueue(body.subarray(from, from + size / pieces));
				},
			});
			return new Response(stream, { headers: { 'content-length': String(size) } });
		}) as unknown as typeof fetch;
		const { textures } = fakeTextures();
		const assets = new Assets(textures, PAGE);
		const seen: [number, number, string][] = [];
		assets.onProgress((loaded, total, url) => seen.push([loaded, total, url]));
		const bytes = await assets.loadBinary('/big.bin');
		expect(bytes.byteLength).toBe(size);
		// One event for each piece: the bytes rise to the length the response gave, which is the
		// total from the first piece on.
		expect(seen.length).toBe(pieces);
		expect(seen.every(([, total]) => total === size)).toBe(true);
		expect(seen.every(([loaded]) => loaded > 0)).toBe(true);
		expect(seen.at(-1)?.[0]).toBe(size);
		expect(seen.at(-1)?.[2]).toBe('https://game.example/big.bin');
	});

	test('a file whose response gives no length reports its bytes with the total unknown', async () => {
		const body = new Uint8Array(4096).fill(3);
		globalThis.fetch = (async () => new Response(body)) as unknown as typeof fetch;
		const { textures } = fakeTextures();
		const assets = new Assets(textures, PAGE);
		const seen: [number, number][] = [];
		assets.onProgress((loaded, total) => seen.push([loaded, total]));
		const bytes = await assets.loadBinary('/unknown.bin');
		expect(bytes.byteLength).toBe(4096);
		expect(seen.length).toBeGreaterThan(0);
		// Nothing told the page the length, so the total stays unknown and the bytes still rise.
		expect(seen.every(([, total]) => total === 0)).toBe(true);
		expect(seen.at(-1)?.[0]).toBe(4096);
	});

	test('a report that repeats the last one fires no handler, and the first report always fires', async () => {
		const size = 8;
		let sent = 0;
		globalThis.fetch = (async () => {
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					// Two empty pieces first: each reports the same state, so the handlers see one.
					if (sent < 2) {
						sent++;
						controller.enqueue(new Uint8Array(0));
						return;
					}
					if (sent === 2) {
						sent++;
						controller.enqueue(new Uint8Array(size).fill(5));
						return;
					}
					controller.close();
				},
			});
			return new Response(stream, { headers: { 'content-length': String(size) } });
		}) as unknown as typeof fetch;
		const assets = new Assets(fakeTextures().textures, PAGE);
		const seen: [number, number, string][] = [];
		assets.onProgress((loaded, total, url) => seen.push([loaded, total, url]));
		const bytes = await assets.loadBinary('/empty-pieces.bin');
		expect(bytes.byteLength).toBe(size);
		// The first empty piece reports, the second holds the same bytes and address, and the body
		// then reports its bytes: a repeat is dropped, a change still arrives.
		expect(seen).toEqual([
			[0, size, 'https://game.example/empty-pieces.bin'],
			[size, size, 'https://game.example/empty-pieces.bin'],
		]);
	});

	test('a handler removed during a report does not hear that report', async () => {
		serve({ 'https://game.example/one.bin': 'abcd' });
		const assets = new Assets(fakeTextures().textures, PAGE);
		const heard: string[] = [];
		let stopSecond = () => {};
		assets.onProgress(() => {
			heard.push('first');
			stopSecond();
		});
		stopSecond = assets.onProgress(() => heard.push('second'));
		assets.onProgress(() => heard.push('third'));
		await assets.loadBinary('/one.bin');
		// The first handler removed the second while the report was running. The third handler,
		// registered after it, still hears the report, so the removal skips only its own handler.
		expect(heard).toContain('first');
		expect(heard).toContain('third');
		expect(heard).not.toContain('second');
	});

	test('an image whose header claims more pixels than its use takes fails with E1412 before it decodes', async () => {
		serve({
			'https://game.example/huge.png': pngHeader(65536, 65536) as Uint8Array<ArrayBuffer>,
			'https://game.example/wide.jpg': jpegHeader(20000, 10) as Uint8Array<ArrayBuffer>,
			'https://game.example/ok.png': pngHeader(4096, 2) as Uint8Array<ArrayBuffer>,
		});
		const { textures } = fakeTextures();
		Object.defineProperty(textures, 'maxSize', { value: 4096 });
		const assets = new Assets(textures, PAGE);
		expect(await codeOf(assets.loadTexture('/huge.png'))).toBe(
			'E1412: assets.loadTexture() could not decode https://game.example/huge.png as an image: its header gives 65536 x 65536 pixels, larger than the 4096 a side that it may have.',
		);
		// A bitmap for other uses may reach the largest canvas, 16,384 a side.
		expect(await codeOf(assets.loadImageBitmap('/wide.jpg'))).toContain(
			'its header gives 20000 x 10 pixels, larger than the 16384 a side',
		);
		expect(decoded).toEqual([]);
		await assets.loadTexture('/ok.png');
		expect(decoded).toHaveLength(1);
	});

	test('a missing file gives E1411, a blocked file of another origin E1413, and a broken image E1412', async () => {
		serve({
			'https://game.example/missing.png': 404,
			'https://game.example/offline.png': 'network',
			'https://cdn.example/brick.png': 'network',
			'https://game.example/broken.png': 'broken',
		});
		const assets = new Assets(fakeTextures().textures, PAGE);
		const events: [number, number][] = [];
		assets.onProgress((loaded, total) => events.push([loaded, total]));
		expect(await codeOf(assets.loadTexture('/missing.png'))).toBe(
			'E1411: assets.loadTexture() could not download https://game.example/missing.png: HTTP 404.',
		);
		expect(await codeOf(assets.loadBinary('/offline.png'))).toBe(
			'E1411: assets.loadBinary() could not download https://game.example/offline.png: Failed to fetch.',
		);
		expect(await codeOf(assets.loadTexture('https://cdn.example/brick.png'))).toBe(
			'E1413: assets.loadTexture() could not read https://cdn.example/brick.png: its server did not allow this page to read it, or could not be reached (Failed to fetch).',
		);
		expect(await codeOf(assets.loadTexture('/broken.png'))).toBe(
			'E1412: assets.loadTexture() could not decode https://game.example/broken.png as an image: The source image could not be decoded.',
		);
		// Failed downloads count as done, so a loading bar reaches its end: the bytes downloaded climb
		// to the bytes expected, each failure counting what its response announced or one byte.
		expect(events.map(([loaded]) => loaded)).toEqual([1, 2, 3, 9]);
		const [loaded, total] = events.at(-1) ?? [0, 0];
		expect(loaded).toBe(total);
		// A failed preload rejects, and the next load of the file tries again.
		expect(await codeOf(assets.preload(['/missing.png']))).toStartWith('E1411: assets.preload()');
		expect(await codeOf(assets.loadBinary('/missing.png'))).toStartWith(
			'E1411: assets.loadBinary()',
		);
		expect(fetched.filter((url) => url.endsWith('missing.png')).length).toBe(3);
	});

	test('a download that the tunnel refused once gets one retry, a 4xx or a broken body gets none', async () => {
		serve({
			'https://game.example/model.glb': [502, 'model'],
			'https://game.example/offline.glb': ['network', 'model'],
			'https://game.example/missing.glb': 404,
			'https://game.example/broken.png': 'broken',
		});
		const assets = new Assets(fakeTextures().textures, PAGE);
		// A server fault and a rejected fetch each serve on the second try.
		expect(await assets.loadBinary('/model.glb')).toBeInstanceOf(ArrayBuffer);
		expect(await assets.loadBinary('/offline.glb')).toBeInstanceOf(ArrayBuffer);
		// A refused answer is reported at once, as before.
		expect(await codeOf(assets.loadBinary('/missing.glb'))).toBe(
			'E1411: assets.loadBinary() could not download https://game.example/missing.glb: HTTP 404.',
		);
		// A body that arrived but will not read is not a fetch failure, so it is not fetched again.
		expect(await codeOf(assets.loadTexture('/broken.png'))).toStartWith('E1412:');
		expect(fetched.filter((url) => url.endsWith('/model.glb'))).toHaveLength(2);
		expect(fetched.filter((url) => url.endsWith('/offline.glb'))).toHaveLength(2);
		expect(fetched.filter((url) => url.endsWith('/missing.glb'))).toHaveLength(1);
		expect(fetched.filter((url) => url.endsWith('/broken.png'))).toHaveLength(1);
	});
});

test('a cube map loads its six images again after a GPU loss', async () => {
	const urls = Array.from({ length: 6 }, (_, k) => `/face${k}.png`);
	serve(Object.fromEntries(urls.map((url) => [`https://game.example${url}`, 'image'])));
	globalThis.createImageBitmap = (async () =>
		({ width: 4, height: 4, close() {} }) as ImageBitmap) as typeof createImageBitmap;
	const { textures, reloads, set } = fakeTextures();
	await new Assets(textures, PAGE).loadCubemap(urls);
	const first = fetched.slice();
	await reloads[0]?.(0, {} as Texture);
	expect(set).toHaveLength(6);
	expect(fetched).toEqual([...first, ...first]);
});

describe('environments', () => {
	/**
	 * The smallest environment map: a KTX2 cube of 8 x 8 shared-exponent texels with one level, and
	 * its diffuse light in the key-value data. environment-file.test.ts checks every part of the file.
	 */
	function smallMap(): Uint8Array {
		const kvd = new TextEncoder().encode(
			`null3d.environment\0${JSON.stringify({ version: 1, sh: Array(27).fill(1) })}\0`,
		);
		const padded = kvd.length + ((4 - (kvd.length % 4)) % 4);
		const texels = 80 + 24 + 4 + padded;
		const bytes = new Uint8Array(texels + 6 * 8 * 8 * 4);
		const view = new DataView(bytes.buffer);
		bytes.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
		for (const [at, word] of [
			[12, 123],
			[16, 4],
			[20, 8],
			[24, 8],
			[36, 6],
			[40, 1],
			[56, 104],
			[60, 4 + padded],
			[104, kvd.length],
		])
			view.setUint32(at as number, word as number, true);
		bytes.set(kvd, 108);
		view.setBigUint64(80, BigInt(texels), true);
		view.setBigUint64(88, BigInt(6 * 8 * 8 * 4), true);
		return bytes;
	}

	/** Textures that record the cube maps that `fromCube` and `fromGenerator` got. */
	function cubeTextures() {
		const cubes: [number, number, string, number | string][] = [];
		const { reloads, filled, methods } = refills();
		const textures = {
			...methods,
			residency: new ResidencyGroups(),
			fromCube(size: number, levels: number, format: string, texels: Uint8Array[]) {
				cubes.push([size, levels, format, texels.length]);
				return { bytes: 0 } as unknown as Texture;
			},
			async fromGenerator(name: string, size: number, levels: number) {
				cubes.push([size, levels, 'rgb9e5ufloat', name]);
				return { bytes: 0 } as unknown as Texture;
			},
			addSkyMap(
				_: Texture,
				_stages: number,
				capture: number,
				call: string,
				defaults: (values: Float32Array) => void,
			) {
				const values = new Float32Array(BACKGROUND_VALUE_COUNT);
				defaults(values);
				skyMaps.push([
					call,
					Array.from(
						values.subarray(BACKGROUND_VALUE_SUN_POSITION, BACKGROUND_VALUE_SUN_POSITION + 3),
					),
					capture,
				]);
			},
		} as unknown as Textures;
		const skyMaps: [string, number[], number][] = [];
		return { textures, cubes, skyMaps, reloads, filled };
	}

	test("make the sky's environment on the GPU, as a map of the scene's sky", async () => {
		const { textures, cubes, skyMaps } = cubeTextures();
		const sky = await new Assets(textures, PAGE).skyEnvironment();
		expect(sky).toBeInstanceOf(Environment);
		expect([sky.size, sky.levels, sky.format]).toEqual([256, 6, 'rgb9e5ufloat']);
		expect(cubes).toEqual([[256, 6, 'rgb9e5ufloat', 'sky']]);
		// With no sky background yet, the map shows the default sky of three.js's example.
		const [[call, sun, capture] = ['', [], 0]] = skyMaps;
		expect(call).toBe('assets.skyEnvironment');
		expect(sun.map((c) => Math.round(c * 1e4) / 1e4)).toEqual([0, 0.0349, -0.9994]);
		// The map captures the sky's light at the stage that the generator names.
		expect(capture).toBe(SKY_MAP.capture);
	});

	test("load the asset tool's files into cube maps, and make the built-in room on the GPU", async () => {
		serve({ 'https://game.example/env/room.ktx2': smallMap() });
		const { textures, cubes, reloads, filled } = cubeTextures();
		const assets = new Assets(textures, PAGE);
		const loaded = await assets.loadEnvironment('/env/room.ktx2');
		const builtin = await assets.builtinEnvironment('room');
		expect(fetched).toEqual(['https://game.example/env/room.ktx2']);
		for (const env of [loaded, builtin]) {
			expect(env).toBeInstanceOf(Environment);
			expect([env.format, env.sh.length]).toEqual(['rgb9e5ufloat', 27]);
		}
		expect([loaded.size, loaded.levels, builtin.size, builtin.levels]).toEqual([8, 1, 256, 6]);
		expect(cubes).toEqual([
			[8, 1, 'rgb9e5ufloat', 1],
			[256, 6, 'rgb9e5ufloat', 'room'],
		]);
		// Only the file's map loads again after a GPU loss: the GPU makes the room's again.
		expect(reloads).toHaveLength(1);
		await reloads[0]?.(0, {} as Texture);
		expect(fetched).toHaveLength(2);
		expect((filled[0] as Uint8Array[]).map((level) => level.length)).toEqual([6 * 8 * 8 * 4]);
	});

	test('read an HDR file in its worker, and ask for the generator before the download ends', async () => {
		// The test starts an engine of its own, as a runner does, whatever a test before it stopped.
		startHelperWorkers();
		const flat = (text: string) => [...new TextEncoder().encode(text)];
		const hdr = Uint8Array.from([
			...flat('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n'),
			...Array.from({ length: 8 }, () => [128, 128, 128, 129]).flat(),
		]);
		serve({ 'https://game.example/env/sky.hdr': hdr });
		const { textures, cubes } = cubeTextures();
		const sent: (readonly string[])[] = [];
		const materials = { shaders: new ShaderPreloads((features) => sent.push(features)) };
		const assets = new Assets(textures, PAGE, { materials } as unknown as ModelMakers);
		const loading = assets.loadEnvironment('/env/sky.hdr');
		expect(sent).toEqual([[GENERATORS_PRELOAD]]);
		try {
			const env = await loading;
			expect([env.size, env.levels, env.format]).toEqual([256, 6, 'rgb9e5ufloat']);
			// Light of 1 everywhere: the first coefficient is the integral of its basis function.
			expect(env.sh[0]).toBeCloseTo(0.282095 * 4 * Math.PI, 4);
			const panorama = cubes[0]?.[3] as unknown as { width: number; gain: number };
			expect([cubes[0]?.slice(0, 3), panorama.width, panorama.gain]).toEqual([
				[256, 6, 'rgb9e5ufloat'],
				4,
				1,
			]);
		} finally {
			stopHelperWorkers();
			// The next test starts an engine of its own, as a runner does.
			startHelperWorkers();
		}
	});

	describe('from pixels', () => {
		const image = { width: 4, height: 2 };
		/** A different light in each pixel, with no blue. */
		const pixels = () =>
			Float32Array.from({ length: 3 * 8 }, (_, k) => (k % 3 === 2 ? 0 : (k + 1) / 4));

		// Each test starts an engine of its own, as a runner does, whatever a test before it stopped.
		beforeEach(startHelperWorkers);
		afterEach(() => {
			stopHelperWorkers();
			startHelperWorkers();
		});

		test('make the environment of a file that holds them, with no download', async () => {
			const data = pixels();
			serve({ 'https://game.example/env/sky.exr': floatExr(4, 2, data) });
			const { textures, cubes } = cubeTextures();
			const sent: (readonly string[])[] = [];
			const materials = { shaders: new ShaderPreloads((features) => sent.push(features)) };
			const assets = new Assets(textures, PAGE, { materials } as unknown as ModelMakers);
			const making = assets.environmentFromData({ ...image, data });
			expect(sent).toEqual([[GENERATORS_PRELOAD]]);
			const made = await making;
			expect(fetched).toEqual([]);
			const loaded = await assets.loadEnvironment('/env/sky.exr');
			expect(made).toBeInstanceOf(Environment);
			expect([made.size, made.levels, made.format]).toEqual([256, 6, 'rgb9e5ufloat']);
			expect(made.sh).toEqual(loaded.sh);
			expect(made.sh[0]).toBeGreaterThan(0);
			expect(cubes[0]).toEqual(cubes[1] as (typeof cubes)[number]);
			// The sketch's array holds its numbers still, so a second call makes the same map.
			expect(data).toEqual(pixels());
			expect((await assets.environmentFromData({ ...image, data })).sh).toEqual(made.sh);
		});

		test('read a view of a larger buffer, and leave the whole buffer as it was', async () => {
			const buffer = new Float32Array(40).fill(9);
			buffer.set(pixels(), 8);
			const before = buffer.slice();
			const assets = new Assets(cubeTextures().textures, PAGE);
			const part = await assets.environmentFromData({ ...image, data: buffer.subarray(8, 32) });
			const whole = await assets.environmentFromData({ ...image, data: pixels() });
			expect(part.sh).toEqual(whole.sh);
			expect(buffer).toEqual(before);
		});

		test('count as a load of the first view until the environment is made or refused', async () => {
			const { textures } = cubeTextures();
			const reports: string[] = [];
			const residency = new ResidencyGroups((phase, done, total, _figures, group) =>
				reports.push(`${group} ${phase} ${done}/${total}`),
			);
			const assets = new Assets({ ...textures, residency } as unknown as Textures, PAGE);
			residency.beginSetup();
			const making = assets.environmentFromData({ ...image, data: pixels() });
			expect(residency.loads).toBe(1);
			await making;
			expect(residency.loads).toBe(0);
			// The end of the setup sends the group's last counts.
			residency.endSetup();
			expect(reports).toContain('first-view decode 1/1');
			const refused = codeOf(assets.environmentFromData({ ...image, data: new Float32Array(5) }));
			expect(residency.loads).toBe(1);
			await refused;
			expect(residency.loads).toBe(0);
		});

		test('that make no image give E1208', async () => {
			const assets = new Assets(cubeTextures().textures, PAGE);
			const refusal = (width: number, height: number, data: unknown) =>
				codeOf(assets.environmentFromData({ width, height, data: data as Float32Array }));
			expect(await refusal(4, 2, new Float32Array(9))).toBe(
				'E1208: assets.environmentFromData() got 9 numbers for an image of 4 x 2 pixels: give 24, three per pixel, or 32, four per pixel.',
			);
			expect(await refusal(4.5, 2, pixels())).toBe(
				'E1208: assets.environmentFromData() got an image of 4.5 x 2 pixels; give whole numbers from 1 to 16,384 for its width and height.',
			);
			const give = 'give the linear light of each pixel, three or four numbers per pixel.';
			expect(await refusal(4, 2, [...pixels()])).toBe(
				`E1208: assets.environmentFromData() got no Float32Array for data; ${give}`,
			);
			// An array whose buffer moved to another thread reads as empty.
			const moved = pixels();
			structuredClone(moved.buffer, { transfer: [moved.buffer] });
			expect(await refusal(4, 2, moved)).toBe(
				`E1208: assets.environmentFromData() got an empty Float32Array for data; ${give}`,
			);
		});

		test('whose sides are not numbers give E1208, before any request goes to the worker', async () => {
			const assets = new Assets(cubeTextures().textures, PAGE);
			const refusal = (width: unknown, height: unknown) =>
				codeOf(
					assets.environmentFromData({
						width: width as number,
						height: height as number,
						data: pixels(),
					}),
				);
			const got = 'E1208: assets.environmentFromData() got';
			const give = "give whole numbers from 1 to 16,384 for the image's width and height.";
			// The browser cannot copy a function or a symbol to a worker.
			expect(await refusal(() => 4, 2)).toBe(`${got} a function for the width; ${give}`);
			expect(await refusal(4, Symbol('2'))).toBe(`${got} a symbol for the height; ${give}`);
			expect(await refusal('4', 2)).toBe(`${got} the string "4" for the width; ${give}`);
			expect(await refusal(undefined, 2)).toBe(`${got} nothing for the width; ${give}`);
			expect(await refusal(null, 2)).toBe(`${got} null for the width; ${give}`);
			expect(await refusal(4, [2])).toBe(`${got} an array for the height; ${give}`);
		});

		test('that the browser cannot copy to the worker fail alone, sent or queued', async () => {
			const HOST = Symbol.for('null3d.panoramaWorkerHost');
			const error = (code: ErrorCode, message: string) => new EngineError(code, message);
			const call = 'assets.environmentFromData';
			const uncopied = { width: (() => 4) as unknown as number, height: 2, data: pixels() };
			const read = (source: typeof uncopied) => readPanoramaPixels(source, call, error);
			const refused = `E1208: ${call}() got pixels that the browser could not send to the panorama worker (DataCloneError`;
			// The worker that this thread starts, whose port is there at the first request.
			expect(await codeOf(read(uncopied))).toStartWith(refused);
			const made = (await read({ ...image, data: pixels() })).sh;
			stopHelperWorkers();
			startHelperWorkers();
			// A page that hosts the worker: the requests wait for the port that the page sends.
			const asked: unknown[] = [];
			const postMessage = spyOn(globalThis, 'postMessage').mockImplementation((message) => {
				asked.push(message);
			});
			const channel = new MessageChannel();
			hostHelperWorkers();
			try {
				const first = codeOf(read({ ...uncopied, data: pixels() }));
				const second = read({ ...image, data: pixels() });
				expect(asked).toEqual([{ type: 'panorama-worker' }]);
				channel.port1.onmessage = (event: MessageEvent<PanoramaRequest>) => {
					const { id, source, maxSide } = event.data;
					channel.port1.postMessage({
						id,
						read: panoramaFromPixels(source as EnvironmentData, maxSide),
					} satisfies PanoramaAnswer);
				};
				(globalThis as { [HOST]?: PanoramaWorkerHost })[HOST]?.port(channel.port2);
				expect(await first).toStartWith(refused);
				expect((await second).sh).toEqual(made);
			} finally {
				unhostHelperWorkers();
				postMessage.mockRestore();
				channel.port1.close();
			}
		});

		test('give E1420 when the engine stops before the environment is made', async () => {
			const assets = new Assets(cubeTextures().textures, PAGE);
			const making = codeOf(assets.environmentFromData({ ...image, data: pixels() }));
			stopHelperWorkers();
			expect(await making).toBe(
				'E1420: an environment map was still loading when the engine stopped.',
			);
		});
	});

	test('a file that is no environment map gives E1412, and an unknown name E1213', async () => {
		serve({ 'https://game.example/env/flat.ktx2': 'not a ktx2 file' });
		const assets = new Assets(cubeTextures().textures, PAGE);
		expect(await codeOf(assets.loadEnvironment('/env/flat.ktx2'))).toBe(
			'E1412: assets.loadEnvironment() could not read https://game.example/env/flat.ktx2 as an environment map: it is neither a KTX2 file from bunx @null3d/cli assets env nor a Radiance (.hdr) or OpenEXR (.exr) file.',
		);
		expect(
			await codeOf(
				assets.builtinEnvironment('studio' as Parameters<Assets['builtinEnvironment']>[0]),
			),
		).toBe(
			`E1213: assets.builtinEnvironment() got "studio", which names no built-in environment. Use 'room'.`,
		);
	});
});

describe('color grading tables', () => {
	/** Textures that record the size and texels of each 3D texture. */
	function volumeTextures() {
		const volumes: [number, Uint8Array, string][] = [];
		const { reloads, remakes, filled, methods } = refills();
		const textures = {
			...methods,
			residency: new ResidencyGroups(),
			fromVolume(size: number, texels: Uint8Array, call: string) {
				volumes.push([size, texels, call]);
				return { bytes: texels.length } as unknown as Texture;
			},
		} as unknown as Textures;
		return { textures, volumes, reloads, remakes, filled };
	}

	test('a .cube file and its numbers make the same texture and table', async () => {
		// The corners of a table of 2, red fastest.
		const rows = Array.from({ length: 8 }, (_, k) => {
			const [r, g, b] = [k & 1, (k >> 1) & 1, k >> 2];
			return `${0.1 + r * 0.8} ${g * 0.25} ${b * 0.75}`;
		});
		const text = ['TITLE "Look"', 'LUT_3D_SIZE 2', 'DOMAIN_MAX 1 2 1', ...rows].join('\n');
		serve({ 'https://game.example/look.cube': text });
		const { textures, volumes, reloads, remakes, filled } = volumeTextures();
		const assets = new Assets(textures, PAGE);
		const loaded = await assets.loadLut('/look.cube');
		const made = await assets.lutFromData({
			size: 2,
			data: rows.flatMap((row) => row.split(' ').map(Number)),
			domainMax: [1, 2, 1],
			title: 'Look',
		});
		for (const lut of [loaded, made])
			expect([lut.size, lut.title, lut.domainMin, lut.domainMax, lut.bytes]).toEqual([
				2,
				'Look',
				[0, 0, 0],
				[1, 2, 1],
				32,
			]);
		expect(volumes.map(([, , call]) => call)).toEqual(['assets.loadLut', 'assets.lutFromData']);
		const texels = volumes[0]?.[1] as Uint8Array;
		expect(volumes[1]?.[1]).toEqual(texels);
		// After a GPU loss the file loads again, and the numbers fill their table again.
		await reloads[0]?.(0, {} as Texture);
		remakes[0]?.();
		expect([reloads.length, remakes.length, fetched.length]).toEqual([1, 1, 2]);
		expect(filled).toEqual([texels, texels]);
	});

	test('numbers that make no table give E1208', async () => {
		const assets = new Assets(volumeTextures().textures, PAGE);
		expect(await codeOf(assets.lutFromData({ size: 2, data: [0, 0, 0] }))).toBe(
			'E1208: assets.lutFromData() got 3 numbers for a table of 2 a side: give 24, three per texel, or 32, four per texel.',
		);
		expect(await codeOf(assets.lutFromData({ size: 300, data: [] }))).toBe(
			'E1208: assets.lutFromData() got a table of 300 texels a side; the engine reads 2 to 256.',
		);
	});
});

describe('star maps', () => {
	test('a star map made from data fills its own 3D texture again after a GPU loss', async () => {
		const { textures, volumes, volumeTargets, remakes, remakeTargets, filled, fillTargets } =
			fakeTextures();
		const assets = new Assets(textures, PAGE);
		const glow = { width: 8, height: 4, data: new Uint8Array(8 * 4 * 4).fill(255) };
		const map = await assets.starMapFromData([60, 30, 1, 6500], { glow });
		expect(map.count).toBe(1);
		expect(volumes).toHaveLength(1);
		expect(volumes[0]?.slice(0, 4)).toEqual([128, 128, 12, 'rgba8unorm']);
		expect(volumes[0]?.[5]).toBe('assets.starMapFromData');
		const texels = volumes[0]?.[4] as TextureDataArray;
		expect(remakes).toHaveLength(1);
		expect(remakeTargets).toHaveLength(1);
		expect(remakeTargets[0]).toBe(volumeTargets[0]);
		remakes[0]?.();
		expect(fillTargets).toHaveLength(1);
		expect(fillTargets[0]).toBe(volumeTargets[0]);
		expect(filled).toEqual([texels]);
	});
});

describe('loads of a texture again', () => {
	beforeEach(() => {
		fetched = [];
		decoded = [];
	});
	afterEach(() => {
		globalThis.fetch = realFetch;
		globalThis.createImageBitmap = realDecode;
	});

	test('decode the file again at the size of the levels that stay, as the first load decoded it', async () => {
		serve({ 'https://game.example/levels/brick.png': 'png' });
		const { textures, reloads, set } = fakeTextures();
		const assets = new Assets(textures, PAGE);
		await assets.loadTexture('brick.png', { premultipliedAlpha: true });
		expect(reloads.length).toBe(1);
		const target = { width: 2, height: 1 } as Texture;
		await reloads[0]?.(1, target);
		expect(fetched).toEqual([
			'https://game.example/levels/brick.png',
			'https://game.example/levels/brick.png',
		]);
		expect(decoded.at(-1)).toMatchObject({
			imageOrientation: 'flipY',
			premultiplyAlpha: 'premultiply',
			resizeWidth: 2,
			resizeHeight: 1,
			resizeQuality: 'high',
		});
		expect(set.map(([texture, , premultiplied]) => [texture, premultiplied])).toEqual([
			[target, 1],
		]);
	});

	test('fail with E1411 when the file no longer downloads', async () => {
		const answers: Record<string, Answer> = { 'https://game.example/levels/brick.png': 'png' };
		serve(answers);
		const { textures, reloads } = fakeTextures();
		await new Assets(textures, PAGE).loadTexture('brick.png');
		answers['https://game.example/levels/brick.png'] = 404;
		await expect(reloads[0]?.(1, { width: 2, height: 1 } as Texture)).rejects.toThrow('E1411');
	});
});

describe('baked light files', () => {
	/** The baked light files that the tests serve, which a tool outside the engine wrote. */
	const LIGHT = join(import.meta.dir, '../../../../tests/pages/assets/light');
	const fixture = (name: string) => readFileSync(join(LIGHT, `${name}.json`), 'utf8');
	const bytesOf = (name: string) => readFileSync(join(LIGHT, name));
	/** The metadata of the split light map and its two binary payloads. */
	const served = () => ({
		'https://game.example/light/light-map.json': fixture('light-map'),
		'https://game.example/light/radiance.bin': bytesOf('radiance.bin'),
		'https://game.example/light/direction.bin': bytesOf('direction.bin'),
	});
	/** A 32-bit hash of bytes, so a test names the whole direction payload in one figure. */
	const hash = (bytes: ArrayLike<number>) => {
		let value = 0x811c9dc5;
		for (let at = 0; at < bytes.length; at++) {
			value ^= bytes[at] as number;
			value = Math.imul(value, 0x01000193) >>> 0;
		}
		return value;
	};

	test('loads a probe grid baked outside the engine into the setter’s options', async () => {
		serve({ 'https://game.example/light/probe-grid.json': fixture('probe-grid') });
		const { textures, volumes, reloads, filled } = fakeTextures();
		const grid = await new Assets(textures, PAGE).loadLightProbeGrid('/light/probe-grid.json');
		expect(Array.from(grid.origin)).toEqual([0, 1, 0]);
		expect(Array.from(grid.spacing)).toEqual([1, 1, 1]);
		expect(grid.counts).toEqual([2, 2, 2]);
		// The texture is a 3D texture of half floats: three sub-volumes of L1 and one of the masks.
		expect(volumes.map(([w, h, d, format]) => [w, h, d, format])).toEqual([
			[2, 2, 16, 'rgba16float'],
		]);
		await reloads[0]?.(0, {} as Texture);
		expect(filled).toEqual([volumes[0]?.[4] as TextureDataArray]);
	});

	test('loads a split light map into one two-level texture', async () => {
		serve(served());
		const { textures, dataLevels, reloads, filled } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/light-map.json');
		expect([map.width, map.height]).toEqual([2, 2]);
		// Both maps are the light map's own texture, which reads the first set of coordinates.
		expect(map.directionTexture).toBe(map.texture);
		expect([map.texture.uvSet, map.directionTexture?.uvSet]).toEqual([0, 0]);
		expect(dataLevels).toHaveLength(1);
		const texture = dataLevels[0];
		if (!texture) throw new Error('the light map made no texture');
		expect(texture).toMatchObject({
			width: 2,
			height: 2,
			depth: 1,
			levels: 2,
			format: 'rgba8unorm',
			colorSpace: 'srgb',
		});
		// Level 0 is the radiance in four sRGB bytes per texel, and level 1 is the 1 x 1 direction
		// that the file holds. The level's bytes decode closest to the axes' values, +1, 0 and -1.
		expect(texture.texels.length).toBe(16 + 4);
		expect(Array.from(texture.texels.subarray(0, 16))).toEqual([
			255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
		]);
		// The two-level texture keeps the file's row order, which its first level proves.
		const direction = texture.texels.subarray(16);
		expect(Array.from(direction)).toEqual([188, 255, 188, 255]);
		expect(hash(direction)).toBe(1789665661);
		expect(Array.from(map.direction ?? [])).toEqual([0, 127, 0]);
		// After a GPU loss, one load again gives the same two levels.
		expect(reloads).toHaveLength(1);
		await reloads[0]?.(0, {} as Texture);
		expect(filled).toEqual([texture.texels]);
	});

	test('a 1 x 1 light map keeps its direction in a second texture', async () => {
		// A one-texel texture has no second mip level on either GPU path, so the direction takes a
		// texture of its own, in the light map's own array.
		serve({
			'https://game.example/light/one.json': `{
  "format": "null3d.baked-light",
  "version": 2,
  "kind": "light-map",
  "width": 1,
  "height": 1,
  "encoding": "rgb8",
  "scale": 1,
  "directionWidth": 1,
  "directionHeight": 1,
  "radianceFile": "one.bin",
  "directionFile": "one-direction.bin"
}
`,
			'https://game.example/light/one.bin': new Uint8Array([255, 0, 0]),
			'https://game.example/light/one-direction.bin': new Uint8Array([0, 127, 0]),
		});
		const { textures, datas, dataLevels, reloads, filled } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/one.json');
		expect(dataLevels).toHaveLength(0);
		expect(datas).toHaveLength(2);
		expect(map.directionTexture).not.toBe(map.texture);
		// The loader never asks the texture maker to turn the payload rows.
		expect(datas[0]?.flipY).not.toBe(true);
		expect(datas[1]?.flipY).not.toBe(true);
		expect(datas[1]).toMatchObject({ width: 1, height: 1, colorSpace: 'srgb' });
		expect(Array.from(map.direction ?? [])).toEqual([0, 127, 0]);
		for (const reload of reloads) await reload(0, {} as Texture);
		expect(filled.map((texels) => [...(texels as Uint8Array)])).toEqual([
			[255, 0, 0, 255],
			Array.from((datas[1] as TextureData).data),
		]);
	});

	test('a 1 x 1 8-bit light map with a scale keeps both textures in sRGB bytes', async () => {
		serve({
			'https://game.example/light/one.json': `{
  "format": "null3d.baked-light",
  "version": 2,
  "kind": "light-map",
  "width": 1,
  "height": 1,
  "encoding": "rgb8",
  "scale": 0.203,
  "directionWidth": 1,
  "directionHeight": 1,
  "radianceFile": "one.bin",
  "directionFile": "one-direction.bin"
}
`,
			'https://game.example/light/one.bin': new Uint8Array([255, 0, 0]),
			'https://game.example/light/one-direction.bin': new Uint8Array([0, 127, 0]),
		});
		const { textures, datas } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/one.json');
		expect(datas.map((data) => [data.colorSpace, data.format])).toEqual([
			['srgb', undefined],
			['srgb', 'rgba8unorm'],
		]);
		// The direction holds the bytes whose decoded values come closest to the axes 0, 1 and 0.
		expect(Array.from(datas[1]?.data as Uint8Array)).toEqual([188, 255, 188, 255]);
		// The scale goes with the radiance, which materials take as their light map.
		expect(map.texture.bakeScale).toBe(0.203);
		expect(map.directionTexture?.bakeScale).toBeUndefined();
	});

	test('reads a light map at the second texture coordinates', async () => {
		serve(served());
		const { textures, dataLevels } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/light-map.json', {
			uvSet: 1,
		});
		// The one texture takes the set, so the direction follows the radiance.
		expect([map.texture.uvSet, map.directionTexture?.uvSet]).toEqual([1, 1]);
		expect(dataLevels[0]?.uvSet).toBe(1);
	});

	test('a light map’s lit island extends into the unlit space by the padding ring', async () => {
		const side = 4;
		const radiance = new Uint8Array(side * side * 3);
		radiance.set([200, 100, 50], (1 * side + 1) * 3);
		serve({
			'https://game.example/light/padded.json': `{
  "format": "null3d.baked-light",
  "version": 2,
  "kind": "light-map",
  "width": ${side},
  "height": ${side},
  "encoding": "rgb8",
  "scale": 1,
  "radianceFile": "padded.bin"
}
`,
			'https://game.example/light/padded.bin': radiance,
		});
		const { textures, datas } = fakeTextures();
		await new Assets(textures, PAGE).loadLightMap('/light/padded.json');
		// The default ring of eight texels reaches every texel of a 4 x 4 page from the lit one.
		const data = datas[0]?.data as Uint8Array;
		for (let texel = 0; texel < side * side; texel++)
			expect(Array.from(data.subarray(texel * 3, texel * 3 + 3))).toEqual([200, 100, 50]);
	});

	test('turns the padding off with a ring of 0', async () => {
		const side = 4;
		const radiance = new Uint8Array(side * side * 3);
		radiance.set([200, 100, 50], (1 * side + 1) * 3);
		serve({
			'https://game.example/light/padded.json': `{
  "format": "null3d.baked-light",
  "version": 2,
  "kind": "light-map",
  "width": ${side},
  "height": ${side},
  "encoding": "rgb8",
  "scale": 1,
  "radianceFile": "padded.bin"
}
`,
			'https://game.example/light/padded.bin': radiance,
		});
		const { textures, datas } = fakeTextures();
		await new Assets(textures, PAGE).loadLightMap('/light/padded.json', { padding: 0 });
		// The texture maker gets the file's own bytes, with the ring around the lit texel still black.
		expect(Array.from(datas[0]?.data as Uint8Array)).toEqual(Array.from(radiance));
	});

	test('refuses a padding that is not a whole number of 0 or more, before it downloads', async () => {
		const assets = new Assets(fakeTextures().textures, PAGE);
		expect(await codeOf(assets.loadLightMap('/light/light-map.json', { padding: 1.5 }))).toBe(
			'E1208: assets.loadLightMap() got the padding 1.5: give a whole number of 0 or more.',
		);
		expect(await codeOf(assets.loadLightMap('/light/light-map.json', { padding: -1 }))).toBe(
			'E1208: assets.loadLightMap() got the padding -1: give a whole number of 0 or more.',
		);
		expect(fetched).toHaveLength(0);
	});

	test('refuses a uvSet other than 0 or 1, before it downloads', async () => {
		const assets = new Assets(fakeTextures().textures, PAGE);
		const uvSet = 2 as unknown as 0;
		expect(await codeOf(assets.loadLightMap('/light/light-map.json', { uvSet }))).toBe(
			'E1208: assets.loadLightMap() got the uvSet 2: give 0 or 1.',
		);
		expect(fetched).toHaveLength(0);
	});

	test('refuses a report or a directionCheck that it does not know, before it downloads', async () => {
		const assets = new Assets(fakeTextures().textures, PAGE);
		const report = 'yes' as unknown as boolean;
		expect(await codeOf(assets.loadLightMap('/light/light-map.json', { report }))).toBe(
			'E1208: assets.loadLightMap() got the report yes: give true or false.',
		);
		const directionCheck = 'loud' as unknown as 'warn';
		expect(await codeOf(assets.loadLightMap('/light/light-map.json', { directionCheck }))).toBe(
			`E1208: assets.loadLightMap() got the directionCheck "loud": give 'warn', 'error' or 'off'.`,
		);
		expect(fetched).toHaveLength(0);
	});

	test('gives the metadata with the members it does not read, and the report it asks for', async () => {
		const answers = served();
		answers['https://game.example/light/light-map.json'] = fixture('light-map').replace(
			'"kind": "light-map",',
			'"kind": "light-map",\n\t"sourceRoomSha256": "c0ffee",\n\t"bake": { "samples": 512 },',
		);
		serve(answers);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const plain = await new Assets(fakeTextures().textures, PAGE).loadLightMap(
				'/light/light-map.json',
			);
			expect(plain.metadata).toMatchObject({
				format: 'null3d.baked-light',
				width: 2,
				sourceRoomSha256: 'c0ffee',
				bake: { samples: 512 },
			});
			expect(Object.isFrozen(plain.metadata.bake)).toBe(true);
			expect(plain.report).toBeUndefined();
			expect(plain.warnings).toEqual([]);
			const map = await new Assets(fakeTextures().textures, PAGE).loadLightMap(
				'/light/light-map.json',
				{ report: true },
			);
			// The fixture's four texels are lit, and its one direction texel points up.
			expect(map.report?.file.radiance).toEqual({
				width: 2,
				height: 2,
				texels: 4,
				zero: 0,
				zeroShare: 0,
				enclosed: 0,
				minRadiance: NEAR_BLACK_RADIANCE,
				nearBlack: 0,
				nearBlackShare: 0,
				dimmest: 0,
				dimmestShare: 0,
				nonFinite: 0,
			});
			expect(map.report?.loaded.direction).toMatchObject({
				width: 1,
				height: 1,
				zero: 0,
				lengthMin: 127,
				y: { min: 127, max: 127, mean: 127 },
			});
			expect(map.report?.memory).toMatchObject({
				radianceLevelBytes: 16,
				directionLevelBytes: 4,
				gpuBytes: 20,
			});
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	test("counts the near-black texels in the report, at the module's line, with no warning", async () => {
		const answers: Answers = served();
		// Bytes 7 and 8 on every channel, byte 7 on blue alone, and a lit texel. The asset tool's
		// lightmap-report test reads the same four texels.
		answers['https://game.example/light/radiance.bin'] = new Uint8Array([
			7, 7, 7, 8, 8, 8, 0, 0, 7, 200, 150, 100,
		]);
		serve(answers);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const map = await new Assets(fakeTextures().textures, PAGE).loadLightMap(
				'/light/light-map.json',
				{ report: true },
			);
			for (const stats of [map.report?.file.radiance, map.report?.loaded.radiance])
				expect(stats).toMatchObject({
					zero: 0,
					minRadiance: NEAR_BLACK_RADIANCE,
					nearBlack: 2,
					nearBlackShare: 0.5,
				});
			expect(map.warnings).toEqual([]);
		} finally {
			warn.mockRestore();
		}
	});

	test("counts the near-black texels after the map's scale", async () => {
		const answers: Answers = served();
		// At a scale of 4, byte 1 stays below the line, and bytes 4 and 2 rise above it. At scale 1
		// all three lie below it.
		answers['https://game.example/light/light-map.json'] = fixture('light-map').replace(
			'"scale": 1,',
			'"scale": 4,',
		);
		answers['https://game.example/light/radiance.bin'] = new Uint8Array([
			4, 4, 4, 1, 1, 1, 0, 0, 2, 200, 150, 100,
		]);
		serve(answers);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const map = await new Assets(fakeTextures().textures, PAGE).loadLightMap(
				'/light/light-map.json',
				{ report: true },
			);
			for (const stats of [map.report?.file.radiance, map.report?.loaded.radiance])
				expect(stats).toMatchObject({ zero: 0, nearBlack: 1, nearBlackShare: 0.25 });
		} finally {
			warn.mockRestore();
		}
	});

	test('counts a texel that is not finite in the report, without a warning', async () => {
		const answers: Answers = served();
		answers['https://game.example/light/light-map.json'] = fixture('light-map').replace(
			'"encoding": "rgb8",',
			'"encoding": "rgba16float",',
		);
		const bytes = new Uint8Array(4 * 8);
		const words = new DataView(bytes.buffer);
		for (let texel = 0; texel < 4; texel++) {
			for (let channel = 0; channel < 3; channel++)
				words.setUint16(texel * 8 + channel * 2, toHalfFloat(0.5), true);
			words.setUint16(texel * 8 + 6, toHalfFloat(1), true);
		}
		// A NaN in the first texel, and an infinity in the second.
		words.setUint16(0, 0x7e00, true);
		words.setUint16(8, 0x7c00, true);
		answers['https://game.example/light/radiance.bin'] = bytes;
		serve(answers);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const map = await new Assets(fakeTextures().textures, PAGE).loadLightMap(
				'/light/light-map.json',
				{ report: true },
			);
			// A texel that is not finite is neither zero nor near-black, and the load warns of neither.
			for (const stats of [map.report?.file.radiance, map.report?.loaded.radiance])
				expect(stats).toMatchObject({ zero: 0, nearBlack: 0, nonFinite: 2 });
			expect(map.warnings).toEqual([]);
		} finally {
			warn.mockRestore();
		}
	});

	test('raises W1444 and W1445 from the metadata, before the payloads download', async () => {
		serve({
			'https://game.example/light/light-map.json': fixture('light-map').replace(
				'"kind": "light-map",',
				'"kind": "light-map",\n\t"proofOnly": true,',
			),
		});
		const { textures } = fakeTextures();
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			// The payloads are missing, so the load fails after the two warnings.
			expect(
				await codeOf(new Assets(textures, PAGE, roomFor(10)).loadLightMap('/light/light-map.json')),
			).toStartWith('E1411');
			const printed = warn.mock.calls.map((call) => String(call[0]));
			expect(printed).toHaveLength(2);
			expect(printed[0]).toBe(
				'null3D W1444: proof-only light map; do not judge the venue: https://game.example/light/light-map.json. Its metadata sets proofOnly to true, which a bake leaves out of its final maps.',
			);
			expect(printed[1]).toStartWith(
				'null3D W1445: light map https://game.example/light/light-map.json: its two levels need 20 bytes of engine memory, past the 10 bytes that the memory has left under its maximum, so the load can fail for lack of memory',
			);
		} finally {
			warn.mockRestore();
		}
	});

	test('a development load lists W1441 for a zero direction under lit radiance', async () => {
		const answers = served();
		answers['https://game.example/light/direction.bin'] = Buffer.alloc(3);
		serve(answers);
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const map = await new Assets(fakeTextures().textures, PAGE).loadLightMap(
				'/light/light-map.json',
			);
			expect(map.warnings.map((warning) => warning.code)).toEqual(['W1441']);
			expect(warn.mock.calls[0]?.[0]).toBe(`null3D W1441: ${map.warnings[0]?.message}`);
			const off = await new Assets(fakeTextures().textures, PAGE).loadLightMap(
				'/light/light-map.json',
				{ directionCheck: 'off' },
			);
			expect(off.warnings).toEqual([]);
		} finally {
			warn.mockRestore();
		}
	});

	test('directionCheck error refuses a map whose direction has a fault, with E1434', async () => {
		const answers = served();
		answers['https://game.example/light/direction.bin'] = Buffer.from([0, 90, 0]);
		serve(answers);
		const assets = new Assets(fakeTextures().textures, PAGE);
		expect(
			await codeOf(assets.loadLightMap('/light/light-map.json', { directionCheck: 'error' })),
		).toStartWith(
			"E1434: assets.loadLightMap() could not read https://game.example/light/light-map.json: directionCheck 'error' refused it for W1442: 1 of 1 texels of its direction file are not unit vectors",
		);
	});

	test("reads each payload name as an address from the metadata's, by the rule that the asset tool shares", async () => {
		const answers: Answers = served();
		answers['https://game.example/light/light-map.json'] = fixture('light-map')
			.replace('"radiance.bin"', '"radiance.bin?v=2"')
			.replace('"direction.bin"', '"/light/sub/../direction.bin"');
		answers['https://game.example/light/radiance.bin?v=2'] = bytesOf('radiance.bin');
		serve(answers);
		await new Assets(fakeTextures().textures, PAGE).loadLightMap('/light/light-map.json');
		expect(fetched).toContain('https://game.example/light/radiance.bin?v=2');
		expect(fetched).toContain('https://game.example/light/direction.bin');
		answers['https://game.example/light/light-map.json'] = fixture('light-map').replace(
			'"radiance.bin"',
			'"http://["',
		);
		serve(answers);
		expect(
			await codeOf(new Assets(fakeTextures().textures, PAGE).loadLightMap('/light/light-map.json')),
		).toBe(
			'E1434: assets.loadLightMap() could not read https://game.example/light/light-map.json: its file name "http://[" is not an address.',
		);
	});

	test('reports each part of a split light map to onProgress', async () => {
		const answers = served();
		serve(answers);
		const assets = new Assets(fakeTextures().textures, PAGE);
		const events: [number, number, string][] = [];
		assets.onProgress((loaded, total, url) => events.push([loaded, total, url]));
		await assets.loadLightMap('/light/light-map.json');
		const urls = new Set(events.map((event) => event[2]));
		expect(urls).toContain('https://game.example/light/light-map.json');
		expect(urls).toContain('https://game.example/light/radiance.bin');
		expect(urls).toContain('https://game.example/light/direction.bin');
		// The total is the length of every response, so the parts count into it.
		const expected = (answers['https://game.example/light/light-map.json'] as string).length;
		const last = events.at(-1);
		expect(last?.[1]).toBe(expected + 12 + 3);
		expect(last?.[0]).toBe(expected + 12 + 3);
	});

	test('keeps an 8-bit light map with a scale as sRGB bytes, and gives the texture its scale', async () => {
		serve({
			'https://game.example/light/scaled.json': fixture('light-map').replace(
				'"scale": 1',
				'"scale": 2',
			),
			'https://game.example/light/radiance.bin': bytesOf('radiance.bin'),
			'https://game.example/light/direction.bin': bytesOf('direction.bin'),
		});
		const { textures, dataLevels } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/scaled.json');
		// The scale applies where materials sample the map, so the texture keeps the file's sRGB
		// bytes in both levels, as a map at scale 1 does.
		expect(map.scale).toBe(2);
		expect(map.texture.bakeScale).toBe(2);
		const texture = dataLevels[0];
		if (!texture) throw new Error('the light map made no texture');
		expect(texture).toMatchObject({
			width: 2,
			height: 2,
			levels: 2,
			format: 'rgba8unorm',
			colorSpace: 'srgb',
		});
		expect(Array.from(texture.texels.subarray(0, 16))).toEqual([
			255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
		]);
		expect(Array.from(texture.texels.subarray(16))).toEqual([188, 255, 188, 255]);
	});

	test('keeps an 8-bit light map without a direction as sRGB bytes at any scale', async () => {
		serve({
			'https://game.example/light/plain.json': fixture('light-map')
				.replace('"scale": 1', '"scale": 0.261')
				.replace(/,\s*"directionFile": "[^"]*"/, ''),
			'https://game.example/light/radiance.bin': bytesOf('radiance.bin'),
		});
		const { textures, datas } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/plain.json');
		expect(map.directionTexture).toBeUndefined();
		expect(map.texture.bakeScale).toBe(0.261);
		expect(datas).toHaveLength(1);
		expect(datas[0]).toMatchObject({ colorSpace: 'srgb', sourceFormat: 'rgb8' });
		expect(datas[0]?.format).toBeUndefined();
	});

	test('scales an rgba16float light map’s half floats, and leaves the texture unscaled', async () => {
		// Red at 1 and green at 0.5, in half floats.
		const halves = new Uint16Array([0x3c00, 0x3800, 0, 0x3c00]);
		serve({
			'https://game.example/light/hdr.json': `{
  "format": "null3d.baked-light",
  "version": 2,
  "kind": "light-map",
  "width": 1,
  "height": 1,
  "encoding": "rgba16float",
  "scale": 2,
  "radianceFile": "hdr.bin"
}
`,
			'https://game.example/light/hdr.bin': new Uint8Array(halves.buffer),
		});
		const { textures, datas } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/hdr.json');
		expect(map.scale).toBe(2);
		expect(map.texture.bakeScale).toBeUndefined();
		expect(Array.from(datas[0]?.data as Uint16Array)).toEqual([0x4000, 0x3c00, 0, 0x3c00]);
	});

	test('a 4096 x 4096 8-bit light map with a scale and a direction takes 80 MiB', async () => {
		// A load takes the bytes that the memory sum gives at its size, so a small map shows the sum
		// true without the decode and checks of 16 million texels, which take seconds under load.
		const side = 64;
		const level = side / 2;
		serve({
			'https://game.example/light/large.json': `{
  "format": "null3d.baked-light",
  "version": 2,
  "kind": "light-map",
  "width": ${side},
  "height": ${side},
  "encoding": "rgb8",
  "scale": 0.261,
  "directionWidth": ${level},
  "directionHeight": ${level},
  "radianceFile": "large.bin",
  "directionFile": "large-direction.bin"
}
`,
			'https://game.example/light/large.bin': new Uint8Array(side * side * 3).fill(128),
			'https://game.example/light/large-direction.bin': unitDirections(level * level),
		});
		const { textures } = stubbedTextures(side);
		const map = await new Assets(textures, PAGE).loadLightMap('/light/large.json');
		const sum = (width: number) =>
			lightMapMemory({
				width,
				height: width,
				encoding: 'rgb8',
				direction: true,
				directionWidth: width / 2,
				directionHeight: width / 2,
			}).gpuBytes;
		// Four bytes a texel at full size and at half size.
		expect([map.texture.format, map.texture.colorSpace]).toEqual(['rgba8unorm', 'srgb']);
		expect(map.texture.bytes).toBe(side * side * 5);
		expect(map.texture.decodedBytes).toBe(map.texture.bytes);
		expect(sum(side)).toBe(map.texture.bytes);
		// At 4096 x 4096 and 2048 x 2048: 64 MiB and 16 MiB.
		expect(sum(4096) / (1024 * 1024)).toBe(80);
		expect(map.texture.bakeScale).toBe(0.261);
		expect(map.directionTexture).toBe(map.texture);
	});

	test('the memory estimate gives the GPU bytes of the textures that the load makes', async () => {
		const shapes = [
			[5, 3],
			[1, 1],
			[1, 4],
		] as const;
		for (const [width, height] of shapes)
			for (const encoding of ['rgb8', 'rgba16float'] as const)
				for (const direction of [false, true]) {
					const name = `${width}x${height}-${encoding}-${direction}`;
					const texel = encoding === 'rgb8' ? 3 : 8;
					serve({
						[`https://game.example/light/${name}.json`]: lightMapJson(width, height, encoding, {
							direction,
						}),
						'https://game.example/light/radiance.bin': new Uint8Array(width * height * texel).fill(
							60,
						),
						'https://game.example/light/direction.bin': unitDirections(width * height),
					});
					const { textures } = stubbedTextures(8);
					const map = await new Assets(textures, PAGE).loadLightMap(`/light/${name}.json`, {
						padding: 0,
					});
					const made =
						map.texture.bytes +
						(map.directionTexture && map.directionTexture !== map.texture
							? map.directionTexture.bytes
							: 0);
					const estimate = lightMapMemory({ width, height, encoding, direction, padding: 0 });
					expect([name, estimate.gpuBytes]).toEqual([name, made]);
					// The engine's public texture figures agree, level by level.
					const format = encoding === 'rgb8' ? 'rgba8unorm' : 'rgba16float';
					const [levelWidth, levelHeight] = directionLevelSize(width, height);
					expect(estimate.radianceLevelBytes).toBe(textureBytes(format, width, height, 1, 1));
					if (direction)
						expect(estimate.radianceLevelBytes + estimate.directionLevelBytes).toBe(
							width > 1 || height > 1
								? textureBytes(format, width, height, 1, 2)
								: textureBytes(format, width, height, 1, 1) +
										textureBytes(format, levelWidth, levelHeight, 1, 1),
						);
				}
	});

	test('W1445 measures the map against the texture memory budget that the textures report', async () => {
		serve({
			'https://game.example/light/budget.json': lightMapJson(8, 8, 'rgb8', { direction: true }),
			'https://game.example/light/radiance.bin': new Uint8Array(8 * 8 * 3).fill(60),
			'https://game.example/light/direction.bin': unitDirections(8 * 8),
		});
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			// Four bytes a texel at 8 x 8 and at 4 x 4: 256 and 64 bytes.
			const over = await new Assets(
				stubbedTextures(8, 300).textures,
				PAGE,
				roomFor(-1),
			).loadLightMap('/light/budget.json');
			expect(over.texture.bytes).toBe(320);
			expect(over.warnings.map((warning) => warning.code)).toEqual(['W1445']);
			expect(over.warnings[0]?.message).toContain(
				'its levels take 320 bytes of GPU memory, past the texture memory budget of 300 bytes, which drops no level of a light map',
			);
			// A budget that holds the map, and an engine memory without a maximum, raise nothing.
			for (const budget of [320, 0]) {
				const fits = await new Assets(
					stubbedTextures(8, budget).textures,
					PAGE,
					roomFor(-1),
				).loadLightMap('/light/budget.json');
				expect(fits.warnings).toEqual([]);
			}
		} finally {
			warn.mockRestore();
		}
	});

	test('W1445 weighs the textures that the budget cannot shrink against it, until each is destroyed', async () => {
		serve({
			'https://game.example/light/budget.json': lightMapJson(8, 8, 'rgb8', { direction: true }),
			'https://game.example/light/plain.json': lightMapJson(8, 8, 'rgb8'),
			'https://game.example/light/radiance.bin': new Uint8Array(8 * 8 * 3).fill(60),
			'https://game.example/light/direction.bin': unitDirections(8 * 8),
			'https://game.example/elsewhere/budget.json': lightMapJson(8, 8, 'rgb8', { direction: true }),
		});
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			// A directional map takes 320 bytes and a plain one 256, so two pass a budget of 500
			// that each fits alone.
			const { textures } = stubbedTextures(8, 500);
			const assets = new Assets(textures, PAGE, roomFor(-1));
			const first = await assets.loadLightMap('/light/budget.json');
			expect(first.warnings).toEqual([]);
			const second = await assets.loadLightMap('/light/budget.json');
			expect(second.warnings.map((warning) => warning.code)).toEqual(['W1445']);
			expect(second.warnings[0]?.message).toContain(
				'its levels take 320 bytes of GPU memory, and the textures that the engine holds, at the fewest levels that the budget can leave them, and the light maps that it is loading take 320 bytes more, 640 bytes in all, past the texture memory budget of 500 bytes',
			);
			// A destroyed map gives its bytes back, and a map without a direction counts as one.
			first.texture.destroy();
			second.texture.destroy();
			const plain = await assets.loadLightMap('/light/plain.json');
			expect(plain.directionTexture).toBeUndefined();
			expect(plain.warnings).toEqual([]);
			const beside = await assets.loadLightMap('/light/budget.json');
			expect(beside.warnings[0]?.message).toContain('take 256 bytes more, 576 bytes in all');
			plain.texture.destroy();
			beside.texture.destroy();
			// So does a texture that the page makes from data, which the budget never shrinks.
			const data = textures.fromData({ width: 8, height: 8, data: new Uint8Array(8 * 8 * 4) });
			const after = await assets.loadLightMap('/light/budget.json');
			expect(after.warnings[0]?.message).toContain('take 256 bytes more, 576 bytes in all');
			data.destroy();
			after.texture.destroy();
			const third = await assets.loadLightMap('/light/budget.json');
			expect(third.warnings).toEqual([]);
			third.texture.destroy();
			// A load in progress counts too, so of two loads at once only the later warns.
			const together = await Promise.all([
				assets.loadLightMap('/light/budget.json'),
				assets.loadLightMap('/light/budget.json'),
			]);
			expect(together.map((map) => map.warnings.length)).toEqual([0, 1]);
			for (const map of together) map.texture.destroy();
			// A load whose payload is missing fails after its metadata, and gives its bytes back.
			await expect(assets.loadLightMap('/elsewhere/budget.json')).rejects.toThrow();
			expect((await assets.loadLightMap('/light/budget.json')).warnings).toEqual([]);
		} finally {
			warn.mockRestore();
		}
	});

	test('W1445 counts the levels of the loads in flight, so only the load past the room warns', async () => {
		const answers: Answers = {};
		for (const name of ['a', 'b', 'c'])
			answers[`https://game.example/light/${name}.json`] = fixture('light-map');
		serve(answers);
		const { textures } = fakeTextures();
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			// Each map's levels take 20 bytes, and the engine memory has room for 50.
			const assets = new Assets(textures, PAGE, roomFor(50));
			const loads = await Promise.allSettled(
				['a', 'b', 'c'].map((name) => assets.loadLightMap(`/light/${name}.json`)),
			);
			// The payloads are missing, so each load fails after its metadata's warnings.
			expect(loads.map((load) => load.status)).toEqual(['rejected', 'rejected', 'rejected']);
			const printed = warn.mock.calls.map((call) => String(call[0]));
			expect(printed).toHaveLength(1);
			expect(printed[0]).toContain(
				'its two levels need 20 bytes of engine memory, and other light-map loads hold 40 bytes more until their uploads end, 60 bytes in all, past the 50 bytes that the memory has left under its maximum',
			);
			expect(printed[0]).toContain('https://game.example/light/c.json');
		} finally {
			warn.mockRestore();
		}
	});

	test('loads an rgba16float light map as a linear texture of half floats', async () => {
		const halves = new Uint16Array([0x3c00, 0x3800, 0x3400, 0x3c00]);
		serve({
			'https://game.example/light/hdr.json': `{
  "format": "null3d.baked-light",
  "version": 2,
  "kind": "light-map",
  "width": 1,
  "height": 1,
  "encoding": "rgba16float",
  "scale": 1,
  "radianceFile": "hdr.bin"
}
`,
			'https://game.example/light/hdr.bin': new Uint8Array(halves.buffer),
		});
		const { textures, datas } = fakeTextures();
		const map = await new Assets(textures, PAGE).loadLightMap('/light/hdr.json');
		expect([map.width, map.height]).toEqual([1, 1]);
		expect(datas[0]).toMatchObject({ width: 1, height: 1, format: 'rgba16float' });
		expect(datas[0]?.colorSpace).toBe('linear');
		// The half-float path keeps the file's row order.
		expect(datas[0]?.flipY).not.toBe(true);
		const data = datas[0]?.data;
		if (!data) throw new Error('the light map made no texture');
		expect((data as Uint16Array).length).toBe(4);
		expect(map.direction).toBeUndefined();
		expect(map.directionTexture).toBeUndefined();
		// A light map without a direction makes one texture, so a plain map costs half as much.
		expect(datas).toHaveLength(1);
	});

	test('refuses a broken file with E1434, and names the fault', async () => {
		serve({
			'https://game.example/light/version.json':
				'{"format":"null3d.baked-light","version":2,"kind":"probe-grid"}',
			'https://game.example/light/count.json':
				'{"format":"null3d.baked-light","version":1,"kind":"probe-grid","origin":[0,0,0],"spacing":[1,1,1],"counts":[2,2,2],"coefficients":"AAAA"}',
			'https://game.example/light/cut.json': fixture('light-map').slice(0, 60),
		});
		const assets = new Assets(fakeTextures().textures, PAGE);
		expect(await codeOf(assets.loadLightProbeGrid('/light/version.json'))).toBe(
			'E1434: assets.loadLightProbeGrid() could not read https://game.example/light/version.json: its version is 2, and a probe grid takes version 1.',
		);
		expect(await codeOf(assets.loadLightProbeGrid('/light/count.json'))).toBe(
			'E1434: assets.loadLightProbeGrid() could not read https://game.example/light/count.json: its coefficients hold 3 bytes, not a whole number of 4-byte floats.',
		);
		expect(await codeOf(assets.loadLightMap('/light/cut.json'))).toBe(
			'E1434: assets.loadLightMap() could not read https://game.example/light/cut.json: its text stops before its JSON is complete, so the file is cut short.',
		);
	});

	test('refuses a file of the other kind, and names both kinds', async () => {
		serve({ 'https://game.example/light/light-map.json': fixture('light-map') });
		const assets = new Assets(fakeTextures().textures, PAGE);
		expect(await codeOf(assets.loadLightProbeGrid('/light/light-map.json'))).toBe(
			'E1434: assets.loadLightProbeGrid() could not read https://game.example/light/light-map.json: its kind is "light-map", and this call reads a "probe-grid" file.',
		);
	});

	test('writes the same file that the fixture holds', async () => {
		const coefficients = new Float32Array(96);
		for (let at = 0; at < coefficients.length; at++) coefficients[at] = at * 0.125;
		const grid = new LightProbeGridData(
			new Float32Array([0, 1, 0]),
			new Float32Array([1, 1, 1]),
			[2, 2, 2],
			coefficients,
			new Float32Array(8).fill(1),
			new Float32Array(8),
		);
		const bytes = await new Assets(fakeTextures().textures, PAGE).lightProbeGridFile(grid);
		expect(new TextDecoder().decode(bytes)).toBe(fixture('probe-grid'));
	});

	test('refuses to write a grid whose coefficients do not match its counts', async () => {
		const grid = new LightProbeGridData(
			new Float32Array([0, 0, 0]),
			new Float32Array([1, 1, 1]),
			[2, 2, 2],
			new Float32Array(3),
			new Float32Array(8),
			new Float32Array(8),
		);
		const assets = new Assets(fakeTextures().textures, PAGE);
		expect(await codeOf(assets.lightProbeGridFile(grid))).toBe(
			'E1108: assets.lightProbeGridFile() got a grid whose coefficients hold 3 numbers, and 8 probes of 12 need 96.',
		);
	});
});
