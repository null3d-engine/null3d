// Loads the self-contained scene benchmark in a Node process and runs one measurement, then writes
// the result as JSON. The orchestrator starts it once with V8's JIT and once with --jitless.
//
//   node node-worker.cjs <runtime-name> <result-file> <options-json>

const fs = require('node:fs');
const path = require('node:path');

const loadStart = performance.now();
require(path.join(__dirname, 'scene-bench.js'));
const bundleLoadMs = performance.now() - loadStart;

const runtime = process.argv[2] || 'node';
const resultFile = process.argv[3];
const options = JSON.parse(process.argv[4] || '{}');
options.runtime = runtime;

const api = globalThis.Null3DSceneBench;
if (!api || typeof api.run !== 'function') {
	console.error('the benchmark bundle did not publish Null3DSceneBench.run');
	process.exit(1);
}

try {
	const result = JSON.parse(api.run(options));
	result.bundleLoadMs = Math.round(bundleLoadMs * 1000) / 1000;
	if (!resultFile) process.stdout.write(`${JSON.stringify(result)}\n`);
	else fs.writeFileSync(resultFile, `${JSON.stringify(result, null, 1)}\n`);
} catch (error) {
	console.error(error && error.stack ? error.stack : error);
	process.exit(1);
}
