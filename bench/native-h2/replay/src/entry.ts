// The bundle's entry: it puts the benchmark on the global object so that a native app can call it
// after evaluating the self-contained script. The interface is described in ../README.md.

import {
	NATIVE_FIELDS,
	NATIVE_OPS,
	run,
	runCorpus,
	runCorpusJSON,
	runJSON,
	runModes,
	runModesJSON,
	verifyPackedContract,
	version,
	workload,
} from './harness';

(globalThis as unknown as Record<string, unknown>).Null3DReplayBench = {
	run,
	runJSON,
	runModes,
	runModesJSON,
	runCorpus,
	runCorpusJSON,
	verifyPackedContract,
	version,
	workload,
	nativeOps: NATIVE_OPS,
	nativeFields: NATIVE_FIELDS,
};
