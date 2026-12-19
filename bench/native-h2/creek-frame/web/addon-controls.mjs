// Runs the wrong-picture controls for a Galaxy S24 add-on frame under its written limits.
//
//   node bench/native-h2/creek-frame/web/addon-controls.mjs \
//     --limits <limits.json> --reference <pixel9.png> --picture <s24.png> \
//     --later <reference-later.png> --run-record <s24-run.json> \
//     --invalid-call <s24-invalid-call.json> --pinned-record <pinned-folder> \
//     --draw-line <line> --label "the Galaxy S24 terrain picture" --out <controls.json>
//
// The reference is the Pixel 9 picture of the same frame, which must first pass its own Chrome
// reference. The picture is the Galaxy S24 capture of that frame. The controls use the written
// limits file that was set from the emulator and Pixel 9 pictures before the phone run. Black,
// swapped, shifted, later-frame and smallest-draw-removed pictures must all be refused, and the
// invalid GPU call must report at least one validation error without changing the accepted picture.
// The later frame is Chrome's picture on the same Pixel 9 at hold 1.0166667.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { readRecord, writeChanged } from './broken.mjs';
import { judge, measure } from './compare.mjs';
import { loadPng, option, repo } from './page.mjs';

const target = resolve(repo, 'target/native-h2/creek-frame');
const limitsPath = resolve(option('--limits'));
const referencePath = resolve(option('--reference'));
const picturePath = resolve(option('--picture'));
const laterPath = resolve(option('--later'));
const runPath = resolve(option('--run-record'));
const invalidCallPath = resolve(option('--invalid-call'));
const pinnedRecord = resolve(option('--pinned-record'));
const drawLine = Number(option('--draw-line'));
const out = resolve(option('--out'));
const label = option('--label', 'the Galaxy S24 picture');
const erasedPatches = process.argv.includes('--erased-patches');
for (const [name, value] of [
	['--limits', option('--limits')],
	['--reference', option('--reference')],
	['--picture', option('--picture')],
	['--later', option('--later')],
	['--run-record', option('--run-record')],
	['--invalid-call', option('--invalid-call')],
	['--pinned-record', option('--pinned-record')],
	['--out', option('--out')],
]) {
	if (!value) throw new Error(`${name} is required`);
}
if (!Number.isInteger(drawLine) || drawLine < 1)
	throw new Error('--draw-line takes a positive line number');
if (!existsSync(limitsPath)) throw new Error(`no limits file at ${limitsPath}`);
if (!existsSync(laterPath)) throw new Error(`no later frame at ${laterPath}`);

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
	'the Pixel 9 picture against itself',
	judge(reference, reference, limits),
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
controls.frameOneStepLater = verdict(
	false,
	'the frame one step later',
	judge(reference, loadPng(laterPath), limits),
);

const phone = judge(reference, picture, limits);
console.log(`${phone.passed ? 'PASS' : 'REFUSED'}  ${label}: ${phone.text}`);

const drawInfoPath = resolve(pinnedRecord, 'draws.json');
if (!existsSync(drawInfoPath))
	throw new Error(`no draw table at ${drawInfoPath}; run smallest-draw.mjs on the record first`);
const drawInfo = JSON.parse(readFileSync(drawInfoPath, 'utf8')).find(
	(draw) => draw.line === drawLine,
);
if (!drawInfo) throw new Error(`the draw table names no line ${drawLine}`);
if (!drawInfo.changed) throw new Error(`line ${drawLine} does not change the picture`);
const pinnedParts = readRecord(pinnedRecord);
const removedFolder = resolve(target, 's24-addon-draw-removed');
writeChanged(pinnedRecord, removedFolder, {
	ops: pinnedParts.ops.filter((_, i) => i !== drawLine - 1),
});
const player = resolve(target, 'creek-frame');
const run = spawnSync(player, [removedFolder, removedFolder], { encoding: 'utf8' });
const text = run.stdout + run.stderr;
const line = (pattern) =>
	text
		.split('\n')
		.find((each) => pattern.test(each))
		?.slice(0, 200);
