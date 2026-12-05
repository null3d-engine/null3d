// A live loading state for tools: the residency groups that a scene has named and the ones whose
// textures are on the GPU, the groups whose loads run, and the pipelines that the engine builds.
// The page writes it on the canvas as `data-null3d-loading`, a JSON text, while a page records its
// shader words or a check drives it, so `null3d shaders record` and `null3d shaders verify` wait for
// a page's loads and pipelines to settle instead of guessing from its word count. The state is read
// each animation frame, because a pipeline build can start and end between two reads: its `builds`
// count only grows, so a tool sees each build and a settle period after the last one.
import { Slot } from '../shared/control';
import { FIRST_VIEW_GROUP } from '../shared/texture-progress';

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

	constructor(
		private readonly canvas: MarkedCanvas,
		private readonly slots: Int32Array,
	) {}

	/** Starts the frame loop that follows the pipeline builds, and writes the state. */
	start(): void {
		if (this.running) return;
		this.running = true;
		this.write();
		if (typeof requestAnimationFrame === 'function') requestAnimationFrame(this.tick);
	}

	/** Stops following the page, and removes its state from the canvas. */
	stop(): void {
		this.running = false;
		this.written = '';
		this.canvas.removeAttribute(LIVE_LOADING_ATTRIBUTE);
	}

	/** Notes a group that a load or a texture named, with the id it took. */
	named(group: string, id: number): void {
		this.names.set(id, group);
		this.write();
	}

	/** Notes that every texture of a group holds its texels on the GPU. */
	resident(group: string): void {
		this.residentGroups.add(group);
		this.write();
	}

	/** Notes the groups whose loads run, with bit `n` for group `n`. */
	loads(loading: number): void {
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
		requestAnimationFrame(this.tick);
	};

	/** Writes the live state on the canvas when the text differs from the one last written. */
	private write(): void {
		if (!this.running) return;
		const named = [...this.names.entries()].sort(([a], [b]) => a - b);
		const groups = named.map(([, group]) => group);
		const resident = named
			.filter(([, group]) => this.residentGroups.has(group))
			.map(([, group]) => group);
		const running = named
			.filter(([id]) => (this.loading & (1 << id)) !== 0)
			.map(([, group]) => group);
		const building = Atomics.load(this.slots, Slot.PipelinesBuilding) !== 0;
		const state: LiveLoadingState = {
			loading: building || running.length > 0 || resident.length < groups.length,
			groups,
			resident,
			running,
			builds: Atomics.load(this.slots, Slot.PipelinesStarted),
			building,
		};
		const text = JSON.stringify(state);
		if (text === this.written) return;
		this.written = text;
		this.canvas.setAttribute(LIVE_LOADING_ATTRIBUTE, text);
	}
}
