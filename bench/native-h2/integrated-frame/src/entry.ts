// The bundle's entry: it puts the integrated frame on the global object so that the iOS host, or a
// Node process for a structural check, can call it after evaluating the classic script.

import { begin, chunk, FIGURE_LABEL, finish, run, runResult } from './harness';

(globalThis as unknown as Record<string, unknown>).Null3DIntegratedFrame = {
	run,
	runResult,
	begin,
	chunk,
	finish,
	version: '1',
	label: FIGURE_LABEL,
};
