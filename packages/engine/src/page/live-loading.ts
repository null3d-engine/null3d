// A live loading state for tools: the residency groups that a scene has named and the ones whose
// textures are on the GPU, the groups whose loads run, and the pipelines that the engine builds.
// The page writes it on the canvas as `data-null3d-loading`, a JSON text, only while a shader tool
// drives the page, so `bunx @null3d/cli shaders record` and `bunx @null3d/cli shaders verify` wait
// for a page's loads and pipelines to settle instead of guessing from its word count. The state is
// read each animation frame, because a pipeline build can start and end between two reads: its
// `builds` count only grows, so a tool sees each build and a settle period after the last one. A
// frame with no change compares a few numbers and makes nothing.
import { frameClockAvailable, requestFrame } from '../host/services/timers';
import { Slot } from '../shared/control';
import { FIRST_VIEW_GROUP } from '../shared/texture-progress';
import type { Switches } from './switches';

/** The canvas attribute that holds the live loading state. */
export const LIVE_LOADING_ATTRIBUTE = 'data-null3d-loading';

/** The live loading state of a page, as `LIVE_LOADING_ATTRIBUTE` holds it. */
export interface LiveLoadingState {
	/** True while a named group is not resident, a load runs, or a pipeline builds. */
	loading: boolean;
	/** Every residency group that a load or a texture of the scene named, in the order it named them. */
	groups: string[];
	/** The groups whose textures all hold their texels on the GPU. */
	resident: string[];
	/** The groups whose loads run, or that wait on the loader's code. */
	running: string[];
	/** The pipelines that the engine started to build since it started. */
	builds: number;
	/** True while a pipeline builds. */
	building: boolean;
}

/** The canvas that the state writes on. */
type MarkedCanvas = Pick<Element, 'setAttribute' | 'removeAttribute'>;

/**
 * Whether a page writes its live loading state: only the shader tools' own switches do, so no
 * benchmark page and no demo runs the frame loop or makes its garbage.
 */
export function writesLiveLoading(
	switches: Pick<Switches, 'permutations' | 'shaderTools'>,
): boolean {
	return switches.permutations === 'record' || switches.shaderTools;
}

/**
 * Follows the page's loads and pipelines, and writes them on the canvas for a tool. A group named
 * by a load or a texture arrives from the sketch thread with its id; the first view's group holds id
 * 0 from the start. The state is written when it changes, and each frame while a read changes it.
 */
export class LiveLoading {
	private readonly names = new Map<number, string>([[0, FIRST_VIEW_GROUP]]);
	private readonly residentGroups = new Set<string>();
	/** The groups whose loads ran at the last message, with bit `n` for group `n`. */
	private loading = 0;
	private running = false;
	private written = '';
	/**
	 * The numbers of the last read, compared in each frame before anything is made. A named group
	 * and a resident group bump their own count, so a message between frames writes the state.
	 */
	private lastBuilds = -1;
	private lastBuilding = false;
	private lastLoading = -1;
	private lastNamed = -1;
	private lastResident = -1;
	private namedCount = 0;
	private residentCount = 0;

	constructor(
		private readonly canvas: MarkedCanvas,
		private readonly slots: Int32Array,
	) {}

	/** Starts the frame loop that follows the pipeline builds, and writes the state. */
	start(): void {
		if (this.running) return;
		this.running = true;
		this.write();
		if (frameClockAvailable()) requestFrame(this.tick);
	}

	/** Stops following the page, and removes its state from the canvas. */
	stop(): void {
		this.running = false;
		this.written = '';
		this.canvas.removeAttribute(LIVE_LOADING_ATTRIBUTE);
	}

	/** Notes a group that a load or a texture named, with the id it took. */
	named(group: string, id: number): void {
		if (this.names.get(id) === group) return;
		this.names.set(id, group);
		this.namedCount++;
		this.write();
	}

	/** Notes that every texture of a group holds its texels on the GPU. */
	resident(group: string): void {
		if (this.residentGroups.has(group)) return;
		this.residentGroups.add(group);
		this.residentCount++;
		this.write();
	}

	/** Notes the groups whose loads run, with bit `n` for group `n`. */
	loads(loading: number): void {
		if (loading === this.loading) return;
		this.loading = loading;
		this.write();
	}

	/** Reads the pipeline state, and writes the state when it changed. */
	refresh(): void {
		this.write();
	}

	/** Reads the pipeline state, and writes the state when it changed. */
	private tick = (): void => {
		if (!this.running) return;
		this.write();
		requestFrame(this.tick);
	};

	/**
	 * Writes the live state on the canvas when it changed. A frame with no change reads two atomic
	 * slots and compares five numbers, so a page that draws steadily makes no array and no text.
	 */
	private write(): void {
		if (!this.running) return;
		const builds = Atomics.load(this.slots, Slot.PipelinesStarted);
		const building = Atomics.load(this.slots, Slot.PipelinesBuilding) !== 0;
		if (
			builds === this.lastBuilds &&
			building === this.lastBuilding &&
			this.loading === this.lastLoading &&
			this.namedCount === this.lastNamed &&
			this.residentCount === this.lastResident
		)
			return;
		this.lastBuilds = builds;
		this.lastBuilding = building;
		this.lastLoading = this.loading;
		this.lastNamed = this.namedCount;
		this.lastResident = this.residentCount;
		const named = [...this.names.entries()].sort(([a], [b]) => a - b);
		const groups = named.map(([, group]) => group);
		const resident = named
			.filter(([, group]) => this.residentGroups.has(group))
			.map(([, group]) => group);
		const running = named
			.filter(([id]) => (this.loading & (1 << id)) !== 0)
			.map(([, group]) => group);
		const state: LiveLoadingState = {
			loading: building || running.length > 0 || resident.length < groups.length,
			groups,
			resident,
			running,
			builds,
			building,
		};
		const text = JSON.stringify(state);
		if (text === this.written) return;
		this.written = text;
		this.canvas.setAttribute(LIVE_LOADING_ATTRIBUTE, text);
	}
}
