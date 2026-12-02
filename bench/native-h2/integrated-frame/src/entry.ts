// The bundle's entry: it puts the integrated frame on the global object so that the simulator app,
// or a Node process for a structural check, can call it after evaluating the classic script.

import { FIGURE_LABEL, run, runResult } from './harness';

(globalThis as unknown as Record<string, unknown>).Null3DIntegratedFrame = {
	run,
	runResult,
	version: '1',
	label: FIGURE_LABEL,
};
