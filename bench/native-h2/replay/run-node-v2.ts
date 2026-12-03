// Measures every replay mode in Node: the JavaScript replay, the v1 numeric hook, the two
// descriptor-consuming hook shapes, and the descriptor corpus. Each runtime and mode runs in its
// own process several times, and the least-interfered result is recorded. It writes
// replay/results-node-v2.json and leaves the frozen results-node.json untouched. Run with:
//   bun bench/native-h2/replay/run-node-v2.ts

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, platform, release } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const replay = join(root, 'replay');
const worker = join(replay, 'node-worker.cjs');
const bundle = join(replay, 'replay-bench.js');
const FRAMES = Number(process.env.REPLAY_FRAMES ?? 300);
const WARMUP = Number(process.env.REPLAY_WARMUP ?? 30);
const REPEATS = Number(process.env.REPLAY_REPEATS ?? 3);
const CORPUS_PASSES = Number(process.env.REPLAY_CORPUS_PASSES ?? 20);
const ATTEMPTS = Number(process.env.REPLAY_ATTEMPTS ?? 3);
const NODE = process.env.REPLAY_NODE ?? 'node';

/** The steady-frame volume the schema and the built-in host produce. */
const EXPECTED_OBJECT_BYTES_PER_FRAME = 40898;
const EXPECTED_PACKED_BYTES_PER_FRAME = 54876;
const EXPECTED_FIELDS_PER_FRAME = 9647;

const MODES = ['js', 'nativeHook', 'nativeObjects', 'nativePacked'] as const;
type Mode = (typeof MODES)[number];
const RUNTIMES = ['node-jit', 'node-jitless'] as const;
type Runtime = (typeof RUNTIMES)[number];

interface Run {
	runtime: string;
	mode: string;
	medianMs: number;
	p95Ms: number;
	meanMs: number;
	commandCount: number;
	drawCallsPerFrame: number;
	skippedDrawsPerFrame: number;
	nativeCallsPerFrame: number;
	nativeCallSink: number;
	nativeFieldCount?: number;
	nativeBytesPerFrame?: number;
	gpuCallsPerFrame: Record<string, number>;
	[key: string]: unknown;
}

interface Corpus {
	callsPerPass: number;
	passes: number;
	object: { cold: { ms: number }; warm: { medianMs: number; p95Ms: number } };
	packed: { cold: { ms: number }; warm: { medianMs: number; p95Ms: number } };
}

function nodeVersion(): string {
	const result = spawnSync(NODE, ['--version'], { encoding: 'utf8' });
	return result.status === 0 ? result.stdout.trim().replace(/^v/, '') : 'unknown';
}

function commit(): string {
	const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
	return result.status === 0 ? result.stdout.trim() : 'unknown';
}

/** The per-method counters, excluding the hook call count and sink that add to the same object. */
function methodCallSum(calls: Record<string, number>): number {
	let sum = 0;
	for (const [key, value] of Object.entries(calls))
		if (key !== 'nativeCalls' && key !== 'nativeSink') sum += value;
	return sum;
}

function measure(runtime: Runtime, mode: Mode, attempt: number): Run {
	const out = join(replay, `results-v2-${runtime}-${mode}-${attempt}.json`);
	const args = [
		...(runtime === 'node-jitless' ? ['--jitless'] : []),
		worker,
		runtime,
		out,
		`${FRAMES}`,
		`${WARMUP}`,
		`${REPEATS}`,
		mode,
		`${CORPUS_PASSES}`,
	];
	const result = spawnSync(NODE, args, { cwd: replay, encoding: 'utf8' });
	if (result.status !== 0)
		throw new Error(
			`the ${runtime} ${mode} run failed with status ${result.status}\n${result.stdout}\n${result.stderr}`,
		);
	return JSON.parse(readFileSync(out, 'utf8')) as Run;
}

