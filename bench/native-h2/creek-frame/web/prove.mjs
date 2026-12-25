// Shows that the checks of a replay can fail. It breaks a record in several ways, replays each on
// this computer with the native player, and stops with an error when a check accepts a wrong one.
//
//   node bench/native-h2/creek-frame/web/prove.mjs [--record <folder>]
//
// It needs the program of scripts/build-host.sh, reference.png and reference-later.png of
// reference.mjs in the record's folder, and the pinned copy of pin.mjs.

import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { breaks, readRecord, writeChanged } from './broken.mjs';
import { judge } from './compare.mjs';
import { loadPng, option, repo } from './page.mjs';

const target = resolve(repo, 'target/native-h2/creek-frame');
const record = resolve(option('--record', resolve(target, 'low')));
const reference = loadPng(resolve(record, 'reference.png'));
const { width, height, rgb } = reference;
let failed = false;

function report(right, name, text) {
	if (!right) failed = true;
	console.log(`${right ? 'right' : 'WRONG'}  ${name}: ${text}`);
}
function expect(wanted, name, verdict) {
	report(verdict.passed === wanted, name, verdict.text);
}

// --- The comparison of pictures ---

const made = (value) => ({ width, height, rgb: Buffer.from(rgb.map((_, i) => value(i))) });
const black = made(() => 0);
expect(true, 'the reference itself', judge(reference, reference));
expect(false, 'a black picture', judge(reference, black));
expect(false, 'black compared with black', judge(black, black));
expect(
	false,
	'red and blue swapped',
	judge(
		reference,
		made((i) => rgb[i + 2 - 2 * (i % 3)]),
	),
);
expect(
	false,
	'a shift of one pixel',
	judge(
		reference,
		made((i) => rgb[i < 3 ? i : i - 3]),
	),
);
expect(
	false,
	'the frame one step later',
	judge(reference, loadPng(resolve(record, 'reference-later.png'))),
);

// --- The replay ---

const work = resolve(target, 'prove');
/** Replays changed calls with the native player, and judges errors, counts and picture apart. */
function replay(changed) {
	writeChanged(record, work, changed);
	const run = spawnSync(resolve(target, 'creek-frame'), [work, work], { encoding: 'utf8' });
	const text = run.stdout + run.stderr;
	const line = (pattern) =>
		text
			.split('\n')
			.find((each) => pattern.test(each))
			?.slice(0, 160);
	const stopped = line(/^FAILED/);
	if (stopped) return { errors: { passed: false, text: stopped } };
	const rgba = readFileSync(resolve(work, 'native.rgba'));
	const picture = { width, height, rgb: rgba.filter((_, i) => i % 4 !== 3) };
	const errors = line(/^validation errors/);
	const counts = line(/^calls/);
	return {
		errors: { passed: /: 0 /.test(errors), text: errors },
		counts: { passed: /: equal/.test(counts), text: counts },
		picture: judge(reference, picture),
	};
}

const parts = readRecord(record);
const whole = replay(parts);
for (const [name, result] of Object.entries(whole))
	expect(true, `the record as it is, ${name}`, result);
for (const [name, { seen, change }] of Object.entries(breaks)) {
	const results = replay(change(parts));
	expect(false, `${name}, ${seen}`, results[seen]);
	const others = Object.entries(results).filter(([result]) => result !== seen);
	for (const [result, { passed }] of others)
		console.log(`info     its ${result}: ${passed ? 'passed' : 'refused'}`);
}

// A pinned copy overwrites what the culling shader wrote, so it hides broken culling. This is why
// no run is accepted by one.
const pinnedRecord = `${record}-pinned`;
const pinned = replayPinned();
console.log(`info   broken culling in the pinned copy: ${pinned.text}`);
function replayPinned() {
	writeChanged(pinnedRecord, work, breaks.culling.change(readRecord(pinnedRecord)));
	spawnSync(resolve(target, 'creek-frame'), [work, work]);
	const rgba = readFileSync(resolve(work, 'native.rgba'));
	return judge(reference, { width, height, rgb: rgba.filter((_, i) => i % 4 !== 3) });
}

// --- What the picture is made of ---

// Each texture that a pass can draw to starts magenta. When the picture still passes, no part of
// it was there before the frame's own draws and uploads wrote it.
const RENDER_ATTACHMENT = 16;
const TRANSIENT = 32;
let nextId = 10_000_000;
let filled = 0;
const magenta = parts.ops.flatMap((op) => {
	if (op[0] !== 'createTexture') return [op];
	const { size, format, usage, mipLevelCount: mips = 1 } = op[2];
	if (!(usage & RENDER_ATTACHMENT) || usage & TRANSIENT || format.startsWith('depth')) return [op];
	filled++;
	const layers = (Array.isArray(size) ? size[2] : size.depthOrArrayLayers) ?? 1;
	const encoder = nextId++;
	const added = [['createCommandEncoder', encoder, {}, op[3]]];
	for (let layer = 0; layer < layers; layer++)
		for (let mip = 0; mip < mips; mip++) {
			const [view, pass] = [nextId++, nextId++];
			const shown = {
				dimension: '2d',
				baseMipLevel: mip,
				mipLevelCount: 1,
				baseArrayLayer: layer,
				arrayLayerCount: 1,
			};
			const target = {
				view: { $: view },
				loadOp: 'clear',
				storeOp: 'store',
				clearValue: { r: 1, g: 0, b: 1, a: 1 },
			};
			added.push(
				['createView', view, op[1], shown],
				['beginRenderPass', pass, encoder, { colorAttachments: [target] }],
				['end', pass],
			);
		}
	const commands = nextId++;
	added.push(['finish', commands, encoder], ['submit', [commands]]);
	return [op, ...added];
});
const stained = replay({ ops: magenta });
console.log(`info   ${filled} textures start magenta`);
expect(true, 'magenta targets, errors', stained.errors);
expect(true, 'magenta targets, picture', stained.picture);

rmSync(work, { recursive: true, force: true });
if (failed) process.exitCode = 1;
