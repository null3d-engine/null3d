// The glTF loader's texture step, its materials' textures and its levels, with a fake engine: a
// load makes its textures in the file's order whatever order its images decode in, a load whose
// textures fail part way frees what it made, a caught failure still settles the progress, a
// material gives the textures it samples by slot, a level whose primitive names its base's
// accessors shares the base's vertices, and a file's error fades unless the tool's coverage comes
// beside it.

import { expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leafCrown } from '../../../../tests/lib/level-meshes.ts';
import { CARD_BAND, CARD_FLOOR, CARD_MARGIN, planCards } from '../../levels/cards.js';
import { EngineError } from '../errors/engine-error';
import { TEXTURE_OPTION_MAX_ANISOTROPY, TEXTURE_STAT_MAX_SIZE } from '../generated/core';
import { presetValue, type QualitySettings } from '../quality/presets';
import type { CoreGlue } from '../shared/core';
import type { CacheStore } from './derived-cache';
import { withCallValues } from './fake-call-values';
import {
	FileMaterials,
	fileLevelMeasure,
	type GltfContext,
	gltfRequest,
	loadGltf,
	makeTextures,
	readStage,
	readStageBand,
	reportLightMapUvs,
	setFileLevels,
	sharesVertices,
} from './gltf';
import {
	type GltfData,
	type MeshData,
	type PrimitiveData,
	parseGltf,
	readContainer,
	type TextureUse,
	type VertexData,
} from './gltf-parse';
import { readKtx2Header, transcodedBytes } from './ktx2-file';
import { CoreMemory } from './memory';
import type { PrefabMaterialValues } from './prefab';
import { ResidencyGroups, TextureLoad } from './residency';
import type { Geometry, Material, MeshGeometry } from './resources';
import { TextureLoadProgress } from './texture-progress';
import { type Texture, TextureShare, Textures } from './textures';

const use = (image: number): TextureUse => ({
	image,
	colorSpace: 'srgb',
	uvSet: 0,
	wrap: ['repeat', 'repeat'],
	filter: 'linear',
	mipmaps: true,
});

/** A first view's load of a model that counts in `progress`. */
function loadOf(progress: TextureLoadProgress): TextureLoad {
	const groups = new ResidencyGroups();
	return new TextureLoad(
		groups,
		0,
		'first-view',
		progress,
		groups.scene,
		'assets.loadGltf',
		undefined,
		'/model.glb',
	);
}

test('a load refuses a decoded memory budget outside its range before it starts a worker', async () => {
	const context = {
		error: (code: string, message: string) => new EngineError(code as 'E1208', message),
	} as unknown as GltfContext;
	for (const cap of [32, 17_000, 1.5]) {
		await expect(
			loadGltf(context, new Blob([]), new URL('https://example.com/a.glb'), 'assets.loadGltf', {
				decodedMemoryMiB: cap,
			}),
		).rejects.toThrow('not a whole number of MiB from 64 to 16384');
	}
});

test('the default-store flag is true only for the engine store', () => {
	const store = (name: string): CacheStore => ({
		namespace: () => ({
			name,
			version: '1',
			get: async () => undefined,
			put: async () => {},
		}),
		clear: async () => {},
	});
	const textures = () => new Textures({} as CoreMemory, () => {}, { frame: 0, now: 0 }, 0);
	const allowed = (made: Textures) =>
		gltfRequest(
			{
				cache: made.usesDefaultCacheStore,
				extensionHandlers: [],
				checkRuns: () => false,
			} as unknown as GltfContext,
			new ArrayBuffer(0),
			new URL('https://example.com/model.glb'),
			{},
			1,
		).cache;

	const on = textures();
	on.setCacheStore(undefined);
	on.useDefaultCacheStore(store('engine'));
	expect(allowed(on)).toBe(true);

	const custom = textures();
	custom.setCacheStore(store('custom'));
	custom.useDefaultCacheStore(store('engine'));
	expect(allowed(custom)).toBe(false);

	// The page's ?derived-cache=off switch sets the store to false.
	const off = textures();
	off.setCacheStore(false);
	off.useDefaultCacheStore(store('engine'));
	expect(allowed(off)).toBe(false);

	const request = (cache?: boolean) =>
		gltfRequest(
			{ cache, extensionHandlers: [], checkRuns: () => false } as unknown as GltfContext,
			new ArrayBuffer(1),
			new URL('https://example.com/model.glb'),
			{},
			1,
		);
	expect(request(true).cache).toBe(true);
	expect(request(false).cache).toBe(false);
	expect(request(undefined).cache).toBe(false);
});

test("the worker checks a file's light map coordinates when the engine's rule runs the load's check", () => {
	const asked: string[] = [];
	const checkRuns = (mode: string) => {
		asked.push(mode);
		return mode === 'error';
	};
	const checked = (lightMapUvCheck?: 'warn' | 'error' | 'off') =>
		gltfRequest(
			{ cache: false, extensionHandlers: [], checkRuns } as unknown as GltfContext,
			new ArrayBuffer(1),
			new URL('https://example.com/model.glb'),
			{ lightMapUvCheck },
			1,
		).lightMapUv;
	expect(checked()).toBe(false);
	expect(checked('error')).toBe(true);
	expect(checked('off')).toBe(false);
	// A load without the option asks for the default mode.
	expect(asked).toEqual(['warn', 'error', 'off']);
});

test("a load makes its textures in the file's order, whatever order its images decode in", async () => {
	const made: string[] = [];
	// The images decode in the order opposite to the file's: the last one first.
	const decoded = [30, 20, 10];
	const context = {
		textures: {
			share: new TextureShare(),
			fromImage: (bitmap: { name: string }) => {
				made.push(bitmap.name);
				return { live: true, destroy: () => {} };
			},
		},
		download: async () => new Blob([new Uint8Array(16)]),
		decode: async (_blob: Blob, address: URL) => {
			const k = Number(address.pathname.slice(-5, -4));
			await new Promise((resolve) => setTimeout(resolve, decoded[k]));
			return { name: `image ${k}`, close: () => {} };
		},
		reloadsFrom: () => {},
		rewrite: (at: URL) => at,
	} as unknown as GltfContext;
	const data = {
		textures: [use(0), use(1), use(2)],
		images: [0, 1, 2].map((k) => ({ url: `https://example.com/image${k}.png` })),
	} as unknown as GltfData;
	await makeTextures(
		context,
		data,
		[],
		new URL('https://example.com/model.gltf'),
		'assets.loadGltf',
	);
	expect(made).toEqual(['image 0', 'image 1', 'image 2']);
});

test('counts each texture decode as its image finishes, before any texture is made', async () => {
	const made: string[] = [];
	const decodes: { resolved: number; made: number }[] = [];
	const uploads: string[] = [];
	let resolved = 0;
	// The images decode in the order opposite to the file's: the last one first.
	const decoded = [30, 20, 10];
	const context = {
		textures: {
			share: new TextureShare(),
			fromImage: (bitmap: { name: string }) => {
				made.push(bitmap.name);
				return { name: bitmap.name, live: true, destroy: () => {} };
			},
		},
		download: async () => new Blob([new Uint8Array(16)]),
		decode: async (_blob: Blob, address: URL) => {
			const k = Number(address.pathname.slice(-5, -4));
			await new Promise((resolve) => setTimeout(resolve, decoded[k]));
			resolved++;
			return { name: `image ${k}`, close: () => {} };
		},
		reloadsFrom: () => {},
		rewrite: (at: URL) => at,
		textureLoad: {
			expect: () => {},
			decodeFinished: () => decodes.push({ resolved, made: made.length }),
			trackUpload: (texture: { name: string }) => uploads.push(texture.name),
			decodedTexture: (texture: { name: string }) => {
				decodes.push({ resolved, made: made.length });
				uploads.push(texture.name);
			},
			failedTexture: () => {},
		},
	} as unknown as GltfContext;
	const data = {
		textures: [use(0), use(1), use(2)],
		images: [0, 1, 2].map((k) => ({ url: `https://example.com/image${k}.png` })),
	} as unknown as GltfData;
	await makeTextures(
		context,
		data,
		[],
		new URL('https://example.com/model.gltf'),
		'assets.loadGltf',
	);
	// The images decode in the order opposite to the file's, and each finish counts as it lands:
	// every call sees one more finished decode, and the creation loop has made no texture yet.
	expect(decodes).toEqual([
		{ resolved: 1, made: 0 },
		{ resolved: 2, made: 0 },
		{ resolved: 3, made: 0 },
	]);
	expect(uploads).toEqual(['image 0', 'image 1', 'image 2']);
});

