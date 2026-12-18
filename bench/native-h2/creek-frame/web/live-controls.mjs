// Runs the wrong-picture controls for a live engine pair under the one-machine limits.
//
//   node bench/native-h2/creek-frame/web/live-controls.mjs \
//     --out bench/native-h2/creek-frame/results/live-controls.json
//
// The reference is Chrome's picture from the same test and the accepted picture is a live engine
// capture. Black, swapped, shifted, one-frame-later and missing-draw pictures must all be refused.
// The later frame comes from the same browser capture at hold 1.0166667. The missing-draw picture
// comes from replaying the pinned record without one draw on this computer's player: by default
// the draw of the bloom pass, or the trace line that --smallest-draw-line names. The run record
// names the accepted picture and reference hashes.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { readRecord, writeChanged } from './broken.mjs';
import { compare, judge } from './compare.mjs';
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
const player = resolve(target, 'creek-frame');
const out = resolve(option('--out', resolve(results, 'live-controls.json')));
const label = option('--label', 'the live emulator picture');
const smallestDrawLine = option('--smallest-draw-line');
const smallestDrawName = option('--smallest-draw-name');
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
const bloomDraw =
	smallestDrawLine === undefined ? bloomDrawAt(pinnedRecord) : Number(smallestDrawLine) - 1;
if (!Number.isInteger(bloomDraw) || bloomDraw < 0 || bloomDraw >= pinnedParts.ops.length)
	throw new Error(`no draw at line ${smallestDrawLine ?? bloomDraw + 1} of the pinned record`);
if (smallestDrawLine !== undefined && !/^draw/.test(pinnedParts.ops[bloomDraw][0]))
	throw new Error(`line ${smallestDrawLine} of the pinned record is not a draw`);
const passes = new Map();
for (const op of pinnedParts.ops) if (op[0] === 'beginRenderPass') passes.set(op[1], passes.size);
const drawPass = passes.get(pinnedParts.ops[bloomDraw][1]);
const drawName =
	smallestDrawName ??
	(smallestDrawLine === undefined ? 'the bloom draw' : `the draw at line ${bloomDraw + 1}`);
const bloomFolder = resolve(target, 'live-bloom-draw-removed');
writeChanged(pinnedRecord, bloomFolder, {
	ops: pinnedParts.ops.filter((_, i) => i !== bloomDraw),
});
const bloomRun = spawnSync(player, [bloomFolder, bloomFolder], { encoding: 'utf8' });
const bloomText = bloomRun.stdout + bloomRun.stderr;
const line = (pattern) =>
	bloomText
		.split('\n')
		.find((each) => pattern.test(each))
		?.slice(0, 200);
const errors = /^validation errors: (\d+)/m.exec(bloomText);
const counts = line(/^calls:/);
const stopped = line(/^FAILED/);
const rgba = readFileSync(resolve(bloomFolder, 'native.rgba'));
const bloomPicture = {
	width,
	height,
	rgb: rgba.filter((_, i) => i % 4 !== 3),
};
const bloomReference = loadPng(resolve(pinnedRecord, 'web.png'));
const bloomJudged = judge(bloomReference, bloomPicture);
const bloomChange = compare(bloomReference, bloomPicture);
controls.smallestDrawRemoved = {
	name: drawName,
	line: bloomDraw + 1,
	call: pinnedParts.ops[bloomDraw][0],
	pass: drawPass ?? null,
	changed: bloomChange.worst.reduce((count, value) => count + (value > 0 ? 1 : 0), 0),
	over16: bloomChange.worst.reduce((count, value) => count + (value > 16 ? 1 : 0), 0),
	max: bloomChange.max,
	record: relative(repo, pinnedRecord),
	reference: relative(repo, resolve(pinnedRecord, 'web.png')),
	validationErrors: errors ? Number(errors[1]) : null,
	counts: counts ?? null,
	stopped: stopped ?? null,
	picture: bloomJudged,
	right:
		counts?.includes('DIFFERENT') === true &&
		errors !== null &&
		Number(errors[1]) === 0 &&
		!bloomJudged.passed,
	text: stopped ?? counts ?? 'no count line',
};
console.log(
	`${drawName} removed: ${controls.smallestDrawRemoved.right ? 'right' : 'WRONG'}  ${controls.smallestDrawRemoved.text}; changed ${controls.smallestDrawRemoved.changed} pixels, ${controls.smallestDrawRemoved.over16} past 16 levels, max ${controls.smallestDrawRemoved.max}; ${bloomJudged.text}`,
);
rmSync(bloomFolder, { recursive: true, force: true });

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
console.log(`${right ? 'all controls right' : 'CONTROLS FAILED'}; wrote ${out}`);
if (!right) process.exitCode = 1;