function measureCorpus(runtime: Runtime, attempt: number): Corpus {
	const out = join(replay, `results-v2-${runtime}-corpus-${attempt}.json`);
	const args = [
		...(runtime === 'node-jitless' ? ['--jitless'] : []),
		worker,
		runtime,
		out,
		`${FRAMES}`,
		`${WARMUP}`,
		`${REPEATS}`,
		'corpus',
		`${CORPUS_PASSES}`,
	];
	const result = spawnSync(NODE, args, { cwd: replay, encoding: 'utf8' });
	if (result.status !== 0)
		throw new Error(
			`the ${runtime} corpus run failed with status ${result.status}\n${result.stdout}\n${result.stderr}`,
		);
	return JSON.parse(readFileSync(out, 'utf8')) as Corpus;
}

function check(runtime: Runtime, mode: Mode, run: Run): void {
	const problems: string[] = [];
	if (run.commandCount !== 1425) problems.push(`commandCount ${run.commandCount}`);
	if (run.drawCallsPerFrame !== 614) problems.push(`drawCallsPerFrame ${run.drawCallsPerFrame}`);
	if (run.skippedDrawsPerFrame !== 0)
		problems.push(`skippedDrawsPerFrame ${run.skippedDrawsPerFrame}`);
	const expectedCalls = mode === 'js' ? 0 : 1455;
	if (run.nativeCallsPerFrame !== expectedCalls)
		problems.push(`nativeCallsPerFrame ${run.nativeCallsPerFrame}`);
	const sum = methodCallSum(run.gpuCallsPerFrame);
	if (sum !== 1455) problems.push(`per-method call sum ${sum}`);
	if (mode !== 'js' && !(run.nativeCallSink > 0))
		problems.push(`nativeCallSink ${run.nativeCallSink}`);
	if (mode === 'nativeObjects') {
		const expected = EXPECTED_OBJECT_BYTES_PER_FRAME * FRAMES;
		if (run.nativeCallSink !== expected)
			problems.push(`object sink ${run.nativeCallSink}, expected ${expected}`);
		if (run.nativeFieldCount !== EXPECTED_FIELDS_PER_FRAME)
			problems.push(`object fields ${run.nativeFieldCount}`);
	}
	if (mode === 'nativePacked') {
		const expected = EXPECTED_PACKED_BYTES_PER_FRAME * FRAMES;
		if (run.nativeCallSink !== expected)
			problems.push(`packed sink ${run.nativeCallSink}, expected ${expected}`);
		if (run.nativeFieldCount !== EXPECTED_FIELDS_PER_FRAME)
			problems.push(`packed fields ${run.nativeFieldCount}`);
	}
	if (problems.length > 0)
		throw new Error(`the ${runtime} ${mode} result fails its checks: ${problems.join(', ')}`);
}

interface PackedContract {
	word0Written: boolean;
	doctoredRejected: boolean;
}

/** Runs the bundle's packed-header self-check: word 0 holds the op and a doctored word 0 fails. */
function measureContract(runtime: Runtime): PackedContract {
	const out = join(replay, `results-v2-${runtime}-contract.json`);
	const args = [
		...(runtime === 'node-jitless' ? ['--jitless'] : []),
		worker,
		runtime,
		out,
		`${FRAMES}`,
		`${WARMUP}`,
		`${REPEATS}`,
		'contract',
		`${CORPUS_PASSES}`,
	];
	const result = spawnSync(NODE, args, { cwd: replay, encoding: 'utf8' });
	if (result.status !== 0)
		throw new Error(
			`the ${runtime} contract check failed with status ${result.status}\n${result.stdout}\n${result.stderr}`,
		);
	return JSON.parse(readFileSync(out, 'utf8')) as PackedContract;
}

const loadBefore = loadavg().map((value) => Math.round(value * 100) / 100);
const runs: Record<Runtime, Record<Mode, Run>> = {
	'node-jit': {} as Record<Mode, Run>,
	'node-jitless': {} as Record<Mode, Run>,
};
const attempts: Record<string, Run[]> = {};
const corpus: Record<Runtime, Corpus> = {} as Record<Runtime, Corpus>;
const corpusAttempts: Record<Runtime, Corpus[]> = { 'node-jit': [], 'node-jitless': [] };
const contracts = {} as Record<Runtime, PackedContract>;

