// What a page does after a start that the GPU refused, in the ways that null3D's docs name.
// ?case=starter runs the page module of the game's starter project, which starts once more on a new
// canvas. Without it, the page starts on its canvas, again on the same canvas, and then on a new one,
// and reports the code or the GPU path of each start. With ?named, the two later starts ask for WebGL2
// by name. With ?missing, each WebGPU start first waits for the report of the objects that it draws
// without.
import { createEngine, type Engine, type EngineError } from '@null3d/engine';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);

/** Starts an engine on the canvas, and gives back its GPU path once it drew, or its failure's code. */
async function startOn(canvas: HTMLCanvasElement, gpu?: 'webgl2'): Promise<string> {
	let engine: Engine | undefined;
	try {
		engine = await createEngine({
			canvas,
			sketch: new URL('./sketches/lit-sketch.ts', import.meta.url),
			gpu,
		});
		const { tier } = engine.capabilities;
		const failed = new Promise((resolve) => engine?.onFailure(resolve));
		await engine.firstFrame;
		if (params.has('missing') && tier !== 'webgl2') await failed;
		return tier;
	} catch (error) {
		return (error as EngineError).code;
	} finally {
		await engine?.destroy();
	}
}

if (params.get('case') === 'starter') {
	await import('../../packages/cli/templates/game/src/page');
	// When the scene first stood on the screen, in milliseconds of the page.
	Object.assign(globalThis, { starterDrew: performance.now() });
} else
	run('start-again', async () => {
		const canvas = document.querySelector('canvas');
		if (!canvas) throw new Error('the page has no canvas');
		const later = params.has('named') ? 'webgl2' : undefined;
		const starts = [await startOn(canvas), await startOn(canvas, later)];
		const fresh = document.createElement('canvas');
		canvas.replaceWith(fresh);
		starts.push(await startOn(fresh, later));
		return { starts };
	});