test('a texture that fails destroys the textures made before it and closes the unused bitmaps', async () => {
	const destroyed: number[] = [];
	const closed: number[] = [];
	let made = 0;
	const context = {
		textures: {
			share: new TextureShare(),
			fromImage: (bitmap: { id: number }) => {
				if (bitmap.id === 2) throw new Error('E1208: the image is too large');
				const id = ++made;
				return { id, live: true, destroy: () => destroyed.push(id) };
			},
		},
	} as unknown as GltfContext;
	const bitmaps = [1, 2, 3].map((id) => ({ id, close: () => closed.push(id) }));
	const data = { textures: [use(0), use(1), use(2)], images: [{}, {}, {}] } as unknown as GltfData;
	const loading = makeTextures(
		context,
		data,
		bitmaps as unknown as ImageBitmap[],
		new URL('https://example.com/model.glb'),
		'assets.loadGltf',
	);
	await expect(loading).rejects.toThrow('E1208');
	// The textures are made in the file's order, so the failure stops before the third.
	expect(destroyed).toEqual([1]);
	expect(closed.sort()).toEqual([2, 3]);
});

test('a caught download failure still settles the progress', async () => {
	const reports: { phase: string; done: number; total: number }[] = [];
	const progress = new TextureLoadProgress((phase, done, total) =>
		reports.push({ phase, done, total }),
	);
	progress.begin();
	const load = loadOf(progress);
	const context = {
		textures: {
			share: new TextureShare(),
			fromImage: () => ({ live: true, uploaded: true, destroy: () => {} }),
		},
		download: async (address: URL) => {
			if (address.pathname.includes('bad')) throw new Error('E1411: the file did not download');
			return new Blob([new Uint8Array(16)]);
		},
		decode: async (_blob: Blob, address: URL) => ({ name: address.pathname, close: () => {} }),
		reloadsFrom: () => {},
		rewrite: (at: URL) => at,
		textureLoad: load,
	} as unknown as GltfContext;
	const data = {
		textures: [use(0), use(1), use(2)],
		images: [
			{ url: 'https://example.com/first.png' },
			{ url: 'https://example.com/bad.png' },
			{ url: 'https://example.com/last.png' },
		],
	} as unknown as GltfData;
	await expect(
		makeTextures(context, data, [], new URL('https://example.com/model.gltf'), 'assets.loadGltf'),
	).rejects.toThrow('E1411');
	// The loader ends its load whether the model loaded or not.
	load.end();
	progress.end();
	progress.poll();
	// The sketch caught the failure and carried on, so the resident gate must still open.
	expect(progress.settled).toBe(true);
	// No texture was made, so the upload stage never started.
	const upload = reports.filter((report) => report.phase === 'upload').at(-1);
	expect(upload).toBeUndefined();
	const decode = reports.filter((report) => report.phase === 'decode').at(-1);
	expect(decode).toMatchObject({ done: 3, total: 3 });
});

test('a caught texture failure still settles the progress', async () => {
	const reports: { phase: string; done: number; total: number }[] = [];
	const progress = new TextureLoadProgress((phase, done, total) =>
		reports.push({ phase, done, total }),
	);
	progress.begin();
	const load = loadOf(progress);
	let made = 0;
	const context = {
		textures: {
			share: new TextureShare(),
			fromImage: () => {
				if (++made === 2) throw new Error('E1208: the image is too large');
				return { live: true, uploaded: true, destroy: () => {} };
			},
		},
		download: async () => new Blob([new Uint8Array(16)]),
		decode: async (_blob: Blob, address: URL) => ({ name: address.pathname, close: () => {} }),
		reloadsFrom: () => {},
		rewrite: (at: URL) => at,
		textureLoad: load,
	} as unknown as GltfContext;
	const data = {
		textures: [use(0), use(1), use(2)],
		images: [
			{ url: 'https://example.com/a.png' },
			{ url: 'https://example.com/b.png' },
			{ url: 'https://example.com/c.png' },
		],
	} as unknown as GltfData;
	await expect(
		makeTextures(context, data, [], new URL('https://example.com/model.gltf'), 'assets.loadGltf'),
	).rejects.toThrow('E1208');
	// The loader ends its load whether the model loaded or not.
	load.end();
	progress.end();
	progress.poll();
	// The sketch caught the failure and carried on, so the resident gate must still open.
	expect(progress.settled).toBe(true);
	// The decoded textures that the failed model never made count as done, so the bars fill.
	const upload = reports.filter((report) => report.phase === 'upload').at(-1);
	expect(upload).toMatchObject({ done: 3, total: 3 });
	const decode = reports.filter((report) => report.phase === 'decode').at(-1);
	expect(decode).toMatchObject({ done: 3, total: 3 });
});

test('labels each glTF texture by its file or its place in the model', async () => {
	const calls: string[] = [];
	const context = {
		textures: {
			share: new TextureShare(),
			fromImage: () => ({ live: true, uploaded: true, decodedBytes: 64, destroy: () => {} }),
		},
		download: async () => new Blob([new Uint8Array(16)]),
		decode: async (_blob: Blob, address: URL) => ({ name: address.pathname, close: () => {} }),
		reloadsFrom: () => {},
		rewrite: (at: URL) => at,
		textureLoad: {
			expect: (address: string) => calls.push(`expect ${address}`),
			decodeFinished: (address: string) => calls.push(`decode ${address}`),
			trackUpload: (_texture: unknown, address: string) => calls.push(`upload ${address}`),
			failedTexture: (address: string) => calls.push(`fail ${address}`),
		},
	} as unknown as GltfContext;
	const data = {
		textures: [use(0), use(1), use(2)],
		images: [
			{ url: 'https://example.com/images/a.png' },
			{ url: 'https://example.com/shared/b.png' },
			{},
		],
	} as unknown as GltfData;
	const bitmaps = [0, 1, 2].map(() => ({ close: () => {} })) as unknown as ImageBitmap[];
	await makeTextures(
		context,
		data,
		bitmaps,
		new URL('https://example.com/models/model.gltf'),
		'assets.loadGltf',
	);
	const expected = [
		'https://example.com/images/a.png',
		'https://example.com/shared/b.png',
		'<gltf> image 2',
	];
	expect(calls.filter((call) => call.startsWith('expect '))).toEqual(
		expected.map((address) => `expect ${address}`),
	);
	expect(calls.filter((call) => call.startsWith('decode ')).sort()).toEqual(
		expected.map((address) => `decode ${address}`).sort(),
	);
	expect(calls.filter((call) => call.startsWith('upload '))).toEqual(
		expected.map((address) => `upload ${address}`),
	);
});

/**
 * A fake engine whose textures count what the share makes and frees. With decodes held, each
 * decode waits until the test settles it with `settle`.
 */
