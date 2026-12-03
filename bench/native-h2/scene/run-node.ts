// Runs the self-contained scene benchmark in Node twice: with V8's JIT, which stands for the
// browser and for an embedded V8 on Android, and with --jitless, a desktop proxy for the iPhone's
// JavaScriptCore, which has no JIT. It writes scene/results-node.json. Run with:
//   bun bench/native-h2/scene/run-node.ts

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, platform, release } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const scene = join(root, 'scene');
const worker = join(scene, 'node-worker.cjs');
const bundle = join(scene, 'scene-bench.js');
const generated = join(root, 'replay/src/workload.generated.ts');
const NODE = process.env.SCENE_NODE ?? 'node';
const SHAPE = (process.env.SCENE_SHAPE ?? 'move') as 'move' | 'creek';
const STEM = SHAPE === 'move' ? '' : `${SHAPE}-`;

/** The full run: every mode, the N sweep and the command-record delta. */
const JIT_OPTIONS = {
	shape: SHAPE,
	frames: Number(process.env.SCENE_FRAMES ?? 180),
	warmup: Number(process.env.SCENE_WARMUP ?? 45),
	repeats: Number(process.env.SCENE_REPEATS ?? 3),
	n: Number(process.env.SCENE_N ?? (SHAPE === 'creek' ? 67 : 1000)),
	m: Number(process.env.SCENE_M ?? (SHAPE === 'creek' ? 5990 : 4096)),
	detail: SHAPE === 'move',
};

/** The proxy run: fewer frames, but the same modes, sweep and command probe. */
const JITLESS_OPTIONS = {
	...JIT_OPTIONS,
	frames: Math.min(JIT_OPTIONS.frames, 120),
	warmup: Math.min(JIT_OPTIONS.warmup, 30),
	repeats: Math.min(JIT_OPTIONS.repeats, 2),
	detail: true,
};

function nodeVersion(): string {
	const result = spawnSync(NODE, ['--version'], { encoding: 'utf8' });
	return result.status === 0 ? result.stdout.trim().replace(/^v/, '') : 'unknown';
}

function workingTree(): { commit: string; dirty: boolean; changes: number } {
	const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
	const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
	const changes = status.stdout.split('\n').filter(Boolean).length;
	return {
		commit: head.status === 0 ? head.stdout.trim() : 'unknown',
		dirty: changes > 0,
		changes,
	};
}

function sha256(path: string): string {
	try {
		return createHash('sha256').update(readFileSync(path)).digest('hex');
	} catch {
		return 'missing';
	}
}

function measure(runtime: string, jitless: boolean, options: Record<string, unknown>) {
	const out = join(scene, `results-${STEM}${runtime}.json`);
	const args = [...(jitless ? ['--jitless'] : []), worker, runtime, out, JSON.stringify(options)];
	const result = spawnSync(NODE, args, { cwd: scene, encoding: 'utf8' });
	if (result.status !== 0)
		throw new Error(
			`the ${runtime} run failed with status ${result.status}\n${result.stdout}\n${result.stderr}`,
		);
	return JSON.parse(readFileSync(out, 'utf8')) as Record<string, unknown>;
}

const loadBefore = loadavg().map((value) => Math.round(value * 100) / 100);
const tree = workingTree();
const jit = measure('node-jit', false, JIT_OPTIONS);
const jitless = measure('node-jitless', true, JITLESS_OPTIONS);
const loadAfter = loadavg().map((value) => Math.round(value * 100) / 100);

const summary = {
	measuredAt: new Date().toISOString(),
	commit: tree.commit,
	workingTree: { dirty: tree.dirty, changes: tree.changes },
	node: nodeVersion(),
	platform: platform(),
	release: release(),
	arch: process.arch,
	cpu: process.env.SCENE_CPU ?? cpus()[0]?.model ?? 'unknown',
	loadBefore,
	loadAfter,
	bundle: {
		path: 'bench/native-h2/scene/scene-bench.js',
		bytes: statSync(bundle).size,
		sha256: sha256(bundle),
	},
	generatedWorkload: {
		path: 'bench/native-h2/replay/src/workload.generated.ts',
		generator: 'bench/native-h2/tools/make-workload.ts',
		sha256: sha256(generated),
	},
	shape: SHAPE,
	method: {
		clock: 'performance.now()',
		warmupAndMeasuredFramesPerRepeat: true,
		repeats: 'each mode runs its repeats in one process, with fresh runners',
		jit: JIT_OPTIONS,
		jitless: JITLESS_OPTIONS,
		selection:
			SHAPE === 'creek'
				? 'the Creek shape runs the TypeScript mode only; a still scene has no N sweep and no command probe'
				: 'both runs carry every mode, the N sweep and the command-record probe; each figure names its runtime',
		bundleLoad: 'measured as the Node require of the bundle, not a JavaScriptCore parse',
	},
	runs: { 'node-jit': jit, 'node-jitless': jitless },
	limitations: [
		'Every figure is TypeScript plus a JavaScript core stub, never a Rust-core figure.',
		'No drawing thread runs: upload, GPU time and frame pacing are absent. Allocations and garbage collection are not measured.',
		'Node with --jitless is a proxy for JavaScriptCore without a JIT, not the iPhone itself.',
		'The host was shared with other work (see loadBefore and loadAfter).',
	],
};

const file = join(scene, `results-${STEM}node.json`);
writeFileSync(file, `${JSON.stringify(summary, null, 1)}\n`);
rmSync(join(scene, `results-${STEM}node-jit.json`), { force: true });
rmSync(join(scene, `results-${STEM}node-jitless.json`), { force: true });

function headline(result: Record<string, unknown>): string {
	const modes = result.modes as Record<
		string,
		{ busy?: { median: number }; phases?: Record<string, { median: number }> }
	>;
	const ts = modes.ts;
	return `ts busy ${ts?.busy?.median?.toFixed(2) ?? 'n/a'} ms, update ${ts?.phases?.update?.median?.toFixed(2) ?? 'n/a'} ms`;
}

console.log(
	`Node ${summary.node}: JIT ${headline(jit)}; jitless ${headline(jitless)}; ` +
		`load ${loadBefore.join('/')} -> ${loadAfter.join('/')}`,
);
