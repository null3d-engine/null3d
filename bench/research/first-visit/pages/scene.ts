// Starts the first-visit scene as a content page does: a small pixel ratio, MSAA, the features that
// the first frame needs in `preload`, and each stage of the start marked on the page's clock.
// Switches: ?gpu=webgl2|webgpu, ?materials=<n> custom materials, ?warm calls `scene.warmUp()`,
// ?order=none|last|first places the painting of a texture and the warm-up.
import { createEngine } from '@null3d/engine';

interface Probe {
	mark(name: string, detail?: unknown): void;
	result?: unknown;
}

/** The page's probe, or one that keeps nothing where the page is served without it. */
const probe =
	(window as unknown as { __firstVisit?: Probe }).__firstVisit ?? ({ mark() {} } as Probe);
const params = new URLSearchParams(location.search);

async function start(): Promise<void> {
	const canvas = document.querySelector('canvas') as HTMLCanvasElement;
	probe.mark('createEngine');
	const sketch = new URL('./sketch.ts', import.meta.url);
	sketch.searchParams.set('module', 'ts');
	for (const name of ['materials', 'warm', 'order'])
		if (params.has(name)) sketch.searchParams.set(name, params.get(name) as string);
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		antialias: 'msaa',
		preload: ['bump', 'row_values', 'sprites'],
		// `?leave` leaves out the lighting that the scene never uses.
		leaveOut: new URLSearchParams(location.search).has('leave')
			? ['area_lights', 'environment', 'screen_light', 'shadow_catcher']
			: undefined,
		onProgress: (stage, progress) =>
			probe.mark(`progress ${stage}`, progress && [progress.done, progress.total]),
		onSketchMessage: (name) => probe.mark(`sketch ${name}`),
	});
	probe.mark('engine');
	await engine.firstFrame;
	probe.mark('firstFrame');
	await engine.settled;
	probe.mark('settled');
	const { load } = await engine.measure(0.5);
	probe.result = {
		tier: engine.capabilities.tier,
		mode: { ...engine.mode },
		quality: engine.quality,
		load,
		userAgent: navigator.userAgent,
	};
}

start().catch((error: unknown) => {
	probe.result = { error: String(error) };
});
