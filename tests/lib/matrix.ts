// The cells that a behaviour test runs in: the pairs of a GPU path and a thread mode. A spec whose
// behaviour can depend on both takes `modeCells()` and names no path or mode of its own, so a new
// spec gets the right cells with no choice to make. `matrix.test.ts` fails a spec that loops over
// both by hand (D-523).
//
// The cells hold each thread mode, each GPU path, and the two pairs whose faults show in no other
// pair. A WebGL2 context blocks the thread that draws while a slow GPU works, so a single-threaded
// page on WebGL2 repeats a captured frame, or builds pipelines late, where no other pair does. The
// page's own thread draws on WebGPU beside the page's work, and stalls where a worker does not.
import { defaultEnvironment } from '../../packages/cli/src/browser.js';
import { ENGINE_MODES } from './engine-checks.ts';

/** Whether this run draws with SwiftShader, as every CI run does, its production build tests too. */
export const SOFTWARE_GPU = defaultEnvironment() === 'chromium-swiftshader';

/** The tier that the engine reports for each GPU path that `?gpu=` forces. */
const TIER_OF = { webgl2: 'webgl2', webgpu: 'webgpu', compat: 'webgpu-compat' } as const;
/** A GPU path, as `?gpu=` names it. */
type Path = keyof typeof TIER_OF;
type Mode = (typeof ENGINE_MODES)[number];

/** A GPU path and a thread mode that a test runs in. */
export interface ModeCell<P extends Path = Path> {
	/** The path's name for `?gpu=`. */
	gpu: P;
	/** The tier that the engine reports there. */
	tier: (typeof TIER_OF)[P];
	mode: Mode;
}

/** The thread modes that each GPU path runs on SwiftShader. */
const CELL_MODES: Readonly<Record<Path, readonly Mode['name'][]>> = {
	webgl2: ENGINE_MODES.map(({ name }) => name),
	webgpu: ['pipelined', 'drawing on the main thread'],
	compat: ['pipelined'],
};

export interface CellOptions {
	/** False leaves compatibility mode out, for a check whose code it shares with core WebGPU. */
	compat?: boolean;
	/**
	 * Every pair of core WebGPU or WebGL2 with a thread mode. Only for the tests of a canvas or a
	 * device that passes from one owner to the next, whose faults came in one exact pair each. The
	 * spec needs its reason in `EVERY_PAIR_SPECS`.
	 */
	everyPair?: boolean;
}

/**
 * The cells of a test. A real GPU draws every pair, since it takes seconds there; SwiftShader draws
 * the cells above.
 */
export function modeCells(
	options: CellOptions & { compat: false },
	software?: boolean,
): readonly ModeCell<'webgl2' | 'webgpu'>[];
export function modeCells(options?: CellOptions, software?: boolean): readonly ModeCell[];
export function modeCells(
	{ compat = true, everyPair = false }: CellOptions = {},
	software = SOFTWARE_GPU,
): readonly ModeCell[] {
	return (Object.keys(TIER_OF) as Path[])
		.filter((gpu) => compat || gpu !== 'compat')
		.flatMap((gpu) =>
			ENGINE_MODES.filter(
				({ name }) =>
					!software || (everyPair && gpu !== 'compat') || CELL_MODES[gpu].includes(name),
			).map((mode) => ({ gpu, tier: TIER_OF[gpu], mode })),
		);
}

/** The specs that run every pair of core WebGPU or WebGL2 with a thread mode, each with its reason. */
export const EVERY_PAIR_SPECS: Readonly<Record<string, string>> = {
	'capture.spec.ts':
		'captures back to back repeated a frame on WebGL2 in single-threaded mode alone',
	'failures.spec.ts': 'engines follow one another on one canvas, whose owner differs in each pair',
	'gpu-loss.spec.ts': 'the thread that draws takes a new device or context in each pair',
	'restart.spec.ts':
		'a second start on one canvas failed on WebGL2 alone, in each mode its own way',
	'scene.spec.ts': 'the whole scene goes to a new device on the thread that draws',
	'warm-up.spec.ts':
		'pipelines built before the count opened on WebGL2 in single-threaded mode alone',
};

/** The specs that name a GPU path for each thread mode by hand, each with its reason. */
export const HAND_MADE_SPECS: Readonly<Record<string, string>> = {
	'stats.spec.ts':
		'the overlay shows the threads of each mode on WebGPU, and WebGL2 adds its own figures and the ?stats switch in one mode',
};
