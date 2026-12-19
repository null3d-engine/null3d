// Runs the wrong-picture and erased-patch controls under a phone's written tile limits.
//
//   node bench/native-h2/creek-frame/web/s24-controls.mjs \
//     --limits bench/native-h2/creek-frame/results/limits-galaxy-s24.json \
//     --out bench/native-h2/creek-frame/results/s24-controls.json
//
// The limits file comes from limits.mjs. The accepted Pixel 9 picture is the reference's
// peer, so it must pass under the limits; every wrong picture must be refused. A record
// without its smallest visible draw and an invalid GPU call test the other checks.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { breaks, readRecord, writeChanged } from './broken.mjs';
import { judge } from './compare.mjs';
import { loadPng, option, repo } from './page.mjs';

const results = resolve(repo, 'bench/native-h2/creek-frame/results');
const target = resolve(repo, 'target/native-h2/creek-frame');
const limitsPath = resolve(option('--limits', resolve(results, 'limits-galaxy-s24.json')));
const referencePath = resolve(
	option('--reference', resolve(results, 'reference-chrome-pixel9.png')),
);
const picturePath = resolve(option('--picture', resolve(results, 'pixel9-app-low.png')));
const record = resolve(option('--record', resolve(target, 'low')));
const pinnedRecord = resolve(option('--pinned-record', resolve(target, 'low-pinned')));
const out = resolve(option('--out', resolve(results, 's24-controls.json')));
const laterPath = resolve(option('--later', resolve(target, 'low/reference-later.png')));
const player = resolve(target, 'creek-frame');
const limits = JSON.parse(readFileSync(limitsPath, 'utf8'));
const reference = loadPng(referencePath);
const picture = loadPng(picturePath);
const { width, height, rgb } = reference;

const verdict = (wanted, name, result) => {
	const right = result.passed === wanted;
	console.log(`${right ? 'right' : 'WRONG'}  ${name}: ${result.text}`);
	return { wanted, passed: result.passed, right, text: result.text };
};

const made = (value) => ({ width, height, rgb: Buffer.from(rgb.map((_, i) => value(i))) });
const black = made(() => 0);
const controls = {};
controls.referenceItself = verdict(
	true,
	'the reference itself',
	judge(reference, reference, limits),
);
controls.namedPicture = verdict(
	true,
	'the accepted Pixel 9 picture',
	judge(reference, picture, limits),
);
controls.black = verdict(false, 'a black picture', judge(reference, black, limits));
controls.blackVersusBlack = verdict(false, 'black against black', judge(black, black, limits));
controls.redBlueSwap = verdict(
	false,
	'red and blue swapped',
	judge(
		reference,
		made((i) => rgb[i + 2 - 2 * (i % 3)]),
		limits,
	),
);
controls.onePixelShift = verdict(
	false,
	'a shift of one pixel',
	judge(
		reference,
		made((i) => rgb[i < 3 ? i : i - 3]),
		limits,
	),
);
if (!existsSync(laterPath)) throw new Error(`no later frame at ${laterPath}`);
controls.frameOneStepLater = verdict(
	false,
	'the frame one step later',
	judge(reference, loadPng(laterPath), limits),
);

function replayRecord(name, folder, changed) {
	writeChanged(folder, resolve(target, `s24-${name}`), changed);
	const run = spawnSync(player, [resolve(target, `s24-${name}`), resolve(target, `s24-${name}`)], {
		encoding: 'utf8',
	});
	const text = run.stdout + run.stderr;
	const line = (pattern) =>
		text
			.split('\n')
			.find((each) => pattern.test(each))
			?.slice(0, 200);
	const errors = /^validation errors: (\d+)/m.exec(text);
	const counts = line(/^calls:/);
	const stopped = line(/^FAILED/);
	const rgba = readFileSync(resolve(target, `s24-${name}`, 'native.rgba'));
	return {
		folder,
		stopped,
		validationErrors: errors ? Number(errors[1]) : null,
		counts: counts ?? null,
		picture: { width, height, rgb: rgba.filter((_, i) => i % 4 !== 3) },
	};
}

