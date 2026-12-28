// Starts the residency groups scene, 438 textures with 60 in the first view's group, and reports
// what the host sees: when the first frame, the first view's residency, the later group's residency
// and the whole scene's residency arrive, the textured cells of the first view and of the later
// group in a capture at the first frame and at the end, the later group's texture counts as the
// first view becomes resident, and the sketch's own reports. ?mode= picks when the later group loads,
// as the sketch's header describes: all, first-view (the default) or first-frame. ?texture-address=
// query gives the query form of each load's address, which a production build breaks when it inlines
// the map; fragment gives the fragment, and the default fits the map: the query for a file and the
// fragment for a data URL. The page notes when each sketch report arrives, and in the first-frame
// mode it waits for the sketch's second wave.
import { createEngine, type StartupProgress } from '@null3d/engine';
import { run } from './lib/result';
import type { GroupsAddress, GroupsMode } from './sketches/texture-groups-sketch';

const params = new URLSearchParams(location.search);

/** The scene's textures, and those of the first view's group. */
const TOTAL = Number(params.get('total')) || 438;
const FIRST_VIEW = Number(params.get('first')) || 60;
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

/** A hash of every pixel of a capture, which two runs that drew the same picture share. */
function pixelHash(capture: { pixels: Uint8Array }): number {
	let hash = 0x811c9dc5;
	for (const byte of capture.pixels) hash = Math.imul(hash ^ byte, 0x01000193);
	return hash >>> 0;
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
	const progressive = params.get('progressive') === '1';
	const holdBackLevels = Number(params.get('holdBack')) || undefined;
	const ktx2 = params.get('ktx2') === '1';
	const memory = params.get('memory') === '1';
	const copies = params.get('copies');
	const uploadBytesPerFrame = Number(params.get('upload')) || undefined;
	const waveEnabled = params.get('wave') !== '0';
	const requestedAddress = params.get('texture-address');
	const address = (
		requestedAddress === 'query' || requestedAddress === 'fragment' ? requestedAddress : 'auto'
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
			progressive,
			holdBackLevels,
			ktx2,
			uploadBytesPerFrame,
			wave: waveEnabled,
		},
		maxPixelRatio: 1,
		preset: 'low',
		keepTextureCopies: copies === 'on' ? true : copies === 'off' ? false : undefined,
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
	const detailFull = engine.resident('detail', { full: true }).then(at('detailFull'));
	const all = engine.texturesResident.then(at('all'));
	await engine.firstFrame;
	at('firstFrame')();
	const first = await engine.captureFrame();
	await Promise.all([
		firstView,
		detail,
		detailFull,
		all,
		mode === 'first-frame' && waveEnabled ? wave : undefined,
	]);
	// The engine's WebAssembly memory keeps the size that it grew to, so this is its peak.
	const wasmBytes = memory ? ((await engine.measure(2)).memory.wasmBytes ?? null) : null;
	const last = await engine.captureFrame();
	const engineMode = engine.mode;
	await engine.destroy();
	return {
		mode: engineMode,
		groupsMode: mode,
		progressive: {
			enabled: progressive,
			holdBackLevels: holdBackLevels ?? (progressive ? 1 : 0),
		},
		times,
		arrived,
		atFirstFrame: { frame: first.frame, ...textured(first) },
		atEnd: { frame: last.frame, ...textured(last) },
		endHash: pixelHash(last),
		wasmBytes,
		detailAtFirstView,
		progress,
		sketch: sketchReports,
	};
});
