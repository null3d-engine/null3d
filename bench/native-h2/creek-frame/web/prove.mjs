// Shows that the checks of a replay can fail. It breaks a record in several ways, replays each on
// this computer with the native player, and stops with an error when a check accepts a wrong one.
//
//   node bench/native-h2/creek-frame/web/prove.mjs [--record <folder>]
//
// It needs the program of scripts/build-host.sh, and reference.png and reference-later.png of
// reference.mjs in the record's folder.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { judge } from './compare.mjs';
import { loadPng, option, repo } from './page.mjs';

const target = resolve(repo, 'target/native-h2/creek-frame');
const record = resolve(option('--record', resolve(target, 'low')));
const reference = loadPng(resolve(record, 'reference.png'));
const ops = readFileSync(resolve(record, 'trace.jsonl'), 'utf8').trim().split('\n');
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
/** Replays changed calls with the native player. The other files are the record's own. */
function replay(changed) {
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });
	for (const file of ['blobs.bin', 'meta.json'])
		symlinkSync(resolve(record, file), resolve(work, file));
	writeFileSync(resolve(work, 'trace.jsonl'), `${changed.join('\n')}\n`);
	const run = spawnSync(resolve(target, 'creek-frame'), [work, work], { encoding: 'utf8' });
	const text = run.stdout + run.stderr;
	const line = (pattern) =>
		text
			.split('\n')
			.find((each) => pattern.test(each))
			?.slice(0, 160);
	const picture = () => {
		const rgba = readFileSync(resolve(work, 'native.rgba'));
		return { width, height, rgb: rgba.filter((_, i) => i % 4 !== 3) };
	};
	return { passed: run.status === 0, line, picture };
}

const whole = replay(ops);
report(whole.passed, 'the record as it is', whole.line(/^calls/));
expect(true, 'its picture', judge(reference, whole.picture()));

const firstDraw = ops.findIndex((op) => op.startsWith('["draw'));
const less = replay(ops.filter((_, i) => i !== firstDraw));
report(!less.passed, 'one call fewer', less.line(/^calls/));

const none = replay(ops.filter((op) => !op.startsWith('["draw')));
report(!none.passed, 'no draws', none.line(/^calls/));
expect(false, 'the picture of no draws', judge(reference, none.picture()));

const firstTexture = ops.findIndex((op) => op.startsWith('["createTexture"'));
const [, , texture, device] = JSON.parse(ops[firstTexture]);
const UNUSED = 10_000_000;
const invalid = JSON.stringify([
	'createTexture',
	UNUSED,
	{ ...texture, mipLevelCount: 99 },
	device,
]);
const extra = replay([...ops.slice(0, firstTexture), invalid, ...ops.slice(firstTexture)]);
report(
	!extra.passed && !/: 0 /.test(extra.line(/^validation errors/)),
	'an invalid call',
	extra.line(/^validation errors/),
);

const firstShader = ops.findIndex((op) => op.startsWith('["createShaderModule"'));
const broken = replay(
	ops.map((op, i) => (i === firstShader ? op.replace('vec4f', 'no_such_type') : op)),
);
report(!broken.passed, 'a broken shader', broken.line(/^validation errors|^FAILED/));

const unknown = replay(['["noSuchCall",1]', ...ops]);
report(!unknown.passed, 'an unknown call', unknown.line(/^FAILED/));

const unmet = replay(ops.map((op) => op.replace('"label":"cull"', '"label":"cull","unknown":1')));
report(!unmet.passed, 'an unknown field', unmet.line(/^FAILED/));

// --- What the picture is made of ---

// Each texture that a pass can draw to starts magenta. When the picture still passes, no part of
// it was there before the frame's own draws and uploads wrote it.
const RENDER_ATTACHMENT = 16;
const TRANSIENT = 32;
let nextId = UNUSED;
let filled = 0;
const magenta = ops.flatMap((line) => {
	const op = JSON.parse(line);
	if (op[0] !== 'createTexture') return [line];
	const { size, format, usage, mipLevelCount: mips = 1 } = op[2];
	if (!(usage & RENDER_ATTACHMENT) || usage & TRANSIENT || format.startsWith('depth'))
		return [line];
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
	return [line, ...added.map((each) => JSON.stringify(each))];
});
const stained = replay(magenta);
console.log(`info   ${filled} textures start magenta; ${stained.line(/^validation errors/)}`);
expect(true, 'the picture with magenta targets', judge(reference, stained.picture()));

rmSync(work, { recursive: true, force: true });
if (failed) process.exitCode = 1;
