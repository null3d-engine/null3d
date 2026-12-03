// The bundle's entry: it puts the benchmark on the global object so that a native app can call it
// after evaluating the self-contained script. `run` returns the result as JSON text.

import { FIGURE_LABEL, run, runResult, VERSION } from './harness';

(globalThis as unknown as Record<string, unknown>).Null3DSceneBench = {
	run,
	runResult,
	version: VERSION,
	label: FIGURE_LABEL,
};