function sharingContext({ holdDecodes = false } = {}) {
	const made: { name: string; live: boolean }[] = [];
	const downloads: string[] = [];
	const freed: string[] = [];
	const share = new TextureShare();
	/** Holds every download of a file named `gate` until `open` runs. */
	let open: () => void = () => {};
	const gate = new Promise<void>((done) => {
		open = done;
	});
	/** The held decodes of each file path, oldest first. */
	const held = new Map<string, ((ok: boolean) => void)[]>();
	/** Settles the oldest held decode of a file once it starts, as a success or a failure. */
	const settle = async (path: string, ok: boolean) => {
		for (let k = 0; k < 50 && !held.get(path)?.length; k++) await Promise.resolve();
		held.get(path)?.shift()?.(ok);
	};
	const context = {
		textures: {
			share,
			fromImage: (bitmap: { name: string }, options: { colorSpace: string }) => {
				if (bitmap.name.includes('broken')) throw new Error('E1208: the image is too large');
				const texture = {
					name: `${bitmap.name} ${options.colorSpace}`,
					live: true,
					destroy() {
						texture.live = false;
						freed.push(texture.name);
						share.forget(texture as unknown as Texture);
					},
				};
				made.push(texture);
				return texture;
			},
			// A progressive image takes the smaller copy that `reduceImage` made, with the levels
			// that it holds back.
			fromImageProgressive: (
				image: { name: string },
				reduced: { name: string },
				held: number,
				options: { colorSpace: string },
			) => {
				const texture = {
					name: `${image.name} progressive ${held} ${options.colorSpace}`,
					live: true,
					destroy() {
						texture.live = false;
						freed.push(texture.name);
						share.forget(texture as unknown as Texture);
					},
				};
				made.push(texture);
				return texture;
			},
		},
		reduceImage: async (bitmap: { name: string }, held: number) => ({
			held,
			reduced: { name: `${bitmap.name} reduced`, close: () => {} },
		}),
		download: async (address: URL) => {
			if (address.pathname.includes('refused')) throw new Error('E1416: the rewrite refused it');
			if (address.pathname.includes('gate')) await gate;
			downloads.push(address.pathname);
			return new Blob([new Uint8Array(16)]);
		},
		decode: async (_blob: Blob, address: URL) => {
			const bitmap = { name: address.pathname, close: () => {} };
			if (!holdDecodes) {
				await new Promise((resolve) => setTimeout(resolve, 5));
				return bitmap;
			}
			return new Promise((resolve, reject) => {
				const list = held.get(address.pathname) ?? [];
				list.push((ok) => (ok ? resolve(bitmap) : reject(new Error('E1412: the image is broken'))));
				held.set(address.pathname, list);
			});
		},
		reloadsFrom: () => {},
		rewrite: (at: URL) => at,
	} as unknown as GltfContext;
	/**
	 * Loads a model whose texture uses read the given image files, as `makeTextures` does, with the
	 * load's own address rewrite when one is given.
	 */
	const load = (
		urls: string[],
		uses = urls.map((_, k) => use(k)),
		bitmaps: ImageBitmap[] = [],
		rewrite?: (at: URL) => URL,
		more: Partial<GltfContext> = {},
		progressive?: Parameters<typeof makeTextures>[5],
	) =>
		makeTextures(
			rewrite
				? {
						...context,
						...more,
						rewrite,
						download: (at: URL, call: string) => context.download(rewrite(at), call),
					}
				: { ...context, ...more },
			{
				textures: uses,
				images: urls.map((url) => (url ? { url: `https://example.com/${url}` } : {})),
			} as unknown as GltfData,
			bitmaps,
			new URL('https://example.com/model.gltf'),
			'assets.loadGltf',
			progressive,
		);
	return { share, made, downloads, freed, load, open, settle };
}

test('models that name one image file share one texture, which frees with the last of them', async () => {
	const { share, made, downloads, freed, load } = sharingContext();
	// Three levels load at once, each naming the one atlas; the third also names a map of its own.
	const [a, b, c] = await Promise.all([
		load(['atlas.ktx2']),
		load(['atlas.ktx2']),
		load(['atlas.ktx2', 'own.png']),
	]);
	expect(made.map((t) => t.name)).toEqual(['/atlas.ktx2 srgb', '/own.png srgb']);
	expect(downloads.filter((d) => d === '/atlas.ktx2')).toHaveLength(1);
	expect(a![0]).toBe(made[0] as unknown as Texture);
	expect(b![0]).toBe(made[0] as unknown as Texture);
	expect(c![0]).toBe(made[0] as unknown as Texture);
	share.release(a![0]!);
	share.release(b![0]!);
	expect(freed).toEqual([]);
	share.release(c![1]!);
	expect(freed).toEqual(['/own.png srgb']);
	share.release(c![0]!);
	expect(freed).toEqual(['/own.png srgb', '/atlas.ktx2 srgb']);
	// The key is free again: the next load makes the texture anew.
	const [again] = await load(['atlas.ktx2']);
	expect(again).not.toBe(made[0] as unknown as Texture);
	expect(made).toHaveLength(3);
});

test('a progressive glTF image takes a reduced copy with the levels it holds back', async () => {
	const { made, load } = sharingContext();
	const [texture] = (await load(
		['atlas.png'],
		undefined,
		[],
		undefined,
		{},
		{ progressive: true, holdBackLevels: 2 },
	)) as Texture[];
	expect(made.map((t) => t.name)).toEqual(['/atlas.png progressive 2 srgb']);
	expect(texture).toBeDefined();
});

test('a glTF load’s priority reaches each texture that it tracks', async () => {
	const { load } = sharingContext();
	const groups = new ResidencyGroups();
	const priorities: [unknown, number][] = [];
	groups.textures = {
		setGroup: () => {},
		joinGroup: () => {},
		setPriority: (texture, priority) => priorities.push([texture, priority]),
		get waitingGroups() {
			return 0;
		},
		get waitingFullGroups() {
			return 0;
		},
	};
	await load(['atlas.png'], undefined, [], undefined, {
		textureLoad: groups.begin('detail', 'assets.loadGltf', 9),
	});
	expect(priorities.map(([, priority]) => priority)).toEqual([9]);
});

test('a first view’s model that waits for a later group’s shared image hurries its file, joins the texture to the first view and keeps it there after it lets go', async () => {
	const { share, made, load } = sharingContext();
	const groups = new ResidencyGroups();
	const residency = new Map<unknown, number>();
	groups.textures = {
		setGroup: (texture, id) => residency.set(texture, id),
		joinGroup: (texture, id) => {
			if (id < (residency.get(texture) ?? 0)) residency.set(texture, id);
		},
		setPriority: () => {},
		waitingGroups: 0,
		waitingFullGroups: 0,
	};
	const hurried: string[] = [];
	const hurry = (at: URL) => hurried.push(at.pathname);
	// The later group's model claims the atlas first, and the first view's model waits for it.
	const later = load(['atlas.png'], undefined, [], undefined, {
		textureLoad: groups.begin('detail', 'assets.loadGltf'),
		hurry,
	});
	const first = load(['atlas.png', 'own.png'], undefined, [], undefined, {
		textureLoad: groups.begin(undefined, 'assets.loadGltf'),
		hurry,
	});
	expect(hurried).toEqual(['/atlas.png']);
	const [[atlas], [shared, own]] = (await Promise.all([later, first])) as [Texture[], Texture[]];
	expect(shared).toBe(atlas);
	expect(made.map((t) => t.name)).toEqual(['/atlas.png srgb', '/own.png srgb']);
	expect([residency.get(atlas), residency.get(own)]).toEqual([0, 0]);
	// The first view's model lets go. The atlas stays in the first view's group: it uploads first,
	// so the first view waits for no texture behind the later group's.
	share.release(shared!);
	expect(made[0]!.live).toBe(true);
	expect(residency.get(atlas)).toBe(0);
	// A later group's model that waits for a first view's texture hurries nothing.
	await load(['atlas.png'], undefined, [], undefined, {
		textureLoad: groups.begin('detail', 'assets.loadGltf'),
		hurry,
	});
	expect(hurried).toEqual(['/atlas.png']);
});