for (const runtime of RUNTIMES) {
	for (const mode of MODES) {
		const measured: Run[] = [];
		for (let attempt = 0; attempt < ATTEMPTS; attempt++)
			measured.push(measure(runtime, mode, attempt));
		for (const run of measured) check(runtime, mode, run);
		const best = measured.reduce((a, b) => (b.medianMs < a.medianMs ? b : a));
		runs[runtime][mode] = best;
		attempts[`${runtime}-${mode}`] = measured;
	}
	const contract = measureContract(runtime);
	if (!contract.word0Written || !contract.doctoredRejected)
		throw new Error(`the ${runtime} packed contract check failed: ${JSON.stringify(contract)}`);
	contracts[runtime] = contract;
	for (let attempt = 0; attempt < ATTEMPTS; attempt++)
		corpusAttempts[runtime].push(measureCorpus(runtime, attempt));
	const bestCorpus = corpusAttempts[runtime].reduce((a, b) =>
		b.object.warm.medianMs < a.object.warm.medianMs ? b : a,
	);
	corpus[runtime] = bestCorpus;
}

const loadAfter = loadavg().map((value) => Math.round(value * 100) / 100);
const bundleBytes = readFileSync(bundle);
const summary = {
	measuredAt: new Date().toISOString(),
	commit: commit(),
	node: nodeVersion(),
	platform: platform(),
	release: release(),
	arch: process.arch,
	cpu: process.env.REPLAY_CPU ?? cpus()[0]?.model ?? 'unknown',
	loadBefore,
	loadAfter,
	bundle: {
		path: 'bench/native-h2/replay/replay-bench.js',
		bytes: statSync(bundle).size,
		sha256: createHash('sha256').update(bundleBytes).digest('hex'),
	},
	method: {
		frames: FRAMES,
		warmup: WARMUP,
		repeats: REPEATS,
		corpusPasses: CORPUS_PASSES,
		attemptsPerMode: ATTEMPTS,
		selection: 'each runtime and mode runs in several processes; the lowest median is recorded',
		clock: 'performance.now()',
		indirectCopies: true,
		hosts: {
			nativeHook: 'JavaScript stand-in that sums the three numeric arguments',
			nativeObjects: 'the bundle JavaScript reader, which reads every schema field',
			nativePacked: 'the bundle JavaScript reader, which reads every packed word',
		},
	},
	counters: {
		commands: 1425,
		draws: 614,
		skipped: 0,
		hookedCalls: 1455,
	},
	checks: {
		packedContract: contracts,
	},
	runs,
	attempts,
	corpus,
	corpusAttempts,
	limitations: [
		'The mock device does no GPU work: it counts and validates calls only, so the figures are the JavaScript replay cost, not a frame time.',
		'The v2 hosts are JavaScript stand-ins, so their times include the bundle reader, not a native host conversion.',
		'The Node packed reader shares the packer traversal, so it is not an independent decoder; the Android host is. The Node packed time measures the JavaScript pack and read, not a native read rate.',
		'The corpus builds fresh descriptors every pass, so it includes their allocation and polymorphic shape cost.',
		'Node with --jitless is a proxy for JavaScriptCore without a JIT, not the iPhone itself.',
		'The host may run other work; the least-interfered of several attempts is recorded.',
	],
};

const file = join(replay, 'results-node-v2.json');
writeFileSync(file, `${JSON.stringify(summary, null, 1)}\n`);
for (const runtime of RUNTIMES) {
	for (const mode of MODES)
		for (let attempt = 0; attempt < ATTEMPTS; attempt++)
			rmSync(join(replay, `results-v2-${runtime}-${mode}-${attempt}.json`), { force: true });
	for (let attempt = 0; attempt < ATTEMPTS; attempt++)
		rmSync(join(replay, `results-v2-${runtime}-corpus-${attempt}.json`), { force: true });
	rmSync(join(replay, `results-v2-${runtime}-contract.json`), { force: true });
}

console.log(
	`Node ${summary.node}: ` +
		MODES.map((mode) => `${mode} ${runs['node-jit'][mode].medianMs} ms`).join(', ') +
		` (JIT); corpus object ${corpus['node-jit'].object.warm.medianMs} ms, packed ${corpus['node-jit'].packed.warm.medianMs} ms; ` +
		`bundle ${summary.bundle.bytes} bytes ${summary.bundle.sha256.slice(0, 12)}; load ${loadBefore.join('/')} -> ${loadAfter.join('/')}`,
);
