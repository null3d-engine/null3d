// The add-ons stop: a park beyond the city's south edge, where each of the engine's add-ons stands
// as an exhibit. The lawn, the pond's basin, the waterfall's ledge and the lamps build with the
// stage. Each exhibit's module, with the add-on it shows, downloads only once the visitor nears the
// park, one exhibit after another, and the page's label over each one shows what it downloaded.
// A tap on a label hides the exhibit or shows it again. The pond's water is the page's one water,
// which the city's stage makes with the river.
import type { Frame, Stage, StageContext } from '../stage.ts';
import { STOP } from '../stops.ts';
import type { Exhibit, ExhibitEnv, ExhibitModule, ParkAir } from './park/exhibit.ts';
import { EXHIBITS, type ExhibitKey, labelId } from './park/labels.ts';
import { buildLawn } from './park/lawn.ts';
import { COUNTS, LITE_COUNTS } from './park/layout.ts';

/** The exhibits that the light scene leaves out: the meadow, the far forest and the scan. */
const HEAVY: ReadonlySet<ExhibitKey> = new Set(['meadow', 'forest', 'scan']);

/** The exhibits in the order they load: the backdrop first, the largest download last. */
const LOADS: readonly (readonly [ExhibitKey, () => Promise<ExhibitModule>])[] = [
	['terrain', () => import('./park/hills.ts')],
	['meadow', () => import('./park/meadow.ts')],
	['forest', () => import('./park/forest.ts')],
	['fire', () => import('./park/fire.ts')],
	['fall', () => import('./park/fall.ts')],
	['car', () => import('./park/car.ts')],
	['screen', () => import('./park/screen.ts')],
	['scan', () => import('./park/scan.ts')],
];

/** The page's message for an exhibit that has loaded, with the bytes its download took. */
export interface ParkLoaded {
	key: ExhibitKey;
	bytes: number;
}

/**
 * The bytes of the resources that this thread fetched from the entry `from` on, as they came over
 * the network: compressed where the server compresses. Files that the engine's job workers fetch
 * themselves, such as an add-on's WebAssembly task, are not counted.
 */
function fetchedSince(from: number): number {
	const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
	let bytes = 0;
	for (let i = from; i < entries.length; i++) {
		const e = entries[i]!;
		bytes += e.encodedBodySize || e.transferSize || e.decodedBodySize || 0;
	}
	return bytes;
}

export async function createPark(sc: StageContext): Promise<Stage> {
	const { scene, ui, quality, page } = sc.ctx;
	performance.setResourceTimingBufferSize?.(4000);
	const lawn = buildLawn(sc);
	lawn.setVisible(false);

	// Each label hangs from a point of its own, which the page binds its button to.
	for (const { key, at } of EXHIBITS) ui.trackLabel(scene.createGroup({ name: labelId(key), position: [...at] }), labelId(key));

	const built = new Map<ExhibitKey, Exhibit>();
	const wanted = new Map<ExhibitKey, boolean>(EXHIBITS.map((e) => [e.key, true]));
	const list: Exhibit[] = [];
	let counts = sc.lite ? LITE_COUNTS : COUNTS[quality.preset];
	quality.onChange(() => {
		counts = sc.lite ? LITE_COUNTS : COUNTS[quality.preset];
		for (const exhibit of built.values()) exhibit.setCounts?.(counts);
	});
	let air: ParkAir | null = null;
	const env: ExhibitEnv = {
		sc,
		get counts() {
			return counts;
		},
		air: () => air,
	};

	// The exhibits load one at a time, so each one's download is its own. Each builds hidden, then
	// shows once its pipelines are ready.
	let loading = false;
	async function loadAll() {
		loading = true;
		for (const [key, load] of LOADS) {
			// A weak device leaves the heaviest add-ons out; their labels never appear.
			if (sc.lite && HEAVY.has(key)) continue;
			try {
				const from = performance.getEntriesByType('resource').length;
				const started = performance.now();
				const module = await load();
				const exhibit = await module.build(env);
				await scene.warmUp();
				if (exhibit.air) air = exhibit.air;
				exhibit.setShown(wanted.get(key) ?? true);
				built.set(key, exhibit);
				list.push(exhibit);
				const loaded: ParkLoaded = { key, bytes: fetchedSince(from) };
				page.post('park', loaded);
				if (import.meta.env.DEV) console.info(`park: ${key} took ${Math.round(performance.now() - started)} ms and ${loaded.bytes} bytes`);
			} catch (error) {
				// One exhibit that fails leaves the others to load.
				console.error(`park: the ${key} exhibit did not load`, error);
			}
		}
	}

	let near = false;
	let night = -1;
	return {
		name: 'park',
		show() {},
		update(frame: Frame) {
			const P = frame.presence;
			// The park can be on screen from the street stop's end to the presets stop's start.
			const isNear = P[STOP.street]! + P[STOP.addons]! + P[STOP.presets]! > 0.001;
			if (isNear && !loading) void loadAll();
			if (isNear !== near) {
				near = isNear;
				lawn.setVisible(near);
			}
			if (near && Math.abs(1 - frame.day - night) > 0.01) {
				night = 1 - frame.day;
				lawn.setNight(night);
			}
			for (const exhibit of list) exhibit.update?.(frame, near);
		},
		lateUpdate(frame: Frame) {
			for (const exhibit of list) exhibit.lateUpdate?.(frame, near);
		},
		message(type, data) {
			if (type !== 'toggle') return;
			const key = data as ExhibitKey;
			const on = !(wanted.get(key) ?? true);
			wanted.set(key, on);
			built.get(key)?.setShown(on);
		},
	};
}