const errors = /^validation errors: (\d+)/m.exec(text);
const counts = line(/^calls:/);
const stopped = line(/^FAILED/);
const rgba = readFileSync(resolve(removedFolder, 'native.rgba'));
const removedPicture = { width, height, rgb: rgba.filter((_, i) => i % 4 !== 3) };
const removedReference = loadPng(resolve(pinnedRecord, 'web.png'));
const removedJudged = judge(removedReference, removedPicture, limits);
controls.smallestDrawRemoved = {
	line: drawLine,
	call: drawInfo.call,
	pass: drawInfo.pass,
	pixelsChanged: drawInfo.changed,
	pastThreshold: drawInfo.clear,
	maxDifference: drawInfo.max,
	drawsTableVerdict: drawInfo.verdict,
	record: relative(repo, pinnedRecord),
	reference: relative(repo, resolve(pinnedRecord, 'web.png')),
	validationErrors: errors ? Number(errors[1]) : null,
	counts: counts ?? null,
	stopped: stopped ?? null,
	picture: removedJudged,
	right:
		counts?.includes('DIFFERENT') === true &&
		errors !== null &&
		Number(errors[1]) === 0 &&
		!removedJudged.passed,
	text: stopped ?? counts ?? 'no count line',
};
console.log(
	`smallest draw removed: ${controls.smallestDrawRemoved.right ? 'right' : 'WRONG'}  ${controls.smallestDrawRemoved.text}; line ${drawLine} changes ${drawInfo.changed} pixels; ${removedJudged.text}`,
);
rmSync(removedFolder, { recursive: true, force: true });

if (!existsSync(invalidCallPath))
	throw new Error(`no invalid GPU call result at ${invalidCallPath}`);
const invalidCall = JSON.parse(readFileSync(invalidCallPath, 'utf8'));
const logPath = resolve(repo, invalidCall.log);
if (!existsSync(logPath)) throw new Error(`no invalid GPU call log at ${logPath}`);
const logText = readFileSync(logPath, 'utf8');
const marker = 'NULL3D_CREEK_CONTROL ';
const controlLine = logText.split('\n').find((entry) => entry.includes(marker));
let logControl = null;
if (controlLine) {
	try {
		logControl = JSON.parse(controlLine.slice(controlLine.indexOf(marker) + marker.length).trim());
	} catch {
		logControl = null;
	}
}
const logControlOk = /NULL3D_CREEK_CONTROL_OK control=invalid-gpu-call/.test(logText);
if (!existsSync(runPath)) throw new Error(`no live run record at ${runPath}`);
const runRecord = JSON.parse(readFileSync(runPath, 'utf8'));
const recordedPngSha256 = runRecord.native?.pngSha256;
const recordedRgbaSha256 = runRecord.native?.rgbaSha256;
if (typeof recordedPngSha256 !== 'string' || typeof recordedRgbaSha256 !== 'string')
	throw new Error(`the run record ${runPath} names no picture PNG and RGBA hashes`);
const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const pictureSha256 = sha256File(picturePath);
const pictureRgba = Buffer.alloc(width * height * 4);
for (let i = 0, j = 0; j < picture.rgb.length; i += 4, j += 3) {
	pictureRgba[i] = picture.rgb[j];
	pictureRgba[i + 1] = picture.rgb[j + 1];
	pictureRgba[i + 2] = picture.rgb[j + 2];
	pictureRgba[i + 3] = 255;
}
const pictureRgbaSha256 = createHash('sha256').update(pictureRgba).digest('hex');
const pictureRelative = relative(repo, picturePath);
const capturedPath = invalidCall.capturedPicture
	? resolve(repo, invalidCall.capturedPicture)
	: undefined;
const capturedMatches =
	capturedPath !== undefined &&
	existsSync(capturedPath) &&
	sha256File(capturedPath) === recordedPngSha256;