test('a file that a load reads with other options, and an image that a file holds, make their own textures', async () => {
	const { made, load } = sharingContext();
	const linear: TextureUse = { ...use(0), colorSpace: 'linear' };
	await load(['atlas.png']);
	await load(['atlas.png'], [linear]);
	const held = { name: 'held', close: () => {} } as unknown as ImageBitmap;
	await load([''], [use(0)], [held]);
	await load([''], [use(0)], [held]);
	expect(made.map((t) => t.name)).toEqual([
		'/atlas.png srgb',
		'/atlas.png linear',
		'held srgb',
		'held srgb',
	]);
	expect(made[2]).not.toBe(made[3]);
});

test('a load that waits for a shared texture whose maker fails makes its own, and a failed load gives back what it took', async () => {
	const { made, freed, load } = sharingContext();
	// The first load claims the atlas and then fails on its broken map, before it makes the atlas.
	const first = load(['broken.png', 'atlas.png']);
	const second = load(['atlas.png']);
	await expect(first).rejects.toThrow('E1208');
	const [own] = (await second) as Texture[];
	expect(made.map((t) => t.name)).toEqual(['/atlas.png srgb']);
	expect(own).toBe(made[0] as unknown as Texture);
	// The waiting load shares the atlas that it made. A load that takes it and then fails gives
	// back its hold, and the atlas stays.
	await expect(load(['atlas.png', 'broken.png'])).rejects.toThrow('E1208');
	expect(made).toHaveLength(1);
	expect(freed).toEqual([]);
	expect(made[0]!.live).toBe(true);
});

test('a load that waits for a shared texture does not wait for the other files of the load that makes it', async () => {
	const { made, load, open } = sharingContext();
	// The first load's other file stalls. The second load gets the atlas as soon as it is ready.
	const first = load(['gate.png', 'atlas.png']);
	const [atlas] = (await load(['atlas.png'])) as Texture[];
	expect(made.map((t) => t.name)).toEqual(['/atlas.png srgb']);
	open();
	const textures = (await first) as Texture[];
	expect(textures[1]).toBe(atlas);
	expect(made.map((t) => t.name)).toEqual(['/atlas.png srgb', '/gate.png srgb']);
});

test('a load that starts waiting once the shared image is ready gets it without the stalled file', async () => {
	const { made, load, open } = sharingContext();
	const first = load(['gate.png', 'atlas.png']);
	await new Promise((resolve) => setTimeout(resolve, 30));
	expect(made).toEqual([]);
	const [atlas] = (await load(['atlas.png'])) as Texture[];
	expect(atlas).toBe(made[0] as unknown as Texture);
	open();
	expect(((await first) as Texture[])[1]).toBe(atlas);
});

test("a load that starts waiting just as the shared texture's maker fails leaves no texture behind", async () => {
	// The waiting load claims the atlas a varying number of microtasks after the maker's other
	// file fails, so that some claim lands while the maker's early make of the atlas is queued.
	for (let hops = 0; hops < 25; hops++) {
		const { share, made, load, settle } = sharingContext({ holdDecodes: true });
		const first = load(['atlas.png', 'hero.png']);
		await settle('/atlas.png', true);
		let second: Promise<(Texture | undefined)[]> | undefined;
		const later = (n: number): void => {
			if (n === 0) second = load(['atlas.png']);
			else queueMicrotask(() => later(n - 1));
		};
		await settle('/hero.png', false);
		later(hops);
		await expect(first).rejects.toThrow('E1412');
		for (let k = 0; k < 60 && !second; k++) await Promise.resolve();
		// The waiting load decodes its own atlas when the maker gave it nothing.
		await settle('/atlas.png', true);
		for (const texture of await second!) if (texture) share.release(texture);
		const live = made.filter((t) => t.live).map((t) => t.name);
		expect({ hops, live }).toEqual({ hops, live: [] });
	}
});

test('a load that no other load waits for makes its textures in the file order', async () => {
	const { made, load, open } = sharingContext();
	const first = load(['gate.png', 'atlas.png']);
	await new Promise((resolve) => setTimeout(resolve, 30));
	open();
	await first;
	expect(made.map((t) => t.name)).toEqual(['/gate.png srgb', '/atlas.png srgb']);
});

test('a texture that a destroy freed leaves the share, and the next load makes it again', async () => {
	const { share, made, freed, load } = sharingContext();
	const [first] = (await load(['atlas.png'])) as Texture[];
	const [other] = (await load(['atlas.png'])) as Texture[];
	expect(other).toBe(first);
	// A sketch destroys the shared texture while two models hold it. The models' own destroys then
	// give back holds on a texture that is gone, which frees nothing again.
	first!.destroy();
	share.release(first!);
	share.release(other!);
	expect(freed).toEqual(['/atlas.png srgb']);
	const [second] = (await load(['atlas.png'])) as Texture[];
	expect(second).not.toBe(first);
	expect(made).toHaveLength(2);
});

test('loads share by the address that they download, after their address rewrites', async () => {
	const { made, downloads, load } = sharingContext();
	const to = (folder: string) => (at: URL) => new URL(`/${folder}${at.pathname}`, at);
	// One address that two loads rewrite to two places is two files, so each load makes its own.
	const [a] = (await load(['atlas.png'], undefined, [], to('red'))) as Texture[];
	const [b] = (await load(['atlas.png'], undefined, [], to('blue'))) as Texture[];
	expect(b).not.toBe(a);
	// Two addresses that rewrite to one place are one file, which the loads share.
	const [c] = (await load(['blue/atlas.png'])) as Texture[];
	expect(c).toBe(b);
	expect(made).toHaveLength(2);
	expect(downloads).toEqual(['/red/atlas.png', '/blue/atlas.png']);
});

test('an address that the rewrite refuses is not shared, and its failed load leaves no claim behind', async () => {
	const { made, load } = sharingContext();
	const refuse = (at: URL) => {
		if (at.pathname.includes('refused')) throw new Error('E1416: the rewrite refused it');
		return at;
	};
	await expect(load(['atlas.png', 'refused.png'], undefined, [], refuse)).rejects.toThrow('E1416');
	// The failed load claimed the atlas and gave the claim back, so this load makes it.
	const [atlas] = (await load(['atlas.png'])) as Texture[];
	expect(atlas).toBe(made[0] as unknown as Texture);
	expect(made).toHaveLength(1);
});

/** A KTX2 file of ETC1S data from the test page, 64 x 64 texels with a full mip chain. */
const KTX2_FILE = new Uint8Array(
	readFileSync(
		join(import.meta.dir, '../../../../tests/pages/assets/textures/quarters-etc1s.ktx2'),
	),
);

/**
 * The engine's own textures over a stand-in core, which records the codes that each texture asks
 * the core for: its size and layers, its format, whether the GPU makes its mip levels, its levels
 * of texels, its wraps and filters, and last its anisotropy. A texture's handle is its place in
 * that record, counted from 1. The cache of derived data answers each KTX2 file with texels of the
 * size that the file transcodes to on a device without compressed formats, so a KTX2 image takes
 * the KTX2 path without the transcoder.
 */
