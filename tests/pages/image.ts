// Draws one sketch of the image test manifest in the engine's hold mode and publishes the held
// frame, with the depth mode that the engine drew and the messages that the sketch posted. ?sketch= names the sketch module from the
// server's root, with the sketch's own query after it, and ?size= gives the canvas in pixels, such
// as 320x180. ?transparent starts the engine with a transparent canvas, ?antialias= with an
// anti-aliasing mode (MSAA without it, and `preset` for the preset's own), ?shadowTileSize= with a size of the shadow atlas's tiles, ?shadowTiles= with
// a count of them, ?pointLightShadows with point light shadows on, and ?shadowMemoryMiB= with the shadow
// memory limit that the page raises the preset's to, for a test whose largest tile is past the
// preset's own limit. The engine reads its own switches: ?hold= the
// sketch time, ?gpu= the tier, ?depth= the WebGL2 depth mode, ?hdr=off, ?half=, and the thread
// mode's switches.
import { createEngine, type EngineOptions, type HoldResult } from '@null3d/engine';
import { depthFacts } from './lib/depth';
import { watchEngine } from './lib/engine-watch';
import { run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);

/** The canvas size that ?size= gives, in pixels. */
function readSize(text: string | null): [number, number] {
	const [width = 0, height = 0] = (text ?? '').split('x').map(Number);
	if (!(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0))
		throw new Error(
			`?size=${text ?? ''} is not a size in pixels: use a size such as ?size=320x180.`,
		);
	return [width, height];
}

/**
 * The anti-aliasing mode that the page asks for. The stored references have multisampled edges,
 * while the presets below Ultra draw FXAA (D-556), so the page asks for MSAA unless ?antialias=
 * names a mode. ?antialias=preset leaves the choice to the preset, as an app does that names no
 * mode. A page at Low keeps its preset's mode too, since the references drawn at Low have it. The
 * engine's own ?aa= wins over all of these.
 */
function antialiasOf(): EngineOptions['antialias'] {
	const asked = params.get('antialias') ?? (params.get('preset') === 'low' ? 'preset' : 'msaa');
	return asked === 'preset' ? undefined : (asked as EngineOptions['antialias']);
}

/**
 * A sketch module's address from the server root. When it has a query, Vite's marker of the file's
 * extension goes last. Vite takes the language from the last dot of an address, so a query that
 * ends in a decimal, such as ?scale=0.5, would make the module JavaScript.
 */
function sketchUrl(path: string): URL {
	const url = new URL(path, location.origin);
	if (url.search) url.search += '&lang.ts';
	return url;
}

run('image', async () => {
	// A sketch that builds a whole plant can work for minutes without a step of its own, and a runner
	// page that sends nothing for too long is stopped as if it had hung. The watch notes the frame
	// loop's counters while the work runs, so the page keeps reporting what it is doing.
	watchEngine();
	const sketch = params.get('sketch');
	if (!sketch?.startsWith('/'))
		throw new Error('Add ?sketch= with the path of a sketch module from the server root.');
	if (!params.has('hold')) throw new Error('Add ?hold= with the sketch time to hold at.');
	const [width, height] = readSize(params.get('size'));
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	canvas.style.width = `${width}px`;
	canvas.style.height = `${height}px`;
	// The probe's messages, kept in the result so a run of a probed test carries the facts that its
	// picture cannot show. A test that posts none has an empty list.
	const probe: unknown[] = [];
	const choice = params.get('choice')?.split(':');
	const engine = await createEngine({
		canvas,
		sketch: sketchUrl(sketch),
		maxPixelRatio: 1,
		transparent: params.has('transparent'),
		antialias: antialiasOf(),
		shadowTileSize: params.has('shadowTileSize') ? Number(params.get('shadowTileSize')) : undefined,
		shadowTiles: params.has('shadowTiles') ? Number(params.get('shadowTiles')) : undefined,
		pointLightShadows: params.has('pointLightShadows') || undefined,
		...(params.has('shadowMemoryMiB') && {
			raiseLimits: { shadowMemoryMiB: Number(params.get('shadowMemoryMiB')) },
		}),
		morphTargets: params.has('morphTargets') ? Number(params.get('morphTargets')) : undefined,
		cloudSteps: params.has('cloudSteps') ? Number(params.get('cloudSteps')) : undefined,
		// One of a demo's choices, as its page gives them: ?choice=<name>:<value>.
		sketchData: choice && { [choice[0] as string]: choice[1] },
		largeWorld: params.has('largeWorld'),
		leaveOut: params.get('leaveOut')?.split(',') as EngineOptions['leaveOut'],
	});
	// The newest message of each name that the sketch posted, so a tool reads what the sketch
	// measured beside the frame it drew. A sketch posts at its setup, long before the held frame.
	const messages: Record<string, unknown> = {};
	engine.onSketchMessage((name, data) => {
		messages[name] = data;
		if (name === 'probe') probe.push(data);
	});
	const frame = await engine.captureFrame();
	const hold = (globalThis as { __null3dHold?: HoldResult }).__null3dHold;
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		hdr: engine.capabilities.hdr,
		hdrDisplay: engine.capabilities.hdrDisplay,
		// Whether the engine probed the extension that draws many ranges in one call, which a
		// picture of the whole-level fallback expects it to lack.
		multiDraw: engine.capabilities.features.includes('WEBGL_multi_draw'),
		// Whether the held frame drew a cluster tree's patches as ranges, which a picture of the
		// whole-level fallback expects false.
		clusterPatches: hold?.ok ? hold.clusterPatches : null,
		mode: engine.mode,
		probe,
		...depthFacts(engine),
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
		// The line that the two-step probe printed for the held frame, for the plan that asks for it,
		// which keeps it in the run's result to read beside the other browsers' lines.
		twoStep: (globalThis as { __null3dTwoStep?: string }).__null3dTwoStep ?? null,
		sketch: messages,
	};
});
