// Runs the wrong-picture controls for the small CI sketch under the written Galaxy S20 limits.
//
//   node bench/native-h2/creek-frame/web/ci-controls.mjs \
//     --limits bench/native-h2/creek-frame/results/limits-galaxy-s20-ci.json \
//     --reference bench/native-h2/creek-frame/results/pixel9-ci.png \
//     --picture bench/native-h2/creek-frame/results/emulator-host-gpu-ci.png \
//     --later bench/native-h2/creek-frame/results/reference-chrome-pixel9-ci-later.png \
//     --smallest-draw-name dot \
//     --smallest-draw-base bench/native-h2/creek-frame/results/emulator-host-gpu-ci.png \
//     --smallest-draw-picture bench/native-h2/creek-frame/results/emulator-host-gpu-ci-without-dot.png \
//     --invalid-call bench/native-h2/creek-frame/results/emulator-host-gpu-ci-invalid-call.json \
//     --out bench/native-h2/creek-frame/results/ci-controls.json
//
// The Pixel 9 picture is the reference that the written limits judge the S20 against. The peer
// picture (the emulator picture used to write the limits) must pass, and black, black against
// black, red and blue swapped, a one-pixel shift, the frame one step later, the sketch without its
// smallest visible draw and an invalid GPU call must each be refused or detected.

import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { parseMarkerFromLog } from '../../runner/lib/marker.mjs';
import { writeJson } from '../../runner/lib/util.mjs';
import { compare, judge, measure } from './compare.mjs';
import { loadPng, option, repo } from './page.mjs';

const results = resolve(repo, 'bench/native-h2/creek-frame/results');
const limitsPath = resolve(option('--limits', resolve(results, 'limits-galaxy-s20-ci.json')));
const referencePath = resolve(option('--reference', resolve(results, 'pixel9-ci.png')));
const picturePath = resolve(option('--picture', resolve(results, 'emulator-host-gpu-ci.png')));
const laterPath = resolve(
	option('--later', resolve(results, 'reference-chrome-pixel9-ci-later.png')),
);
const smallestName = option('--smallest-draw-name', 'dot');
const smallestBasePath = resolve(option('--smallest-draw-base', picturePath));
const smallestPicturePath = resolve(
	option('--smallest-draw-picture', resolve(results, 'emulator-host-gpu-ci-without-dot.png')),
);
const invalidCallPath = resolve(
	option('--invalid-call', resolve(results, 'emulator-host-gpu-ci-invalid-call.json')),
);
const out = resolve(option('--out', resolve(results, 'ci-controls.json')));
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
controls.peerPicture = verdict(
	true,
	'the emulator picture used to write the limits',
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

if (!existsSync(smallestPicturePath))
	throw new Error(`no picture without the smallest draw at ${smallestPicturePath}`);
if (!existsSync(smallestBasePath)) throw new Error(`no base picture at ${smallestBasePath}`);
const smallestPicture = loadPng(smallestPicturePath);
const smallestBase = loadPng(smallestBasePath);
const smallestDifference = compare(smallestBase, smallestPicture);
const smallestMeasured = measure(smallestBase, smallestPicture);
const smallestJudged = judge(reference, smallestPicture, limits);
const smallestVerdict = verdict(
	false,
	`the sketch without its ${smallestName} draw`,
	smallestJudged,
);
controls.smallestDrawRemoved = {
	draw: smallestName,
	base: relative(repo, smallestBasePath),
	picture: relative(repo, smallestPicturePath),
	changedPixels: Math.round((smallestDifference.differ / 100) * width * height),
	pixelsPastThreshold: Math.round(smallestMeasured.whole.share * width * height),
	meanLevels: smallestDifference.mean,
	maxLevels: smallestDifference.max,
	wanted: smallestVerdict.wanted,
	passed: smallestVerdict.passed,
	right: smallestVerdict.right,
	text: smallestVerdict.text,
};
console.log(
	`the sketch without its ${smallestName} draw changes ${controls.smallestDrawRemoved.changedPixels} pixels (${controls.smallestDrawRemoved.pixelsPastThreshold} past the threshold, max ${smallestDifference.max})`,
);

if (!existsSync(invalidCallPath))
	throw new Error(`no invalid GPU call result at ${invalidCallPath}`);
const invalidRecord = JSON.parse(readFileSync(invalidCallPath, 'utf8'));
const invalidLogPath = resolve(repo, invalidRecord.log);
if (!existsSync(invalidLogPath)) throw new Error(`no invalid GPU call log at ${invalidLogPath}`);
const invalidLog = readFileSync(invalidLogPath, 'utf8');
const controlMarker = parseMarkerFromLog(invalidLog, 'NULL3D_CI_CONTROL') ?? invalidRecord.control;
const controlOk = /NULL3D_CI_CONTROL_OK control=invalid-gpu-call/.test(invalidLog);
const validationErrors = Number.isInteger(controlMarker?.validationErrors)
	? controlMarker.validationErrors
	: 0;
const invalidRight =
	controlMarker?.control === 'invalid-gpu-call' &&
	validationErrors > 0 &&
	controlMarker?.detected === true &&
	controlMarker?.errorName === 'GPUValidationError' &&
	controlOk &&
	invalidRecord.pictureUnchanged === true &&
	invalidRecord.right === true;
controls.invalidCall = {
	validationErrors,
	detected: controlMarker?.detected === true,
	errorName: controlMarker?.errorName ?? null,
	controlOk,
	pictureUnchanged: invalidRecord.pictureUnchanged === true,
	right: invalidRight,
	text: `${validationErrors} validation errors, detected=${String(controlMarker?.detected)}, controlOk=${String(controlOk)}, pictureUnchanged=${String(invalidRecord.pictureUnchanged)}`,
};
console.log(`${invalidRight ? 'right' : 'WRONG'}  invalid GPU call: ${controls.invalidCall.text}`);

const right = [
	'referenceItself',
	'peerPicture',
	'black',
	'blackVersusBlack',
	'redBlueSwap',
	'onePixelShift',
	'frameOneStepLater',
	'smallestDrawRemoved',
	'invalidCall',
].every((name) => controls[name].right);
writeJson(out, {
	limits: {
		file: relative(repo, limitsPath),
		whole: limits.whole,
		raisedTiles: limits.tiles.filter((tile) => tile.share > 0.01 || tile.mean > 1).length,
	},
	reference: relative(repo, referencePath),
	picture: relative(repo, picturePath),
	right,
	controls,
});
console.log(
	`limits ${relative(repo, limitsPath)}; ${right ? 'all controls right' : 'CONTROLS FAILED'}; wrote ${relative(repo, out)}`,
);
if (!right) process.exitCode = 1;