function engineTextures() {
	const memory = new WebAssembly.Memory({ initial: 4, maximum: 4 });
	const created: number[][] = [];
	const progressive: number[] = [];
	const settings: [number, number][] = [];
	const priorities: [number, number][] = [];
	let images = 0;
	const glue = {
		createTexture: (...codes: (number | boolean)[]) => created.push(codes.map(Number)),
		setTextureImage: () => ++images,
		setTextureData: () => 65_536,
		setTextureProgressive: (handle: number) => {
			progressive.push(handle);
			return 0;
		},
		setTextureOption: (option: number, value: number) => settings.push([option, value]),
		setTexturePriority: (handle: number, priority: number) => {
			priorities.push([handle, priority]);
			return 0;
		},
		textureStat: (field: number) => (field === TEXTURE_STAT_MAX_SIZE ? 4096 : 0),
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	};
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	const textures = new Textures(core, () => {}, { frame: 1, now: 0 }, 0);
	const { width, height, levels, layers } = readKtx2Header(KTX2_FILE);
	const texels = transcodedBytes('rgba8unorm', width, height, levels, layers);
	textures.setCacheStore({
		namespace: (name: string, version: string) => ({
			name,
			version,
			get: async () => new Uint8Array(texels),
			put: async () => {},
		}),
		clear: async () => {},
	});
	/** The codes that a texture asked the core for. */
	const codesOf = (texture: Texture | undefined) => created[(texture?.handle ?? 0) - 1] ?? [];
	/** The anisotropy that a texture asked the core for. */
	const anisotropyOf = (texture: Texture | undefined) => codesOf(texture).at(-1);
	/** The levels of texels that a texture asked the core for: 1 for an image, the file's for KTX2. */
	const levelsOf = (texture: Texture | undefined) => codesOf(texture)[5];
	return { textures, created, progressive, settings, priorities, anisotropyOf, levelsOf };
}

/**
 * The loader's context around `textures`. Each address downloads 16 bytes, which decode to a 4 x 4
 * image, or the KTX2 file when it ends in `.ktx2`.
 */
function engineContext(textures: Textures): GltfContext {
	const picture = () => ({ width: 4, height: 4, close: () => {} });
	return {
		textures,
		download: async (address: URL) =>
			new Blob([address.pathname.endsWith('.ktx2') ? KTX2_FILE : new Uint8Array(16)]),
		decode: async () => picture(),
		reduceImage: async (_image: ImageBitmap, held: number) => ({ held, reduced: picture() }),
		reloadsFrom: () => {},
		rewrite: (at: URL) => at,
		error: (code: string, message: string) => new EngineError(code as 'E1208', message),
	} as unknown as GltfContext;
}

/**
 * A model of four textures: an image file, a KTX2 file, an image that the file holds, which the
 * worker decoded, and KTX2 data that the file holds.
 */
function fourImages(): { data: GltfData; bitmaps: (ImageBitmap | undefined)[] } {
	const held = { width: 4, height: 4, close: () => {} } as unknown as ImageBitmap;
	return {
		data: {
			textures: [use(0), use(1), use(2), use(3)],
			images: [
				{ url: 'https://example.com/wall.png' },
				{ url: 'https://example.com/floor.ktx2' },
				{},
				{ bytes: KTX2_FILE },
			],
		} as unknown as GltfData,
		bitmaps: [undefined, undefined, held, undefined],
	};
}

const MODEL = new URL('https://example.com/model.gltf');

test("a glTF load's anisotropy reaches the texture of every image, and the preset's cap reaches the core", async () => {
	const { textures, settings, anisotropyOf, levelsOf } = engineTextures();
	const { data, bitmaps } = fourImages();
	const made = await makeTextures(
		engineContext(textures),
		data,
		bitmaps,
		MODEL,
		'assets.loadGltf',
		{
			anisotropy: 8,
		},
	);
	expect(made.map(anisotropyOf)).toEqual([8, 8, 8, 8]);
	// The KTX2 file and data take the file's 7 levels, so each took the KTX2 path.
	expect(made.map(levelsOf)).toEqual([1, 7, 1, 7]);
	// The preset's cap goes to the same core, which samples each texture at the lower of the two:
	// the core's test of its samplers under the cap checks that step.
	textures.applyQuality(
		{ maxAnisotropy: presetValue('maxAnisotropy', 'medium') } as QualitySettings,
		['maxAnisotropy'],
	);
	expect(settings).toEqual([[TEXTURE_OPTION_MAX_ANISOTROPY, 4]]);
});

test('a glTF load without an anisotropy gives every texture the default of 1', async () => {
	const { textures, anisotropyOf } = engineTextures();
	const { data, bitmaps } = fourImages();
	const made = await makeTextures(engineContext(textures), data, bitmaps, MODEL, 'assets.loadGltf');
	expect(made.map(anisotropyOf)).toEqual([1, 1, 1, 1]);
});

test("a progressive glTF load's textures keep its anisotropy, from an image file and from KTX2", async () => {
	const { textures, progressive, anisotropyOf } = engineTextures();
	const { data, bitmaps } = fourImages();
	const made = await makeTextures(
		engineContext(textures),
		data,
		bitmaps,
		MODEL,
		'assets.loadGltf',
		{
			anisotropy: 4,
			progressive: true,
			holdBackLevels: 2,
		},
	);
	expect(made.map(anisotropyOf)).toEqual([4, 4, 4, 4]);
	// Every texture holds back its first map: the images through their reduced copies, and the
	// KTX2 file and data through their own levels.
	expect(progressive.sort()).toEqual(made.map((texture) => texture!.handle).sort());
});

test('loads of one image file with other anisotropies make their own textures, and one of 1 shares with the default', async () => {
	const { textures, created, anisotropyOf } = engineTextures();
	const context = engineContext(textures);
	// The third use reads the first image with a nearest filter, which samples with no anisotropy.
	const files = {
		textures: [use(0), use(1), { ...use(0), filter: 'nearest' }],
		images: [{ url: 'https://example.com/wall.png' }, { url: 'https://example.com/floor.ktx2' }],
	} as unknown as GltfData;
	const load = (anisotropy?: number) =>
		makeTextures(context, files, [], MODEL, 'assets.loadGltf', { anisotropy });
	const [sharp, sharper, plain, one] = await Promise.all([load(8), load(16), load(), load(1)]);
	expect([sharp, sharper, plain].map((made) => made.slice(0, 2).map(anisotropyOf))).toEqual([
		[8, 8],
		[16, 16],
		[1, 1],
	]);
	for (const k of [0, 1]) {
		expect(sharper[k]).not.toBe(sharp[k]);
		expect(plain[k]).not.toBe(sharp[k]);
		expect(one[k]).toBe(plain[k]);
	}
	// Every load shares the one nearest-filter texture, whatever its anisotropy.
	expect(new Set([sharp[2], sharper[2], plain[2], one[2]]).size).toBe(1);
	// A later load that asks for 8 takes the first load's textures, and makes none.
	const again = await load(8);
	expect(again).toEqual(sharp);
	expect(created).toHaveLength(7);
});

test("a glTF load's upload priority reaches each texture as the engine makes it", async () => {
	const { textures, priorities } = engineTextures();
	const { data, bitmaps } = fourImages();
	const made = await makeTextures(
		engineContext(textures),
		data,
		bitmaps,
		MODEL,
		'assets.loadGltf',
		{
			priority: -50,
		},
	);
	expect(priorities).toEqual(made.map((texture) => [texture!.handle, -50]));
});

/** The accessors that a primitive of four vertices names, as the parser reads them. */
const ACCESSORS: Readonly<Record<string, number>> = {
	POSITION: 4,
	NORMAL: 5,
	TEXCOORD_0: 6,
};

/** A primitive of four vertices that reads `accessors`, by glTF name. */
function primitive(
	accessors: Readonly<Record<string, number>> = ACCESSORS,
	over: Partial<PrimitiveData> = {},
): PrimitiveData {
	return {
		accessors,
		positions: { array: new Float32Array(12), normalized: false },
		normals: { array: new Float32Array(12), normalized: false },
		uvs: { array: new Float32Array(8), normalized: false },
		indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
		material: -1,
		min: [0, 0, 0],
		max: [1, 1, 0],
		...over,
	};
}

test("a level shares its base mesh's vertices when every attribute names the base's accessor", () => {
	expect(sharesVertices(primitive(), primitive())).toBe(true);
});

