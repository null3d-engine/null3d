// Runs the self-contained replay benchmark in Node twice: with V8's JIT, which stands for the
// browser and for an embedded V8 on Android, and with --jitless, a desktop proxy for the iPhone's
// JavaScriptCore, which has no JIT. Each run warms up then measures 300 frames, three times over.
// It writes replay/results-node.json. Run with:
//   bun bench/native-h2/replay/run-node.ts

import { spawnSync } from 'node:child_process';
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
/** The Node binary to measure. This orchestrator runs in Bun, whose execPath is Bun itself. */
const NODE = process.env.REPLAY_NODE ?? 'node';
/**
 * Full measurements per runtime. The host may run other work at the same time, so each runtime is
 * measured a few times in separate processes and the least-interfered run is recorded. Every
 * attempt is kept in the result.
 */
const ATTEMPTS = Number(process.env.REPLAY_ATTEMPTS ?? 3);

interface Run {
	runtime: string;
	medianMs: number;
	p95Ms: number;
	meanMs: number;
	commandCount: number;
	[key: string]: unknown;
}

function nodeVersion(): string {
	const result = spawnSync(NODE, ['--version'], { encoding: 'utf8' });
	return result.status === 0 ? result.stdout.trim().replace(/^v/, '') : 'unknown';
}

function commit(): string {
	const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
	return result.status === 0 ? result.stdout.trim() : 'unknown';
}

function measure(runtime: string, jitless: boolean, attempt: number): Run {
	const out = join(replay, `results-${runtime}-${attempt}.json`);
	const args = [
		...(jitless ? ['--jitless'] : []),
		worker,
		runtime,
		out,
		`${FRAMES}`,
		`${WARMUP}`,
		`${REPEATS}`,
	];
	const result = spawnSync(NODE, args, { cwd: replay, encoding: 'utf8' });
	if (result.status !== 0) {
		throw new Error(
			`the ${runtime} run failed with status ${result.status}\n${result.stdout}\n${result.stderr}`,
		);
	}
	return JSON.parse(readFileSync(out, 'utf8')) as Run;
}

/** Runs each attempt in its own process and keeps the one with the lowest median. */
function measureBest(runtime: string, jitless: boolean): { best: Run; attempts: Run[] } {
	const attempts: Run[] = [];
	for (let attempt = 0; attempt < ATTEMPTS; attempt++)
		attempts.push(measure(runtime, jitless, attempt));
	const best = attempts.reduce((a, b) => (b.medianMs < a.medianMs ? b : a));
	return { best, attempts };
}

const loadBefore = loadavg().map((value) => Math.round(value * 100) / 100);
const jit = measureBest('node-jit', false);
const jitless = measureBest('node-jitless', true);
const loadAfter = loadavg().map((value) => Math.round(value * 100) / 100);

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
	},
	method: {
		frames: FRAMES,
		warmup: WARMUP,
		repeats: REPEATS,
		attemptsPerRuntime: ATTEMPTS,
		selection: 'each runtime runs in several processes; the lowest median is recorded',
		clock: 'performance.now()',
		directDrawListReplayOnly: true,
		indirectCopies: true,
	},
	runs: { 'node-jit': jit.best, 'node-jitless': jitless.best },
	attempts: { 'node-jit': jit.attempts, 'node-jitless': jitless.attempts },
	jitlessOverJit: {
		median: Math.round((jitless.best.medianMs / jit.best.medianMs) * 100) / 100,
		p95: Math.round((jitless.best.p95Ms / jit.best.p95Ms) * 100) / 100,
	},
	limitations: [
		'The mock device does no GPU work: it counts and validates calls only, so the figures are the JavaScript replay cost, not a frame time.',
		'The replay is measured alone: no scene update, no Rust core, no native WebGPU binding and no GPU time.',
		'The shaders are one stub variant at permutation word 0, since the replay never reads shader text.',
		'Node with --jitless is a proxy for JavaScriptCore without a JIT, not the iPhone itself.',
		'The host was shared with other work (see loadBefore and loadAfter); the least-interfered of several attempts is recorded, so the figures are an upper bound under that load.',
	],
};

const file = join(replay, 'results-node.json');
writeFileSync(file, `${JSON.stringify(summary, null, 1)}\n`);
// The attempts' own files are folded into the summary above.
for (const runtime of ['node-jit', 'node-jitless'])
	for (let attempt = 0; attempt < ATTEMPTS; attempt++)
		rmSync(join(replay, `results-${runtime}-${attempt}.json`), { force: true });

console.log(
	`Node ${summary.node}: JIT median ${jit.best.medianMs} ms, p95 ${jit.best.p95Ms} ms; ` +
		`jitless median ${jitless.best.medianMs} ms, p95 ${jitless.best.p95Ms} ms; ` +
		`${jit.best.commandCount} commands per frame; load ${loadBefore.join('/')} -> ${loadAfter.join('/')}`,
);