const pictureUnchanged =
	runRecord.native?.picture === pictureRelative &&
	invalidCall.picture === pictureRelative &&
	pictureSha256 === recordedPngSha256 &&
	pictureRgbaSha256 === recordedRgbaSha256 &&
	pictureSha256 === invalidCall.pictureSha256AtRun &&
	invalidCall.passedPictureSha256 === recordedPngSha256 &&
	invalidCall.pictureRgbaSha256AtRun === pictureRgbaSha256 &&
	invalidCall.passedPictureRgbaSha256 === pictureRgbaSha256 &&
	invalidCall.pictureUnchanged === true &&
	capturedMatches;
const validationErrors = Number.isInteger(logControl?.validationErrors)
	? logControl.validationErrors
	: 0;
const detected = logControl?.detected === true && validationErrors > 0;
const rightInvalidCall =
	logControl?.control === 'invalid-gpu-call' &&
	validationErrors > 0 &&
	detected &&
	logControl?.errorName === 'GPUValidationError' &&
	logControlOk &&
	pictureUnchanged &&
	invalidCall.control?.control === 'invalid-gpu-call' &&
	invalidCall.right === true &&
	invalidCall.controlOk === true &&
	invalidCall.validationErrors === validationErrors &&
	invalidCall.detected === true &&
	invalidCall.log === relative(repo, logPath);
controls.invalidGpuCall = {
	file: relative(repo, invalidCallPath),
	log: relative(repo, logPath),
	runRecord: relative(repo, runPath),
	command: invalidCall.command,
	validationErrors,
	detected,
	errorName: logControl?.errorName ?? null,
	controlOk: logControlOk,
	pictureUnchanged,
	capturedMatches,
	pictureSha256,
	pictureRgbaSha256,
	recordedPngSha256,
	recordedRgbaSha256,
	right: rightInvalidCall,
	text: `${validationErrors} validation errors, detected=${detected}, errorName=${String(logControl?.errorName ?? null)}, controlOk=${logControlOk}, pictureUnchanged=${pictureUnchanged}`,
};
console.log(
	`invalid GPU call: ${controls.invalidGpuCall.right ? 'right' : 'WRONG'}  ${controls.invalidGpuCall.text}`,
);

if (erasedPatches) {
	// Erased black square patches on the Pixel 9 picture, as the note asks for its first picture.
	const GRID = 24;
	controls.erasedPatches = {};
	for (const size of [8, 16, 24]) {
		let accepted = 0;
		let refused = 0;
		const acceptedAt = [];
		for (let y = 0; y + size <= height; y += GRID) {
			for (let x = 0; x + size <= width; x += GRID) {
				const changed = Buffer.from(reference.rgb);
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
}

const { whole } = measure(reference, picture);
const right = [
	'referenceItself',
	'black',
	'blackVersusBlack',
	'redBlueSwap',
	'onePixelShift',
	'frameOneStepLater',
	'smallestDrawRemoved',
	'invalidGpuCall',
].every((name) => controls[name].right);
writeJson(out, {
	command: `node bench/native-h2/creek-frame/web/addon-controls.mjs ${process.argv.slice(2).join(' ')}`,
	limits: {
		file: relative(repo, limitsPath),
		kind: 'no-browser-reference',
		threshold: 0.1,
		whole: limits.whole,
		raisedTiles: limits.tiles.filter((tile) => tile.share > 0.01 || tile.mean > 1).length,
		blankPictures: 'refused',
	},
	reference: relative(repo, referencePath),
	picture: relative(repo, picturePath),
	later: relative(repo, laterPath),
	invalidGpuCallResult: relative(repo, invalidCallPath),
	invalidGpuCallLog: relative(repo, logPath),
	right,
	phonePicture: {
		label,
		passed: phone.passed,
		text: phone.text,
		whole: {
			share: whole.share,
			mean: whole.mean,
		},
	},
	controls,
});
console.log(
	`${right ? 'all controls right' : 'CONTROLS FAILED'}; phone picture ${phone.passed ? 'passed' : 'refused'}; wrote ${relative(repo, out)}`,
);
if (!right) process.exitCode = 1;