test('a level copies its vertices when any attribute names another accessor', () => {
	const base = primitive();
	// Its own positions, as a level of cards has.
	expect(sharesVertices(primitive({ ...ACCESSORS, POSITION: 40 }), base)).toBe(false);
	// Its own normals.
	expect(sharesVertices(primitive({ ...ACCESSORS, NORMAL: 41 }), base)).toBe(false);
	// An attribute that the base lacks.
	expect(sharesVertices(primitive({ POSITION: 4, NORMAL: 5 }), base)).toBe(false);
	// An attribute that the level lacks.
	expect(sharesVertices(base, primitive({ POSITION: 4, NORMAL: 5 }))).toBe(false);
	// Draco's own ids: no primitive's accessor, and no sharing.
	const draco = { accessors: undefined };
	expect(sharesVertices(primitive(ACCESSORS, draco), primitive(ACCESSORS, draco))).toBe(false);
});

test('a level of a skinned mesh shares the vertices that the skin moves', () => {
	// Both primitives name the same joints and weights, so the skin moves one set of vertices.
	const skinned = { ...ACCESSORS, JOINTS_0: 7, WEIGHTS_0: 8 };
	const base = primitive(skinned, {
		joints: { array: new Uint8Array(16), normalized: false },
		weights: { array: new Float32Array(16), normalized: false },
	});
	const level = primitive(skinned, {
		joints: { array: new Uint8Array(16), normalized: false },
		weights: { array: new Float32Array(16), normalized: false },
	});
	expect(sharesVertices(level, base)).toBe(true);
});

test('a level copies its vertices when its base morphs or has no indices', () => {
	const base = primitive();
	expect(
		sharesVertices(primitive(), { ...base, morph: { positions: [new Float32Array(12)] } }),
	).toBe(false);
	// No normals on either: the engine computes normals per mesh, which differ.
	expect(
		sharesVertices(
			primitive(ACCESSORS, { normals: undefined }),
			primitive(ACCESSORS, { normals: undefined }),
		),
	).toBe(false);
	expect(sharesVertices({ ...primitive(), indices: undefined }, base)).toBe(false);
});

test("a file's level fades unless the coverage that its measured error implies comes beside it", () => {
	// A hand-set error, as the Creek trees' levels hold: the switch shows, so the level fades.
	expect(fileLevelMeasure([28.297, 56.594], undefined, 0)).toEqual({ error: 28.297 });
	// A measured error, which the asset tool writes with the coverage that the error implies.
	expect(fileLevelMeasure([919.294], [0.0165], 0)).toEqual({
		error: 919.294,
		fade: false,
		measured: true,
	});
	// A file that gives the coverage of its levels alone.
	expect(fileLevelMeasure(undefined, [0.0165], 0)).toEqual({ coverage: 0.0165 });
});

/** A stage file of `lists`, each at the width that its largest index takes, as the asset tool writes it. */
function stageFile(lists: readonly number[][]): ArrayBuffer {
	const placed = lists.map((list) => {
		const size = list.some((index) => index > 0xffff) ? 4 : 2;
		return { list, size, bytes: Math.ceil((list.length * size) / 4) * 4 };
	});
	const length = 16 + placed.reduce((sum, list) => sum + 8 + list.bytes, 0);
	const bytes = new ArrayBuffer(length);
	const view = new DataView(bytes);
	view.setUint32(0, 0x5344334e, true);
	view.setUint32(4, 1, true);
	view.setUint32(8, 0, true);
	view.setUint32(12, lists.length, true);
	let at = 16;
	for (const { list, size, bytes: count } of placed) {
		view.setUint32(at, list.length, true);
		view.setUint32(at + 4, size, true);
		const array =
			size === 2
				? new Uint16Array(bytes, at + 8, count / 2)
				: new Uint32Array(bytes, at + 8, count / 4);
		array.set(list);
		at += 8 + count;
	}
	return bytes;
}

test('a stage file gives the triangle lists of the node its primitives, at either width', () => {
	const lists = [
		[0, 1, 2, 2, 3, 0],
		[0, 70_000, 2, 2, 70_000, 0],
	];
	const read = readStage(stageFile(lists), 2);
	expect(read?.map((list) => Array.from(list))).toEqual(lists);
	// A file of another version, kind or list count, or one cut short, is left out.
	const wrong = stageFile(lists);
	new DataView(wrong).setUint32(4, 2, true);
	expect(readStage(wrong, 2)).toBeUndefined();
	expect(readStage(stageFile(lists), 1)).toBeUndefined();
	expect(readStage(stageFile(lists).slice(0, 20), 2)).toBeUndefined();
});

/** A band stage file: the header with kind 1, the patch count, the patches, then one index list. */
function bandStage(bounds: number[], records: number[], list: number[], width = 2): ArrayBuffer {
	const patches = records.length / 4;
	const count = Math.ceil((list.length * width) / 4) * 4;
	const bytes = new Uint8Array(20 + patches * 32 + 8 + count);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, 0x5344334e, true);
	view.setUint32(4, 1, true);
	view.setUint32(8, 1, true);
	view.setUint32(12, 1, true);
	view.setUint32(16, patches, true);
	// Eight words a patch: its sphere's four floats, then its record's four integers.
	for (let k = 0; k < patches; k++) {
		for (let c = 0; c < 4; c++)
			view.setFloat32(20 + k * 32 + c * 4, bounds[k * 4 + c] as number, true);
		for (let c = 0; c < 4; c++)
			view.setUint32(20 + k * 32 + 16 + c * 4, records[k * 4 + c] as number, true);
	}
	const listAt = 20 + patches * 32;
	view.setUint32(listAt, list.length, true);
	view.setUint32(listAt + 4, width, true);
	const array = width === 2 ? new Uint16Array(bytes.buffer, listAt + 8, list.length) : null;
	if (array) array.set(list);
	else new Uint32Array(bytes.buffer, listAt + 8, list.length).set(list);
	return bytes.buffer;
}

test('a band stage gives the patches and indices of one band of a tree', () => {
	const bounds = [1, 2, 3, 4, 5, 6, 7, 8];
	const records = [0, 3, 0, 0, 3, 6, 1, 0];
	const list = [0, 1, 2, 3, 4, 5, 6, 7, 8];
	const band = readStageBand(bandStage(bounds, records, list));
	expect(band && Array.from(band.bounds)).toEqual(bounds);
	expect(band && Array.from(band.records)).toEqual(records);
	expect(band && Array.from(band.indices)).toEqual(list);
	// Four-byte indices reach a mesh of more than 65,535 vertices.
	const wide = readStageBand(bandStage(bounds, records, [0, 70_000, 2], 4));
	expect(wide && Array.from(wide.indices)).toEqual([0, 70_000, 2]);
	// A file of another kind or version, one cut short, and one with no patch is left out.
	const wrongKind = bandStage(bounds, records, list);
	new DataView(wrongKind).setUint32(8, 0, true);
	expect(readStageBand(wrongKind)).toBeUndefined();
	const wrongVersion = bandStage(bounds, records, list);
	new DataView(wrongVersion).setUint32(4, 2, true);
	expect(readStageBand(wrongVersion)).toBeUndefined();
	expect(readStageBand(bandStage(bounds, records, list).slice(0, 40))).toBeUndefined();
	expect(readStageBand(bandStage([], [], list))).toBeUndefined();
});

/**
 * The file materials of the asset scene, whose four materials draw on primitives without tangents,
 * and the options of each engine material that they make, in order.
 */
