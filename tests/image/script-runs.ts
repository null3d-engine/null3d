// The images of the command-line tool's timed script test: one for each state that a script drives
// the island showcase through. The spec (cli-script.spec.ts) runs `bunx @null3d/cli shot
// --script` in the repository, and compares each image with its reference here. The runs are not in
// the manifest, which the image page draws: a script's images come from the command itself. The
// owner ruled that the showcase demos are not tested on CI's software GPU (29 Dec), so the real GPU
// keeps these references alone.
import {
	DEVICE_TOLERANCE,
	type Environment,
	type ImageRun,
	runIn,
	TOLERANCE,
} from '../lib/images.ts';

/** The test's name, which names each image after the state it shows. */
export const SCRIPT_TEST = 'script-demo-island';

/** The states that the showcase's script draws, in time order. */
export const SCRIPT_STATES = ['turned', 'walked', 'closer'] as const;

/** The tier that the script test draws and keeps references on. */
export const SCRIPT_TIER = 'webgl2';

/** The image size that the states draw at. */
export const SCRIPT_SIZE = [320, 180] as const;

/**
 * The time that a state waits for its frame, in the command and in the review. A software GPU
 * builds the island's pipelines before it draws the first frame, which takes it past five minutes
 * while the heavy shards share a runner.
 */
export const SCRIPT_TIMEOUT_SECONDS = 600;

/** The page that draws the showcase, at the preset that the real GPU's references use. */
const SHOWCASE_PAGE =
	'/tests/pages/image.html?sketch=/examples/showcase/island/sketch.ts&size=320x180&preset=high';

/** The sketch time of each state, in seconds. */
const SHOWCASE_HOLD: Readonly<Record<(typeof SCRIPT_STATES)[number], number>> = {
	turned: 2,
	walked: 3.5,
	closer: 5,
};

/** The states' runs, each with the reference that its image must match. */
export const SCRIPT_RUNS: ImageRun[] = SCRIPT_STATES.map((state) => ({
	id: `${SCRIPT_TEST}-${state}-${SCRIPT_TIER}`,
	test: `${SCRIPT_TEST}-${state}`,
	tier: SCRIPT_TIER,
	path: SHOWCASE_PAGE,
	scene: 'examples/showcase/island/sketch.ts',
	hold: SHOWCASE_HOLD[state],
	timeoutSeconds: SCRIPT_TIMEOUT_SECONDS,
	size: SCRIPT_SIZE,
	expect: {},
	reference: { test: `${SCRIPT_TEST}-${state}`, tier: SCRIPT_TIER, devices: [] },
	// The showcase is not tested on CI's software GPU (owner ruling, 29 Dec).
	notOnSwiftShader: true,
	// The command-line tool draws these, in its own spec rather than the image page. That spec saves
	// a picture without a reference as a candidate, which `images:review` then accepts.
	make: `NULL3D_PRODUCTION_PAGES=skip bun run test:browser image/cli-script.spec.ts, which saves the new picture as a candidate, then bun run images:review --accept ${SCRIPT_TEST}-${state}`,
	tolerance: TOLERANCE,
	deviceTolerance: DEVICE_TOLERANCE,
}));

/** The page that draws the showcase in `environment`, at the preset that its references use. */
export const scriptPage = (environment: Environment): string =>
	runIn(SCRIPT_RUNS[0] as ImageRun, environment).path;
