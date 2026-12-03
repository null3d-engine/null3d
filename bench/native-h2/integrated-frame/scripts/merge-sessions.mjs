// Pools the per-frame samples of several device sessions into one result. The iPad driver retains
// about 21 MB per submitted frame, so a long run is killed by the system; each session restarts the
// app and this tool pools their steady-state frames.
//
//   node merge-sessions.mjs session-1.json session-2.json session-3.json

import { readFileSync } from 'node:fs';

function percentile(sorted, fraction) {
	if (sorted.length === 0) return 0;
	const position = (sorted.length - 1) * fraction;
	const lower = Math.floor(position);
	const low = sorted[lower];
	const high = sorted[Math.min(lower + 1, sorted.length - 1)];
	return low + (high - low) * (position - lower);
}

function percentiles(values) {
	const sorted = Float64Array.from(values).sort();
	let sum = 0;
	for (const value of sorted) sum += value;
	return {
		count: sorted.length,
		median: percentile(sorted, 0.5),
		p95: percentile(sorted, 0.95),
		p99: percentile(sorted, 0.99),
		max: sorted.length === 0 ? 0 : sorted[sorted.length - 1],
		min: sorted.length === 0 ? 0 : sorted[0],
		mean: sorted.length === 0 ? 0 : sum / sorted.length,
	};
}

const files = process.argv.slice(2);
if (files.length === 0) {
	process.stderr.write('usage: merge-sessions.mjs <session.json>...\n');
	process.exit(1);
}
const sessions = files.map((file) => JSON.parse(readFileSync(file, 'utf8')));
const first = sessions[0];
const keys = Object.keys(first.raw);

const raw = {};
for (const key of keys) raw[key] = sessions.flatMap((session) => session.raw[key] ?? []);
const frames = raw.scene.length;
const decodeFrames = raw.decodeOnly.length;
const gpuWaitPerFrame = raw.gpuWait.reduce((sum, value) => sum + value, 0) / Math.max(1, frames);

const errorKeys = [
	'validationErrors',
	'recordErrors',
	'word0Errors',
	'payloadErrors',
	'unknownOps',
	'overflowErrors',
	'handleErrors',
	'createFailures',
	'bindGroupFailures',
	'skippedUploads',
];
const native = { ...first.native, frames, setupCallsTotal: 0, setupTotalMs: 0 };
for (const key of errorKeys) native[key] = 0;
for (const session of sessions) {
	for (const key of errorKeys) native[key] += session.native?.[key] ?? 0;
	native.setupCallsTotal += session.native?.setupCalls ?? 0;
	native.setupTotalMs += session.native?.setupTotalMs ?? 0;
}

const merged = {
	version: first.version,
	runtime: first.runtime,
	host: first.host,
	label: first.label,
	sessions: sessions.length,
	frames,
	warmup: first.warmup,
	prime: first.prime,
	decodeFrames,
	n: first.n,
	m: first.m,
	canvas: first.canvas,
	phases: {
		scene: percentiles(raw.scene),
		replay: percentiles(raw.replay),
		replayEngine: percentiles(raw.replayEngine),
		decode: percentiles(raw.decode),
		decodeOnly: percentiles(raw.decodeOnly),
		record: percentiles(raw.record),
		submit: percentiles(raw.submit),
		frame: percentiles(raw.frame),
		gpuWait: percentiles(raw.gpuWait),
	},
	gpuWaitPerFrame,
	raw,
	bridge: first.bridge,
	engine: first.engine,
	native,
	checks: {
		complete: sessions.every((session) => session.checks?.complete === true),
		measuredFrames: frames,
		error: sessions.find((session) => session.checks?.error)?.checks?.error ?? '',
		validationErrors: native.validationErrors,
		recordErrors: native.recordErrors,
	},
	limitations: first.limitations,
};

process.stdout.write(`${JSON.stringify(merged)}\n`);
