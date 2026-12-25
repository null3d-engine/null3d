// Runs the wrong-picture controls for a live phone picture under the one-machine limits.
//
//   node bench/native-h2/creek-frame/web/reference-controls.mjs \
//     --reference <reference.png> --picture <picture.png> --later <reference-later.png> \
//     --run-record <picture-run.json> --invalid-call <invalid-call.json> \
//     --pinned-record <pinned-folder> --draw-line <line> \
//     --label "the Pixel 9 terrain picture" --out <controls.json>
//
// The reference is Chrome's picture from the same phone and demo, and the accepted picture is a
// live engine capture. Black, swapped, shifted, one-frame-later and smallest-draw-removed pictures
// must all be refused. The later frame comes from the same browser page on the same phone at hold
// 1.0166667. The draw-removed picture comes from replaying the demo's pinned record without the
// named smallest visible draw on this computer's player. The run record names the accepted picture
// and reference hashes.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { readRecord, writeChanged } from './broken.mjs';
import { judge } from './compare.mjs';
import { loadPng, option, repo } from './page.mjs';

const target = resolve(repo, 'target/native-h2/creek-frame');
const referencePath = resolve(option('--reference'));
const picturePath = resolve(option('--picture'));
const laterPath = resolve(option('--later'));
const runPath = resolve(option('--run-record'));
const invalidCallPath = resolve(option('--invalid-call'));
const pinnedRecord = resolve(option('--pinned-record'));
const drawLine = Number(option('--draw-line'));
const out = resolve(option('--out'));
const label = option('--label', 'the live engine picture');
if (!option('--reference') || !option('--picture') || !option('--later'))
	throw new Error('--reference, --picture and --later are required');
if (!option('--run-record') || !option('--invalid-call'))
	throw new Error('--run-record and --invalid-call are required');
if (!option('--pinned-record') || !Number.isInteger(drawLine) || drawLine < 1)
	throw new Error('--pinned-record and a positive --draw-line are required');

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
controls.referenceItself = verdict(true, 'the reference itself', judge(reference, reference));
controls.namedPicture = verdict(true, label, judge(reference, picture));
controls.black = verdict(false, 'a black picture', judge(reference, black));
controls.blackVersusBlack = verdict(false, 'black against black', judge(black, black));
controls.redBlueSwap = verdict(
	false,
	'red and blue swapped',
	judge(
		reference,
		made((i) => rgb[i + 2 - 2 * (i % 3)]),
	),
);
controls.onePixelShift = verdict(
	false,
	'a shift of one pixel',
	judge(
		reference,
		made((i) => rgb[i < 3 ? i : i - 3]),
	),
);
if (!existsSync(laterPath)) throw new Error(`no later frame at ${laterPath}`);
controls.frameOneStepLater = verdict(
	false,
	'the frame one step later',
	judge(reference, loadPng(laterPath)),
);

const drawInfoPath = resolve(pinnedRecord, 'draws.json');
if (!existsSync(drawInfoPath))
	throw new Error(`no draw table at ${drawInfoPath}; run smallest-draw.mjs on the record first`);
const drawInfo = JSON.parse(readFileSync(drawInfoPath, 'utf8')).find(
	(draw) => draw.line === drawLine,
);
if (!drawInfo) throw new Error(`the draw table names no line ${drawLine}`);
if (!drawInfo.changed) throw new Error(`line ${drawLine} does not change the picture`);
const pinnedParts = readRecord(pinnedRecord);
const removedFolder = resolve(target, 'controls-smallest-draw-removed');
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
const removedJudged = judge(removedReference, removedPicture);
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
const recordedReferenceSha256 = runRecord.reference?.pngSha256;
if (typeof recordedPngSha256 !== 'string' || typeof recordedRgbaSha256 !== 'string')
	throw new Error(`the run record ${runPath} names no picture PNG and RGBA hashes`);
const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const pictureSha256 = sha256File(picturePath);
const referenceSha256 = sha256File(referencePath);
const pictureRgba = Buffer.alloc(width * height * 4);
for (let i = 0, j = 0; j < picture.rgb.length; i += 4, j += 3) {
	pictureRgba[i] = picture.rgb[j];
	pictureRgba[i + 1] = picture.rgb[j + 1];
	pictureRgba[i + 2] = picture.rgb[j + 2];
	pictureRgba[i + 3] = 255;
}
const pictureRgbaSha256 = createHash('sha256').update(pictureRgba).digest('hex');
const pictureRelative = relative(repo, picturePath);
const referenceRelative = relative(repo, referencePath);
const pictureUnchanged =
	runRecord.native?.picture === pictureRelative &&
	runRecord.reference?.picture === referenceRelative &&
	invalidCall.picture === pictureRelative &&
	pictureSha256 === recordedPngSha256 &&
	pictureRgbaSha256 === recordedRgbaSha256 &&
	pictureSha256 === invalidCall.pictureSha256AtRun &&
	invalidCall.passedPictureSha256 === recordedPngSha256 &&
	invalidCall.pictureUnchanged === true &&
	typeof recordedReferenceSha256 === 'string' &&
	referenceSha256 === recordedReferenceSha256;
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
	invalidCall.detected === true;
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
	pictureSha256,
	pictureRgbaSha256,
	recordedPngSha256,
	recordedRgbaSha256,
	referenceSha256,
	recordedReferenceSha256,
	right: rightInvalidCall,
	text: `${validationErrors} validation errors, detected=${detected}, errorName=${String(logControl?.errorName ?? null)}, controlOk=${logControlOk}, pictureUnchanged=${pictureUnchanged}`,
};
console.log(
	`invalid GPU call: ${controls.invalidGpuCall.right ? 'right' : 'WRONG'}  ${controls.invalidGpuCall.text}`,
);

const right = [
	'referenceItself',
	'namedPicture',
	'black',
	'blackVersusBlack',
	'redBlueSwap',
	'onePixelShift',
	'frameOneStepLater',
	'smallestDrawRemoved',
	'invalidGpuCall',
].every((name) => controls[name].right);
writeJson(out, {
	command: `node bench/native-h2/creek-frame/web/reference-controls.mjs ${process.argv.slice(2).join(' ')}`,
	limits: {
		kind: 'one-machine',
		threshold: 0.1,
		whole: { share: 0.001, mean: 1 },
		tile: { size: 32, share: 0.01, mean: 1 },
		blankPictures: 'refused',
	},
	reference: relative(repo, referencePath),
	picture: relative(repo, picturePath),
	later: relative(repo, laterPath),
	invalidGpuCallResult: relative(repo, invalidCallPath),
	invalidGpuCallLog: relative(repo, logPath),
	right,
	controls,
});
console.log(`${right ? 'all controls right' : 'CONTROLS FAILED'}; wrote ${relative(repo, out)}`);
if (!right) process.exitCode = 1;