function assetSceneMaterials() {
	const file = new Uint8Array(
		readFileSync(join(import.meta.dir, '../../../../tests/pages/assets/models/asset-scene.glb')),
	);
	const url = 'https://example.com/models/asset-scene.glb';
	const data = parseGltf(readContainer(file, url), new Map(), url);
	const textures = data.textures.map((_, k) => ({ id: k }) as unknown as Texture);
	const made: Record<string, unknown>[] = [];
	const context = {
		materials: {
			standard: (options: Record<string, unknown>) => {
				made.push(options);
				return { options };
			},
		},
	} as unknown as GltfContext;
	return { data, made, materials: new FileMaterials(context, data, textures) };
}

test('a model whose parts all lack tangents takes one material for each file material', () => {
	const { data, made, materials } = assetSceneMaterials();
	const primitives = data.meshes.flatMap((mesh) => mesh.primitives);
	expect(primitives.every((p) => p.tangents === undefined)).toBe(true);
	const drawn = primitives.map((p) => materials.of(p));
	// The list gives the material that each file material draws with, and makes none of its own.
	const list = materials.list();
	expect(made).toHaveLength(data.materials.length);
	expect(new Set(drawn).size).toBe(data.materials.length);
	expect(primitives.map((p) => list[p.material])).toEqual(drawn);
	// The material with a normal map turns its green channel over, as a part without tangents
	// needs.
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const { options } = list[painted] as unknown as { options: { normalScale: number[] } };
	expect(Math.sign(options.normalScale[1] as number)).toBe(
		-Math.sign(options.normalScale[0] as number),
	);
});

test('a material without a normal map or a coat normal map draws on parts with and without tangents as one', () => {
	const { data, made, materials } = assetSceneMaterials();
	const stand = data.materials.findIndex((m) => m.name === 'stand');
	expect(data.materials[stand]?.maps.normalMap).toBeUndefined();
	expect(data.materials[stand]?.maps.clearcoatNormalMap).toBeUndefined();
	const plain = primitive(ACCESSORS, { material: stand });
	const withTangents = primitive(ACCESSORS, {
		material: stand,
		tangents: { array: new Float32Array(16), normalized: false },
	});
	expect(materials.of(plain)).toBe(materials.of(withTangents));
	// A material with a normal map takes one material for each.
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const turned = materials.of(primitive(ACCESSORS, { material: painted }));
	const kept = materials.of({ ...withTangents, material: painted });
	expect(turned).not.toBe(kept);
	expect(made).toHaveLength(3);
	expect(materials.list()[painted]).toBe(kept);
});

test('a material that no part draws gets its plain material for an animation and the list', () => {
	const { data, made, materials } = assetSceneMaterials();
	const stand = data.materials.findIndex((m) => m.name === 'stand');
	// The animation looks for the material's targets before the list is taken.
	const targets = materials.variants(stand);
	expect(targets).toHaveLength(1);
	expect(materials.list()[stand]).toBe(targets[0] as Material);
	// A material that the file does not have makes none.
	expect(materials.variants(data.materials.length)).toEqual([]);
	expect(made).toHaveLength(data.materials.length);
});

/**
 * The materials that a node's file levels name, for a base primitive of the asset scene's painted
 * material with tangents and one level for each primitive that `levels` gives, in order.
 */
function fileLevelMaterials(levels: (tangents: VertexData, painted: number) => PrimitiveData[]) {
	const { data, materials } = assetSceneMaterials();
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const tangents = { array: new Float32Array(16), normalized: false };
	const base = primitive(ACCESSORS, { material: painted, tangents });
	const kinds = levels(tangents, painted);
	const levelMeshes = kinds.map((_, k) => data.meshes.length + k);
	data.meshes.push(...kinds.map((p) => ({ name: 'level', primitives: [p] }) as MeshData));
	let given: { material?: Material }[] = [];
	const mesh = {
		setLevels: (set: { material?: Material }[]) => {
			given = set;
		},
	} as unknown as MeshGeometry;
	setFileLevels(
		[mesh],
		{ meshes: levelMeshes, errors: kinds.map((_, k) => 0.1 * (k + 1)) },
		data,
		() => [{} as MeshGeometry],
		materials,
		[base],
		undefined,
	);
	return {
		named: given.map((level) => level.material),
		of: (p: PrimitiveData) => materials.of(p),
		base,
		kinds,
	};
}

test("a file level draws its own copy where it draws the base part's material another way", () => {
	const { named, of, base, kinds } = fileLevelMaterials((tangents, painted) => [
		primitive(ACCESSORS, { material: painted, tangents }),
		// Without tangents, the normal map's green turns over.
		primitive(ACCESSORS, { material: painted }),
		// Without normals, the level shades flat.
		primitive(ACCESSORS, { material: painted, tangents, normals: undefined }),
	]);
	const [same, turned, flat] = named;
	expect(same).toBeUndefined();
	expect(turned).toBe(of(kinds[1] as PrimitiveData));
	expect(flat).toBe(of(kinds[2] as PrimitiveData));
	expect(new Set([of(base), turned, flat]).size).toBe(3);
});

test("a file level that matches the base after one with its own copy names the base's copy", () => {
	const { named, of, base } = fileLevelMaterials((tangents, painted) => [
		primitive(ACCESSORS, { material: painted, tangents, normals: undefined }),
		primitive(ACCESSORS, { material: painted, tangents }),
	]);
	// A level without a material would draw the flat copy of the level before it.
	expect(named[0]).not.toBe(of(base));
	expect(named[1]).toBe(of(base));
});

test("a file's mesh of leaf cards keeps each level's share of its cards, and its other parts draw whole", () => {
	const { data, materials } = assetSceneMaterials();
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const base = [0, 1].map(() => primitive(ACCESSORS, { material: painted }));
	const levelMeshes = [0, 1].map((k) => data.meshes.length + k);
	data.meshes.push(...levelMeshes.map(() => ({ name: 'level', primitives: base }) as MeshData));
	const given: unknown[][] = [];
	const meshes = [true, false].map(
		(thinsCards) =>
			({
				thinsCards,
				setLevels: (set: unknown[]) => given.push(set),
			}) as unknown as MeshGeometry,
	);
	// The card list's levels draw meshes of their own, and the other list's levels draw its base.
	const cardLevels = levelMeshes.map(() => ({}) as MeshGeometry);
	setFileLevels(
		meshes,
		{ meshes: levelMeshes, errors: [0.1, 0.2], coverage: [0.02, 0.01] },
		data,
		(k) => [cardLevels[k - (levelMeshes[0] as number)] as MeshGeometry, meshes[1] as MeshGeometry],
		materials,
		base,
		undefined,
		{ size: 1, floor: 0.0625, shares: [0.7, 0.5] },
	);
	expect(given).toEqual([
		[
			{ mesh: cardLevels[0], cards: 0.7, fade: false },
			{ mesh: cardLevels[1], cards: 0.5, fade: false },
		],
	]);
});

