// Starts the engine live with the KTX2 sketch, in the thread mode that the page's switches ask
// for, and reports the GPU path's features with what the sketch recorded once every texture is on
// the GPU. ?decoders runs the sketch that loads a meshopt glTF file and KTX2 files together
// instead. Each sketch's address is a literal, so a production build ships both.
import { createEngine } from '@null3d/engine';
import type { TextureProgressReport } from '../lib/ktx2-checks';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);

run('ktx2-files', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const progress: TextureProgressReport[] = [];
	const sketch = params.has('decoders')
		? new URL('./sketches/decoders-sketch.ts', import.meta.url)
		: new URL('./sketches/ktx2-formats-sketch.ts', import.meta.url);
	// The sketch's own options come from its address.
	if (params.has('environment')) sketch.search = '?environment';
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		// A named preset runs no calibration, which no check of this page reads and which would hold
		// the sketch's first frames for seconds on a software GPU.
		preset: 'low',
		onProgress: (stage, figures) => {
			if ((stage === 'texture-decode' || stage === 'texture-upload') && figures)
				progress.push({
					stage,
					done: figures.done,
					total: figures.total,
					perSecond: figures.perSecond,
					etaSeconds: figures.etaSeconds,
					texelBytesDone: figures.texelBytesDone,
					texelBytesTotal: figures.texelBytesTotal,
					fraction: figures.fraction,
					group: figures.group,
					current: figures.current,
				});
		},
	});
	const recorded = await new Promise<unknown>((resolve) =>
		engine.onSketchMessage((name, data) => {
			if (name === 'result') resolve(data);
		}),
	);
	// The upload reports and the residency signal come from the frames after the setup, and the
	// spec reads the reports' texel bytes.
	await engine.texturesResident;
	const { mode, capabilities } = engine;
	await engine.destroy();
	return { mode, tier: capabilities.tier, features: capabilities.features, recorded, progress };
});
