// Measures the light of a running scene against light traced through every bounce, and publishes both.
// ?demo= names the sketch module from the server's root, with its own query, and ?request= holds the
// `LightRequest` as JSON: the scene's plan, the spot and the paths. ?size= gives the canvas in
// pixels. The engine reads its own switches, such as ?gpu= and ?preset=. The sketch in
// sketches/light-reference-sketch.ts does the work, and this page hands it the frames that it asks
// for. `tools/light-reference.ts` opens this page for Creek and Island.
import { createEngine } from '@null3d/engine';
import { bendsEdges } from '../lib/light-survey';
import { watchEngine } from './lib/engine-watch';
import type { LightRequest, LightResult } from './lib/light-request';
import { progress, run, toBase64 } from './lib/result';

run('light-reference', async () => {
	watchEngine();
	const params = new URLSearchParams(location.search);
	const demo = params.get('demo');
	const request = JSON.parse(params.get('request') ?? 'null') as LightRequest | null;
	if (!demo || !request)
		throw new Error('Add ?demo= and ?request=, as tools/light-reference.ts does.');
	const [width, height] = (params.get('size') ?? '320x240').split('x').map(Number);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	canvas.style.width = `${width}px`;
	canvas.style.height = `${height}px`;
	// The plugin reads the sketch's address as a literal, so the query goes on after. Vite takes a
	// module's language from the last dot of its address, so the marker of the extension goes last.
	const sketch = new URL('./sketches/light-reference-sketch.ts', import.meta.url);
	sketch.searchParams.set('demo', `${demo}${demo.includes('?') ? '&' : '?'}lang.ts`);
	sketch.search += '&lang.ts';
	const start = async (on: HTMLCanvasElement, antialias?: 'none') => {
		const engine = await createEngine({
			canvas: on,
			sketch,
			maxPixelRatio: 1,
			...(antialias && { antialias }),
		});
		await engine.settled;
		return engine;
	};
	// The survey reads the share of a pixel that leaves cover. Low draws with FXAA, which bends that
	// share, and some devices do at other presets, which only a started engine knows.
	const low = params.get('preset') === 'low';
	let engine = await start(canvas, low ? 'none' : undefined);
	if (bendsEdges(engine.quality.antialias, engine.capabilities.hdr)) {
		progress('the engine starts again with sharp edges');
		await engine.destroy();
		const fresh = canvas.cloneNode() as HTMLCanvasElement;
		canvas.replaceWith(fresh);
		engine = await start(fresh, 'none');
	}
	const measured = new Promise<LightResult>((resolve, reject) => {
		engine.onSketchMessage((name, data) => {
			if (name === 'progress') progress(String(data));
			else if (name === 'measured') resolve(data as LightResult);
			else if (name === 'failed') reject(new Error(String(data)));
			else if (name === 'capture')
				engine.captureFrame().then((frame) => engine.postToSketch('frame', frame), reject);
		});
	});
	progress('the scene has settled');
	engine.postToSketch('measure', request);
	const { picture, ...result } = await measured;
	const bytes = (values: Float32Array) =>
		toBase64(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
	const answer = {
		tier: engine.capabilities.tier,
		preset: engine.quality.preset,
		antialias: engine.quality.antialias,
		...result,
		...(picture && {
			picture: {
				width: picture.width,
				height: picture.height,
				engine: bytes(picture.engine),
				reference: bytes(picture.reference),
			},
		}),
	};
	await engine.destroy();
	return answer;
});
