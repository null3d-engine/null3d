// The assets loader's last step before the glTF loader: the context that it builds carries the
// cache flag from the store that the sketch uses. A custom store, `cache: false` and the page's
// switch must all reach the loader as false, so the worker never uses the engine's own store
// instead of them.

import { describe, expect, test } from 'bun:test';
import { Assets, type ModelMakers } from './assets';
import type { CacheStore } from './derived-cache';
import { type GltfContext, gltfRequest } from './gltf';
import { GltfExtensions } from './gltf-extensions';
import type { CoreMemory } from './memory';
import { Textures } from './textures';

const BASE = 'https://example.com/';
const MODEL = 'https://example.com/model.glb';

/** A store that answers like the engine's, for the cases that name their own. */
const store = (name: string): CacheStore => ({
	namespace: () => ({
		name,
		version: '1',
		get: async () => undefined,
		put: async () => {},
	}),
	clear: async () => {},
});

/** A Textures with no engine behind it, as the other loader tests make. */
const textures = () => new Textures({} as CoreMemory, () => {}, { frame: 0, now: 0 }, 0);

/** The downloads that the loader asks for the file, which no test reads. */
const downloads = () =>
	({ load: async () => new Blob([]) }) as unknown as ConstructorParameters<typeof Assets>[4];

/** A glTF module whose load records the context that the assets loader builds. */
const loadGltfModule = (contexts: GltfContext[]) =>
	(async () => ({
		startGltfWorker: () => ({}),
		loadGltf: async (context: GltfContext) => {
			contexts.push(context);
			return {};
		},
	})) as unknown as ConstructorParameters<typeof Assets>[6];

/** The four ways a sketch may answer the cache question, and the flag each sends. */
const cases: {
	label: string;
	setup(textures: Textures): void;
	allowed: boolean;
}[] = [
	{
		label: 'the engine default store',
		setup: (made) => made.setCacheStore(undefined),
		allowed: true,
	},
	{
		label: 'a custom store',
		setup: (made) => made.setCacheStore(store('custom')),
		allowed: false,
	},
	{
		label: 'cache: false',
		setup: (made) => made.setCacheStore(false),
		allowed: false,
	},
	{
		// The runner sets the store to false when the page's ?derived-cache=off switch is on.
		label: 'the page switch',
		setup: (made) => made.setCacheStore(false),
		allowed: false,
	},
];

describe("the assets loader's glTF cache flag", () => {
	for (const { label, setup, allowed } of cases) {
		test(`sends ${allowed} for ${label}`, async () => {
			const textureCache = textures();
			setup(textureCache);
			const contexts: GltfContext[] = [];
			const assets = new Assets(
				textureCache,
				BASE,
				{} as ModelMakers,
				new GltfExtensions(),
				downloads(),
				undefined,
				loadGltfModule(contexts),
			);
			await assets.loadGltf(MODEL);
			const context = contexts[0] as GltfContext;
			expect(context.cache).toBe(allowed);
			const request = gltfRequest(context, new ArrayBuffer(0), new URL(MODEL), {}, 1);
			expect(request.cache).toBe(allowed);
		});
	}

	test('comes back to the engine default store after a swap, whatever the first sketch named', async () => {
		for (const first of [undefined, store('custom'), false] as const) {
			const made = textures();
			made.setCacheStore(first);
			// The loader is made once, so it gives the engine's store in the first scene alone.
			new Assets(made, BASE, {} as ModelMakers, new GltfExtensions(), downloads());
			made.setCacheStore(undefined);
			expect(made.usesDefaultCacheStore).toBe(true);
			expect((await made.cacheNamespace('ktx2', '1'))?.name).toBe('ktx2');
			made.setCacheStore(false);
			expect(made.usesDefaultCacheStore).toBe(false);
			expect(await made.cacheNamespace('ktx2', '1')).toBeUndefined();
		}
	});
});