// A record without the mesh draw of its bloom pass: the only draw in that pass.
function bloomDrawAt(folder) {
	const ops = readRecord(folder).ops;
	let pass = null;
	for (const op of ops) {
		if (op[0] !== 'createRenderPipeline' || op[2].label !== 'bloom') continue;
		for (const each of ops) if (each[0] === 'setPipeline' && each[2].$ === op[1]) pass = each[1];
	}
	return ops.findIndex((op) => op[0] === 'draw' && op[1] === pass);
}
const pinnedParts = readRecord(pinnedRecord);
const bloomDraw = bloomDrawAt(pinnedRecord);
if (bloomDraw < 0) throw new Error('no bloom draw in the record');
const bloom = replayRecord('bloom-draw-removed', pinnedRecord, {
	ops: pinnedParts.ops.filter((_, i) => i !== bloomDraw),
});
const bloomReference = loadPng(resolve(pinnedRecord, 'web.png'));
controls.bloomDrawRemoved = {
	line: bloomDraw + 1,
	validationErrors: bloom.validationErrors,
	counts: bloom.counts,
	stopped: bloom.stopped,
	picture: judge(bloomReference, bloom.picture, limits),
	right: bloom.counts?.includes('DIFFERENT') === true && bloom.validationErrors === 0,
	text: bloom.counts ?? bloom.stopped ?? 'no count line',
};
console.log(
	`bloom draw removed: ${controls.bloomDrawRemoved.right ? 'right' : 'WRONG'}  ${controls.bloomDrawRemoved.text}; ${controls.bloomDrawRemoved.picture.text}`,
);
if (bloom.stopped) controls.bloomDrawRemoved.text = bloom.stopped;

// An invalid GPU call: the replay must report at least one validation error.
const invalid = replayRecord(
	'invalid-call',
	record,
	breaks['invalid-call'].change(readRecord(record)),
);
controls.invalidCall = {
	validationErrors: invalid.validationErrors,
	counts: invalid.counts,
	stopped: invalid.stopped,
	right: (invalid.validationErrors ?? 0) > 0,
	text: invalid.stopped ?? `${invalid.validationErrors} validation errors`,
};
console.log(
	`invalid GPU call: ${controls.invalidCall.right ? 'right' : 'WRONG'}  ${controls.invalidCall.text}`,
);

// Erased square patches: set each patch black in the accepted picture and judge it.
const GRID = 24;
controls.erasedPatches = {};
for (const size of [8, 16, 24]) {
	let accepted = 0;
	let refused = 0;
	const acceptedAt = [];
	for (let y = 0; y + size <= height; y += GRID) {
		for (let x = 0; x + size <= width; x += GRID) {
			const changed = Buffer.from(picture.rgb);
			for (let row = 0; row < size; row++) {
				const from = ((y + row) * width + x) * 3;
				changed.fill(0, from, from + size * 3);
			}
			const result = judge(reference, { width, height, rgb: changed }, limits);
			if (result.passed) {
				accepted++;
				acceptedAt.push([x, y]);
			} else refused++;
		}
	}
	controls.erasedPatches[size] = {
		positions: accepted + refused,
		accepted,
		refused,
		acceptedPercent: (100 * accepted) / (accepted + refused),
		acceptedAt: acceptedAt.slice(0, 50),
	};
	console.log(
		`erased ${size} x ${size} patches: ${accepted} accepted, ${refused} refused of ${accepted + refused} (${((100 * accepted) / (accepted + refused)).toFixed(1)}%)`,
	);
}

// Small dark patches may stay within the widened limits; the counts are recorded, not a pass/fail.
const right = [
	'referenceItself',
	'namedPicture',
	'black',
	'blackVersusBlack',
	'redBlueSwap',
	'onePixelShift',
	'frameOneStepLater',
	'bloomDrawRemoved',
	'invalidCall',
].every((name) => controls[name].right);
rmSync(resolve(target, 's24-bloom-draw-removed'), { recursive: true, force: true });
rmSync(resolve(target, 's24-invalid-call'), { recursive: true, force: true });
writeJson(out, {
	limits: {
		file: relative(repo, limitsPath),
		whole: limits.whole,
		raisedTiles: limits.tiles.filter((tile) => tile.share > 0.01 || tile.mean > 1).length,
	},
	reference: relative(repo, referencePath),
	picture: relative(repo, picturePath),
	record: relative(repo, record),
	right,
	controls,
});
console.log(
	`limits ${relative(repo, limitsPath)}; ${right ? 'all controls right' : 'CONTROLS FAILED'}; wrote ${relative(repo, out)}`,
);
if (!right) process.exitCode = 1;