test("a file's card mesh gains the lower levels that a far map or mirror can pick under the floor", () => {
	const { data, materials } = assetSceneMaterials();
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const crown = leafCrown(160, [4, 3, 4], 0.8, 2);
	const plan = planCards(crown.positions, crown.indices);
	if (!plan) throw new Error('the crown did not plan');
	const oldShares = plan.levels
		.filter((level) => ((1 - CARD_BAND) * level.share) / CARD_MARGIN ** 2 >= CARD_FLOOR)
		.map((level) => level.share);
	expect(plan.widthFloor).toBeLessThan(CARD_FLOOR);
	expect(oldShares.length).toBeLessThan(plan.levels.length);
	// Move the fixed pieces far outside the crown's box: the loader's width floor must still come
	// from the card vertices alone.
	const filePositions = crown.positions.slice();
	for (let v = 0; v < plan.record.length / 4; v++)
		if (plan.record[v * 4 + 3] === 0) filePositions.set([20, 20, 0], v * 3);
	const min = [0, 1, 2].map((k) =>
		Math.min(
			...Array.from(
				{ length: filePositions.length / 3 },
				(_, i) => filePositions[i * 3 + k] as number,
			),
		),
	);
	const max = [0, 1, 2].map((k) =>
		Math.max(
			...Array.from(
				{ length: filePositions.length / 3 },
				(_, i) => filePositions[i * 3 + k] as number,
			),
		),
	);
	const card = primitive(ACCESSORS, {
		material: painted,
		positions: { array: filePositions, normalized: false },
		cards: { array: plan.record, normalized: false },
		indices: crown.indices,
		min: min as [number, number, number],
		max: max as [number, number, number],
	});
	const base = [card];
	const levelMeshes = oldShares.map((_, k) => data.meshes.length + k);
	data.meshes.push(...levelMeshes.map(() => ({ name: 'level', primitives: base }) as MeshData));
	let given: { mesh: MeshGeometry; cards?: number; fade?: boolean }[] = [];
	const mesh = {
		thinsCards: true,
		setLevels: (set: typeof given) => {
			given = set;
		},
	} as unknown as MeshGeometry;
	const oldLevels = oldShares.map(() => ({}) as MeshGeometry);
	const created: Uint32Array[] = [];
	const geometry = {
		fromLevel: (_mesh: MeshGeometry, indices: Uint32Array) => {
			created.push(Uint32Array.from(indices));
			return { id: created.length } as unknown as MeshGeometry;
		},
	} as unknown as Geometry;
	setFileLevels(
		[mesh],
		{ meshes: levelMeshes, errors: oldShares.map((_, k) => 0.1 * (k + 1)) },
		data,
		(k) => [oldLevels[k - (levelMeshes[0] as number)] as MeshGeometry],
		materials,
		base,
		undefined,
		{ size: plan.size, floor: plan.floor, shares: oldShares },
		geometry,
	);
	const extra = given.slice(oldLevels.length);
	expect(extra.length).toBe(created.length);
	expect(extra.length).toBeGreaterThan(0);
	// The loader's lower levels match the planner's own plan for the same crown.
	for (const [k, item] of extra.entries()) {
		const planned = plan.levels[oldShares.length + k];
		expect(planned).toBeDefined();
		expect(item.cards).toBeCloseTo(planned?.share as number, 5);
		expect((created[k] as Uint32Array).length).toBe(planned?.indexCount as number);
	}
	// The added levels are coarser than the file's last, reach under the fixed floor, and stop at
	// the crown's width floor.
	const last = oldShares[oldShares.length - 1] as number;
	let previous = last;
	for (const [k, item] of extra.entries()) {
		const share = item.cards as number;
		expect(share).toBeLessThan(previous);
		expect(((1 - CARD_BAND) * share) / CARD_MARGIN ** 2).toBeGreaterThanOrEqual(
			plan.widthFloor - 1e-9,
		);
		expect(((1 - CARD_BAND) * last) / CARD_MARGIN ** 2).toBeGreaterThanOrEqual(CARD_FLOOR);
		// Each added level holds a shorter leading run of the ranked triangles.
		expect((created[k] as Uint32Array).length).toBeLessThan(crown.indices.length);
		if (k > 0)
			expect((created[k] as Uint32Array).length).toBeLessThan(
				(created[k - 1] as Uint32Array).length,
			);
		previous = share;
	}
});

test("each file material's values, in the file's order, make the material that the loader makes", () => {
	const { data, made, materials } = assetSceneMaterials();
	const list = materials.list();
	const values = materials.values();
	expect(values.map((read) => read.name)).toEqual(data.materials.map((m) => m.name));
	// Each file material's entry lists the material that the model's list holds, and makes none.
	expect(values.map((read) => read.materials)).toEqual(list.map((material) => [material]));
	expect(made).toHaveLength(data.materials.length);
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const read = values[painted] as PrefabMaterialValues;
	const material = list[painted] as Material;
	const { options } = material as unknown as { options: Record<string, unknown> };
	// The plain material takes the values, the maps and the file's name for it, with its part's
	// flags off.
	expect(options).toEqual({
		...read.values,
		...read.maps,
		name: 'painted',
		vertexColors: false,
		flatShading: false,
	});
	expect(read.unlit).toBe(false);
	expect(read.values.metalness).toBe(data.materials[painted]?.metalness as number);
	expect(read.maps.normalMap).toBe(options.normalMap as Texture);
	// The textures of every material that draws it are the same maps.
	expect(materials.maps.get(material)).toBe(read.maps);
});

test("a file material's entry lists every material that draws it", () => {
	const { data, materials } = assetSceneMaterials();
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const tangents = { array: new Float32Array(16), normalized: false };
	// A part without tangents turns the normal map's green over, so it draws a copy.
	const plain = materials.of(primitive(ACCESSORS, { material: painted, tangents }));
	const turned = materials.of(primitive(ACCESSORS, { material: painted }));
	expect(turned).not.toBe(plain);
	const read = materials.values()[painted] as PrefabMaterialValues;
	expect(read.materials).toEqual([plain, turned]);
	expect(materials.list()[painted]).toBe(plain);
	// Every copy samples the file material's textures.
	expect(materials.maps.get(turned)).toBe(read.maps);
});

test("a file's material gives the textures it samples by slot, and a shared occlusion texture once", () => {
	const { data, materials } = assetSceneMaterials();
	const painted = data.materials.findIndex((m) => m.name === 'painted');
	const material = materials.list()[painted] as Material;
	const { options } = material as unknown as { options: Record<string, unknown> };
	const maps = materials.maps.get(material);
	// The node's maps are the textures that its material samples.
	expect(maps?.map).toBe(options.map as Texture);
	expect(maps?.metalnessRoughnessMap).toBe(options.metalnessRoughnessMap as Texture);
	expect(maps?.normalMap).toBe(options.normalMap as Texture);
	expect(maps?.aoMap).toBe(options.aoMap as Texture);
	// The file packs its occlusion with its metalness and roughness, so one texture serves both.
	expect(maps?.aoMap).toBe(maps?.metalnessRoughnessMap);
	expect(new Set([maps?.map, maps?.metalnessRoughnessMap, maps?.normalMap]).size).toBe(3);
	expect(maps?.emissiveMap).toBeUndefined();
});

test('a light map UV check warns once, refuses with error, or stays off', () => {
	const context = {
		error: (code: string, message: string) => new EngineError(code as 'E1416', message),
	} as unknown as GltfContext;
	const data = {
		lightMapUv: { nodes: [{ name: 'Floor', triangles: 2 }], total: 2 },
	} as unknown as GltfData;
	const address = new URL('https://example.com/room.glb');
	const warnings = spyOn(console, 'warn').mockImplementation(() => {});
	// The spy sees every warning the process makes, and a concurrent test's warning can land in
	// it, so the count reads only this check's message.
	const checkWarnings = () =>
		warnings.mock.calls.filter((call) =>
			String(call[0]).includes('no area in the light map coordinates'),
		);
	try {
		reportLightMapUvs(context, data, address, 'assets.loadGltf', 'warn');
		expect(checkWarnings()).toHaveLength(1);
		expect(checkWarnings()[0]?.[0]).toContain('"Floor" (2)');
		expect(checkWarnings()[0]?.[0]).toContain('Re-bake or re-pack');
		expect(() => reportLightMapUvs(context, data, address, 'assets.loadGltf', 'error')).toThrow(
			'E1416: assets.loadGltf() found 2 triangles with no area',
		);
		reportLightMapUvs(context, data, address, 'assets.loadGltf', 'off');
		expect(checkWarnings()).toHaveLength(1);
		reportLightMapUvs(
			context,
			{ lightMapUv: undefined } as unknown as GltfData,
			address,
			'assets.loadGltf',
			'warn',
		);
		expect(checkWarnings()).toHaveLength(1);
	} finally {
		warnings.mockRestore();
	}
});
