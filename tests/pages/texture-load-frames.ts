// Times a load of the city scene's textures against the first drawn frame. The sketch's setup
// awaits every texture, so each map is created before the engine's first frame. With upload-only
// frames on, no frame draws while the setup's maps still upload, so the first drawn frame holds
// every map; with them off, the first drawn frame arrives while maps still upload. ?load-frames=on
// or off forces the behavior, and without it a software renderer turns it on and a GPU turns it
// off. ?files= picks `test` or `city`, and ?clear and ?fresh start each load from empty caches, as
// a first visit does.
import { createEngine } from '@null3d/engine';
import { clearDerivedCache } from '../../packages/engine/src/scene/derived-cache';
import { progress, run } from './lib/result';
import { textureAddresses } from './lib/sample-texture-files';

const params = new URLSearchParams(location.search);
const files = params.get('files') ?? 'city';

run('texture-load-frames', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	if (params.has('clear')) await clearDerivedCache();
	const fresh = Date.now().toString(36);
	const urls = (await textureAddresses(files)).map((address) => {
		const url = new URL(address);
		if (params.has('fresh')) {
			// A production build inlines a small test file as a data URL, which a query makes
			// unreadable. There is no cached answer to fetch fresh again then, so the fragment keeps
			// the addresses apart instead, as it does for the residency groups page.
			if (url.protocol === 'data:') url.hash = `fresh=${fresh}`;
			else url.searchParams.set('fresh', fresh);
		}
		return url.href;
	});
	progress(`${urls.length} textures to load`);
	const startMs = performance.now();
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/texture-load-frames-sketch.ts', import.meta.url),
		sketchData: { urls },
		maxPixelRatio: 1,
		preset: 'low',
	});
	const engineMs = performance.now();
	// The page records each moment as its promise resolves, so neither waits for the other.
	const firstFrameAt = engine.firstFrame.then(() => performance.now());
	const residentAt = engine.texturesResident.then(() => performance.now());
	const [firstFrame, resident] = await Promise.all([firstFrameAt, residentAt]);
	const { mode, capabilities } = engine;
	await engine.destroy();
	return {
		mode,
		tier: capabilities.tier,
		files,
		count: urls.length,
		/** The switch that this load ran with, or `default` when the device chose. */
		loadFrames: params.get('load-frames') ?? 'default',
		/** Milliseconds from navigation to the engine ready, after its setup awaited every map. */
		engineMs,
		/** Milliseconds from navigation to the first drawn frame. */
		firstFrameMs: firstFrame,
		/** Milliseconds from navigation to every map on the GPU. */
		residentMs: resident,
		/** Milliseconds spent uploading after the setup decoded every map. */
		uploadMs: resident - engineMs,
		/** True when every map was on the GPU by the first drawn frame. */
		texturedAtFirstFrame: resident <= firstFrame,
		/** Milliseconds of the setup that the engine's own start does not explain. */
		setupMs: engineMs - startMs,
	};
});
