// Runs the wrong-picture controls for a live engine pair under the one-machine limits.
//
//   node bench/native-h2/creek-frame/web/live-controls.mjs \
//     --out bench/native-h2/creek-frame/results/live-controls.json
//
// The reference is Chrome's picture from the same test and the accepted picture is a live engine
// capture. Black, swapped, shifted, one-frame-later and missing-draw pictures must all be refused.
// The later frame comes from the same browser capture at hold 1.0166667. The missing-draw picture
// comes from replaying the pinned record without one draw on this computer's player, by the rule of
// missing-draw.mjs. The draw is the smallest that smallest-draw.mjs found, or the trace line that
// --smallest-draw-line names. Its row in the table of draws must be confirmed, and the picture must
// be the one of that row. The run record names the accepted picture and reference hashes.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { judge } from './compare.mjs';
import { CONFIRMED, openRecord, RULE, smallestRefused } from './missing-draw.mjs';
import { loadPng, option, repo } from './page.mjs';

const results = resolve(repo, 'bench/native-h2/creek-frame/results');
const target = resolve(repo, 'target/native-h2/creek-frame');
const referencePath = resolve(option('--reference', resolve(results, 'reference-chrome-live.png')));
const picturePath = resolve(option('--picture', resolve(results, 'live-emulator-low.png')));
const laterPath = resolve(option('--later', resolve(target, 'live/reference-later.png')));
const pinnedRecord = resolve(option('--pinned-record', resolve(target, 'low-pinned')));
const invalidCallPath = resolve(
	option('--invalid-call', resolve(results, 'live-invalid-call.json')),
);
const out = resolve(option('--out', resolve(results, 'live-controls.json')));
const label = option('--label', 'the live emulator picture');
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
if (!existsSync(laterPath)) {
	throw new Error(`no later frame at ${laterPath}; capture the same page with hold 1.0166667`);
}
controls.frameOneStepLater = verdict(
	false,
	'the frame one step later',
	judge(reference, loadPng(laterPath)),
);

// The player replays the pinned record whole and without one draw. The whole record must agree on
// the pinned picture itself, and the record without the draw on the picture in the table of draws, so
// that a rarer picture of the frame cannot stand in for either.
const pinnedPicture = resolve(pinnedRecord, 'web.png');
const pinnedReference = loadPng(pinnedPicture);
const pinned = openRecord(pinnedRecord, pinnedReference, 'live-draw-removed');
const drawsPath = resolve(pinnedRecord, 'draws.json');
const draws = JSON.parse(readFileSync(drawsPath, 'utf8'));
const askedLine = option('--smallest-draw-line');
const { smallest, visible } = smallestRefused(draws);
const row = askedLine ? draws.find((draw) => draw.line === Number(askedLine)) : smallest;
for (const draw of askedLine ? [row] : visible)
	if (!(draw?.identical >= CONFIRMED))
		throw new Error(
			`${drawsPath} has a draw that no ${CONFIRMED} replays confirm; run smallest-draw.mjs`,
		);
const drawLine = row.line;
const drawOp = pinned.ops[drawLine - 1];
if (!drawOp?.[0].startsWith('draw'))
	throw new Error(`line ${drawLine} of the pinned record is not a draw`);
const drawPass = pinned.ops
	.filter((op) => op[0] === 'beginRenderPass')
	.findIndex((op) => op[1] === drawOp[1]);
const drawName = option('--smallest-draw-name', `the ${drawOp[0]} of pass ${drawPass}`);
const [whole, without] = await pinned.replay([null, drawLine]);
const only = (values, wanted) => values.length === 1 && wanted(values[0]);
const wholeRight =
	whole.agreed?.changed === 0 &&
	only(whole.validationErrors, (errors) => errors === 0) &&
	only(whole.counts, (counts) => counts?.includes('equal') === true);
controls.smallestDrawRemoved = {
	name: drawName,
	line: drawLine,
	call: drawOp[0],
	pass: drawPass,
	record: relative(repo, pinnedRecord),
	reference: relative(repo, pinnedPicture),
	rule: RULE,
	tableRow: row,
	...without,
	wholeRecord: { right: wholeRight, ...whole },
	right:
		wholeRight &&
		without.agreed?.passed === false &&
		without.agreed.rgbaSha256 === row.rgbaSha256 &&
		only(without.validationErrors, (errors) => errors === 0) &&
		only(without.counts, (counts) => counts?.includes('DIFFERENT') === true),
};
const told = ({ agreed, seen, replays }) =>
	agreed
		? `${seen[0].count} of ${replays} replays agree; changed ${agreed.changed} pixels, ${agreed.clear} past 16 levels, max ${agreed.max}; ${agreed.verdict}`
		: `no picture has ${RULE.identical} of ${replays} replays`;
console.log(`${wholeRight ? 'right' : 'WRONG'}  the whole pinned record: ${told(whole)}`);
console.log(
	`${controls.smallestDrawRemoved.right ? 'right' : 'WRONG'}  ${drawName} removed: ${told(without)}`,
);

if (!existsSync(invalidCallPath)) {
	throw new Error(`no invalid GPU call result at ${invalidCallPath}`);
}
const invalidCall = JSON.parse(readFileSync(invalidCallPath, 'utf8'));
const logPath = resolve(repo, invalidCall.log);
if (!existsSync(logPath)) {
	throw new Error(`no invalid GPU call log at ${logPath}`);
}
const logText = readFileSync(logPath, 'utf8');
const marker = 'NULL3D_CREEK_CONTROL ';
const controlLine = logText.split('\n').find((line) => line.includes(marker));
let logControl = null;
if (controlLine) {
	try {
		logControl = JSON.parse(controlLine.slice(controlLine.indexOf(marker) + marker.length).trim());
	} catch {
		logControl = null;
	}
}
const logControlOk = /NULL3D_CREEK_CONTROL_OK control=invalid-gpu-call/.test(logText);
const runPath = resolve(option('--run-record', resolve(results, 'live-emulator-run.json')));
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
	command: `node bench/native-h2/creek-frame/web/live-controls.mjs ${process.argv.slice(2).join(' ')}`,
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
