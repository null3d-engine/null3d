// The bundle's entry: it puts the benchmark on the global object so that a native app can call it
// after evaluating the self-contained script. The interface is described in ../README.md.

import { run, runJSON, version, workload } from './harness';

(globalThis as unknown as Record<string, unknown>).Null3DReplayBench = {
	run,
	runJSON,
	version,
	workload,
};
