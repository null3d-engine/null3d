// Draws the small CI sketch in hold mode on the reference page at 320 x 180 and publishes the
// held frame's gates and facts for the reference capture tools. The engine stays alive so the
// caller can copy the canvas shown on the screen.
import { createEngine, type EngineCapabilities, type HoldResult } from '@null3d/engine';

const WIDTH = 320;
const HEIGHT = 180;

declare global {
	interface Window {
		__ciReference?: unknown;
	}
}

const params = new URLSearchParams(location.search);
const hold = Number(params.get('hold') ?? '1');
const omit = params.get('omit') ?? undefined;
const preset = 'low';

(async () => {
	try {
		const canvas = document.querySelector('canvas');
		if (!canvas) throw new Error('the page has no canvas');
		const engine = await createEngine({
			canvas,
			sketch: new URL('/tests/pages/sketches/native-ci-sketch.ts', location.origin).href,
			preset,
			hold,
			maxPixelRatio: 1,
			input: false,
			...(omit === undefined ? {} : { sketchData: { omit } }),
		});
		await engine.firstFrame;
		const held = (globalThis as { __null3dHold?: HoldResult }).__null3dHold;
		if (!held || held.ok !== true)
			throw new Error('hold mode published no held frame: ' + JSON.stringify(held));
		if (held.time !== hold)
			throw new Error(`the held frame time is ${String(held.time)}, not ${String(hold)}`);
		if (held.tier !== 'webgpu')
			throw new Error(`the held frame drew on ${String(held.tier)}, not the WebGPU tier`);
		if (held.directDraws !== false)
			throw new Error(
				`the held frame did not use the indirect draw path: directDraws=${String(held.directDraws)}`,
			);
		if (held.width !== WIDTH || held.height !== HEIGHT)
			throw new Error(
				`the held frame is ${held.width} by ${held.height}, not ${WIDTH} by ${HEIGHT}`,
			);
		const rect = canvas.getBoundingClientRect();
		const facts = {
			width: canvas.width,
			height: canvas.height,
			clientWidth: canvas.clientWidth,
			clientHeight: canvas.clientHeight,
			rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
			ratio: globalThis.devicePixelRatio,
			innerWidth: globalThis.innerWidth,
			innerHeight: globalThis.innerHeight,
			profile: (globalThis as { __adapterProfile?: unknown }).__adapterProfile ?? null,
			preset,
			omit: omit ?? null,
			query: location.search,
			held: {
				hold,
				time: held.time,
				frame: held.frame,
				width: held.width,
				height: held.height,
				tier: held.tier,
				directDraws: held.directDraws,
				clusterPatches: held.clusterPatches,
			},
			mode: engine.mode,
			capabilities: engine.capabilities as EngineCapabilities,
		};
		if (
			facts.width !== WIDTH ||
			facts.height !== HEIGHT ||
			facts.clientWidth !== WIDTH ||
			facts.clientHeight !== HEIGHT ||
			facts.ratio !== 1 ||
			facts.rect.width !== WIDTH ||
			facts.rect.height !== HEIGHT
		) {
			throw new Error(
				`the canvas does not match ${WIDTH} by ${HEIGHT} at ratio 1: ` + JSON.stringify(facts),
			);
		}
		globalThis.__ciReference = { ready: true, facts };
	} catch (error) {
		const message =
			error && typeof error === 'object' && 'stack' in error && typeof error.stack === 'string'
				? error.stack
				: String(error);
		globalThis.__ciReference = { ready: false, error: message };
	}
})();
