// Loads the self-contained benchmark in a Node process and runs one measurement, then writes the
// result as JSON. The orchestrator starts it once per runtime and mode.
//
//   node node-worker.cjs <runtime-name> <result-file> [frames] [warmup] [repeats] [mode] [corpus-passes]
//
// mode is one of js, nativeHook, nativeObjects, nativePacked or corpus. The v1 host sums its three
// arguments; the v2 modes use the bundle's JavaScript reader unless a host is installed.

const fs = require('node:fs');
const path = require('node:path');

require(path.join(__dirname, 'replay-bench.js'));

const runtime = process.argv[2] || 'node';
const resultFile = process.argv[3];
const frames = Number(process.argv[4] || 300);
const warmup = Number(process.argv[5] || 30);
const repeats = Number(process.argv[6] || 3);
const mode = process.argv[7] || 'js';
const corpusPasses = Number(process.argv[8] || 20);

const api = globalThis.Null3DReplayBench;
if (!api || typeof api.run !== 'function') {
	console.error('the benchmark bundle did not publish Null3DReplayBench.run');
	process.exit(1);
}

try {
	let result;
	if (mode === 'corpus') {
		result = api.runCorpus({ corpusPasses });
	} else if (mode === 'contract') {
		result = api.verifyPackedContract();
	} else {
		if (mode === 'nativeHook')
			globalThis.__h2NativeCall = (op, a, b, c) =>
				(Number(a) || 0) + (Number(b) || 0) + (Number(c) || 0);
		result = api.run({ frames, warmup, repeats, runtime, mode });
	}
	if (!resultFile) {
		process.stdout.write(`${JSON.stringify(result)}\n`);
	} else {
		fs.writeFileSync(resultFile, `${JSON.stringify(result, null, 1)}\n`);
	}
} catch (error) {
	console.error(error && error.stack ? error.stack : error);
	process.exit(1);
}
