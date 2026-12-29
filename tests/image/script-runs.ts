// The images of the command-line tool's timed script test: one for each state that a script drives
// the input demo through. The spec (cli-script.spec.ts) runs `bunx @null3d/cli shot --script` in the
// repository, and compares each image with its reference here. The runs are not in the manifest,
// which the image page draws: a script's images come from the command itself.
import {
	DEVICE_TOLERANCE,
	type Environment,
	type ImageRun,
	runIn,
	TOLERANCE,
} from '../lib/images.ts';

/** The test's name, which names each image after the state it shows. */
export const SCRIPT_TEST = 'script-demo-input';

/** The states that the input demo's script draws, in time order. */
export const SCRIPT_STATES = ['walked', 'turned', 'painted'] as const;

/** The tier that the script test draws and keeps references on. */
export const SCRIPT_TIER = 'webgl2';

/** The image size that the states draw at. */
export const SCRIPT_SIZE = [320, 180] as const;

/** The time that a state waits for its frame, in the command and in the review. */
export const SCRIPT_TIMEOUT_SECONDS = 120;

/** The page that draws the input demo, at the preset that the real GPU's references use. */
const INPUT_PAGE =
	'/tests/pages/image.html?sketch=/examples/input/sketch.ts&size=320x180&preset=high';

/** The sketch time of each state, in seconds. */
const INPUT_HOLD: Readonly<Record<(typeof SCRIPT_STATES)[number], number>> = {
	walked: 2,
	turned: 3.2,
	painted: 4,
};

/** The states' runs, each with the reference that its image must match. */
export const SCRIPT_RUNS: ImageRun[] = SCRIPT_STATES.map((state) => ({
	id: `${SCRIPT_TEST}-${state}-${SCRIPT_TIER}`,
	test: `${SCRIPT_TEST}-${state}`,
	tier: SCRIPT_TIER,
	path: INPUT_PAGE,
	scene: 'examples/input/sketch.ts',
	hold: INPUT_HOLD[state],
	timeoutSeconds: SCRIPT_TIMEOUT_SECONDS,
	size: SCRIPT_SIZE,
	expect: {},
	reference: { test: `${SCRIPT_TEST}-${state}`, tier: SCRIPT_TIER, devices: [] },
	// The software GPU draws the light preset, which keeps its three states short.
	swiftShaderSwitches: ['preset=low'],
	// The command-line tool draws these, in its own spec rather than the image page. That spec saves
	// a picture without a reference as a candidate, which `images:review` then accepts.
	make: `{ci}NULL3D_PRODUCTION_PAGES=skip bun run test:browser image/cli-script.spec.ts, which saves the new picture as a candidate, then bun run images:review --accept ${SCRIPT_TEST}-${state}`,
	tolerance: TOLERANCE,
	deviceTolerance: DEVICE_TOLERANCE,
}));

/** The page that draws the input demo in `environment`, at the preset that its references use. */
export const scriptPage = (environment: Environment): string =>
	runIn(SCRIPT_RUNS[0] as ImageRun, environment).path;
