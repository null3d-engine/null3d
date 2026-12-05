// Starts the residency groups scene, 438 textures with 60 in the first view's group, and reports
// what the host sees: when the first frame, the first view's residency, the later group's residency
// and the whole scene's residency arrive, the textured cells of the first view and of the later
// group in a capture at the first frame and at the end, the later group's texture counts as the
// first view becomes resident, and the sketch's own reports. ?mode= picks when the later group loads,
// as the sketch's header describes: all, first-view (the default) or first-frame. ?texture-address=
// query gives the query form of each load's address, which a production build breaks; the page keeps
// the fragment otherwise. The page notes when each sketch report arrives, and in the first-frame mode
// it waits for the sketch's second wave.
import { createEngine, type StartupProgress } from '@null3d/engine';
import { run } from './lib/result';
import type { GroupsAddress, GroupsMode } from './sketches/texture-groups-sketch';

const params = new URLSearchParams(location.search);

/** The scene's textures, and those of the first view's group. */
const TOTAL = 438;
const FIRST_VIEW = 60;
/** The grid of quads that the sketch places, one texture to a cell, row by row from the top left. */
const COLUMNS = 22;
const ROWS = 20;

/** True when the pixel at a place of the capture is the magenta base color of a map not yet drawn. */
function magentaAt(pixels: Uint8Array, width: number, x: number, y: number): boolean {
	const at = 4 * (y * width + x);
	return (
		(pixels[at] as number) > 200 &&
		(pixels[at + 2] as number) > 200 &&
		(pixels[at + 1] as number) < 60
	);
}

/** True when the pixel is the black background, where no quad is. */
function emptyAt(pixels: Uint8Array, width: number, x: number, y: number): boolean {
	const at = 4 * (y * width + x);
	return (pixels[at] as number) + (pixels[at + 1] as number) + (pixels[at + 2] as number) < 30;
}

/**
 * The cells of a capture whose quad draws its map, of the first view's group and of the later one,
 * and those that draw magenta or nothing. Each cell reads its quad's top left quarter, a colored
 * quarter of the map that the magenta base color keeps apart from magenta.
 */
function textured(capture: { width: number; height: number; pixels: Uint8Array }) {
	const counts = { firstView: 0, detail: 0, magenta: 0, empty: 0 };
	for (let k = 0; k < TOTAL; k++) {
		const x = Math.floor(((k % COLUMNS) + 0.3) * (capture.width / COLUMNS));
		const y = Math.floor((Math.floor(k / COLUMNS) + 0.3) * (capture.height / ROWS));
		if (emptyAt(capture.pixels, capture.width, x, y)) counts.empty++;
		else if (magentaAt(capture.pixels, capture.width, x, y)) counts.magenta++;
		else if (k < FIRST_VIEW) counts.firstView++;
		else counts.detail++;
	}
	return counts;
}

run('texture-groups', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const mode = (params.get('mode') ?? 'first-view') as GroupsMode;
	const address = (
		params.get('texture-address') === 'query' ? 'query' : 'fragment'
	) as GroupsAddress;
	const sketchReports: Record<string, unknown> = {};
	/** When each sketch report arrived, in ms from the start. */
	const arrived: Record<string, number> = {};
	let waveDone: () => void = () => {};
	const wave = new Promise<void>((resolve) => {
		waveDone = resolve;
	});
	/** The last texture count of each stage and group, as `onProgress` reported it. */
	const progress: Record<string, { done: number; total: number }> = {};
	const started = performance.now();
	const sinceStart = () => Math.round(performance.now() - started);
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/texture-groups-sketch.ts', import.meta.url),
		sketchData: {
			total: TOTAL,
			firstView: FIRST_VIEW,
			mode,
			address,
			columns: COLUMNS,
			rows: ROWS,
		},
		maxPixelRatio: 1,
		preset: 'low',
		onProgress(stage, figures?: StartupProgress) {
			if (figures?.unit !== 'textures') return;
			progress[`${stage} ${figures.group}`] = { done: figures.done, total: figures.total };
		},
		onSketchMessage(name, data) {
			sketchReports[name] = data;
			arrived[name] = sinceStart();
			if (name === 'wave') waveDone();
		},
	});
	const times: Record<string, number> = {};
	const at = (name: string) => () => {
		times[name] = sinceStart();
	};
	/** The later group's counts as the first view became resident, before any later report. */
	let detailAtFirstView: Record<string, { done: number; total: number }> = {};
	const firstView = engine.resident().then(() => {
		at('firstView')();
		detailAtFirstView = {
			decode: { ...(progress['texture-decode detail'] ?? { done: 0, total: 0 }) },
			upload: { ...(progress['texture-upload detail'] ?? { done: 0, total: 0 }) },
		};
	});
	const detail = engine.resident('detail').then(at('detail'));
	const all = engine.texturesResident.then(at('all'));
	await engine.firstFrame;
	at('firstFrame')();
	const first = await engine.captureFrame();
	await Promise.all([firstView, detail, all, mode === 'first-frame' ? wave : undefined]);
	const last = await engine.captureFrame();
	const engineMode = engine.mode;
	await engine.destroy();
	return {
		mode: engineMode,
		groupsMode: mode,
		times,
		arrived,
		atFirstFrame: { frame: first.frame, ...textured(first) },
		atEnd: { frame: last.frame, ...textured(last) },
		detailAtFirstView,
		progress,
		sketch: sketchReports,
	};
});
