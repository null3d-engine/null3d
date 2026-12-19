// Shared facts and gates for the small CI sketch reference and Android capture tools.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { parseMarkerFromLog } from '../../runner/lib/marker.mjs';
import { engineBuild, loadPng, repo } from './page.mjs';

export const CI_WIDTH = 320;
export const CI_HEIGHT = 180;
export const CI_HOLD = 1;
export const CI_PRESET = 'low';
export const CI_PAGE = '/bench/native-h2/creek-frame/web/ci-reference.html';
export const CI_PACKAGE = 'dev.null3d.nativehost.live';
export const CI_ACTIVITY_CLASS = `${CI_PACKAGE}.CiActivity`;
export const CI_ACTIVITY = `${CI_PACKAGE}/.CiActivity`;
export const CI_CAPTURE_FILE = 'ci-live.png';
/** The addresses of the picture on a phone, in the order to try them. */
export const pullPaths = (file) => [
	`/sdcard/Android/data/${CI_PACKAGE}/files/${file}`,
	`/storage/emulated/0/Android/data/${CI_PACKAGE}/files/${file}`,
	`@${CI_PACKAGE}/files/${file}`,
];
export const CI_PULL_PATHS = pullPaths(CI_CAPTURE_FILE);

/**
 * Reads an app file with the build record beside it, `<file>.json`, which names the commit and the
 * hashes of its parts. It refuses a file that another build wrote, a build from changed sources and
 * an engine core other than the wanted one, so that a run record never names a wrong source. The
 * wanted core is this checkout's, unless the caller names the core of the reference picture.
 */
export function readApk(path, coreSha256 = engineBuild().coreSha256) {
	if (!existsSync(path)) throw new Error(`no app file at ${path}`);
	const recordPath = `${path}.json`;
	if (!existsSync(recordPath)) throw new Error(`no build record at ${recordPath}`);
	const bytes = readFileSync(path);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const build = JSON.parse(readFileSync(recordPath, 'utf8'));
	if (build.sha256 !== sha256)
		throw new Error(`the build record names the app file ${build.sha256}, not ${sha256}`);
	if (build.dirty !== false || !/^[0-9a-f]{40}$/.test(build.commit ?? ''))
		throw new Error('the app file was not built from a clean checkout of one commit');
	if (build.coreSha256 !== coreSha256)
		throw new Error(`the app's engine core ${build.coreSha256} is not ${coreSha256}`);
	return {
		bytes,
		record: {
			path: relative(repo, path),
			fileName: basename(path),
			sizeBytes: bytes.length,
			...build,
		},
	};
}

/** The narrowed adapter profile of `web/page.mjs`, as the phone references use it. */
export const NARROW_FEATURES = [
	'core-features-and-limits',
	'rg11b10ufloat-renderable',
	'texture-compression-etc2',
	'texture-compression-astc',
];
export const NARROW_LIMIT_CAPS = {
	maxStorageBufferBindingSize: 134217728,
	maxBufferSize: 268435456,
};

/** The query of the CI reference page at a hold time. */
export function ciQuery({ hold = CI_HOLD, omit } = {}) {
	const params = new URLSearchParams({
		hold: String(hold),
		preset: CI_PRESET,
		gpu: 'webgpu',
		threads: 'off',
		render: 'main',
		stats: 'off',
		'display-check': 'off',
		'preset-check': 'off',
		narrow: 'on',
	});
	if (omit) params.set('omit', omit);
	return params.toString();
}

/** Checks the held-frame facts of a browser reference page. */
export function checkReferenceFacts(facts, hold = CI_HOLD) {
	if (!facts) throw new Error('the reference page gave no facts');
	const held = facts.held;
	if (!held) throw new Error('the reference page gave no held frame');
	if (Math.abs(Number(held.time) - hold) > 1e-9)
		throw new Error(`the held frame time is ${String(held.time)}, not ${hold}`);
	if (held.width !== CI_WIDTH || held.height !== CI_HEIGHT)
		throw new Error(
			`the held frame is ${held.width} by ${held.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
		);
	if (held.tier !== 'webgpu')
		throw new Error(`the held frame drew on ${String(held.tier)}, not the WebGPU tier`);
	if (held.directDraws !== false)
		throw new Error(
			`the held frame did not use the indirect draw path: directDraws=${String(held.directDraws)}`,
		);
	if (
		facts.width !== CI_WIDTH ||
		facts.height !== CI_HEIGHT ||
		facts.clientWidth !== CI_WIDTH ||
		facts.clientHeight !== CI_HEIGHT ||
		facts.rect?.width !== CI_WIDTH ||
		facts.rect?.height !== CI_HEIGHT ||
		facts.ratio !== 1
	) {
		throw new Error(
			`the canvas is not ${CI_WIDTH} by ${CI_HEIGHT} at pixel ratio 1: ${JSON.stringify({
				width: facts.width,
				height: facts.height,
				clientWidth: facts.clientWidth,
				clientHeight: facts.clientHeight,
				rect: facts.rect,
				ratio: facts.ratio,
			})}`,
		);
	}
	if (!facts.profile)
		throw new Error('the reference page did not use the narrowed adapter profile');
	return {
		hold,
		time: held.time,
		frame: held.frame,
		width: held.width,
		height: held.height,
		tier: held.tier,
		directDraws: held.directDraws,
		clusterPatches: held.clusterPatches ?? null,
		canvas: {
			width: facts.width,
			height: facts.height,
			cssWidth: facts.clientWidth,
			cssHeight: facts.clientHeight,
			ratio: facts.ratio,
		},
		mode: facts.mode ?? null,
	};
}

/**
 * Checks the held-frame and present facts that the native activity logs. `tier` names the GPU path
 * that the phone must draw on.
 */
export function checkNativeHeld(held, tier = 'webgpu') {
	if (!held) throw new Error('the app logged no NULL3D_CI_HOLD line');
	if (held.hold !== CI_HOLD || Math.abs(Number(held.time) - CI_HOLD) > 1e-9)
		throw new Error(
			`the held frame time is ${String(held.time)} for a requested hold of ${String(held.hold)}, not ${CI_HOLD} s`,
		);
	if (held.width !== CI_WIDTH || held.height !== CI_HEIGHT)
		throw new Error(
			`the held frame is ${held.width} by ${held.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
		);
	if (held.tier !== tier)
		throw new Error(`the held frame drew on ${String(held.tier)}, not on ${tier}`);
	if (held.directDraws !== false)
		throw new Error(
			`the held frame did not use the indirect draw path: directDraws=${String(held.directDraws)}`,
		);
	const canvas = held.canvas;
	if (
		canvas?.width !== CI_WIDTH ||
		canvas.height !== CI_HEIGHT ||
		canvas.cssWidth !== CI_WIDTH ||
		canvas.cssHeight !== CI_HEIGHT ||
		canvas.ratio !== 1
	)
		throw new Error(
			`the held canvas is not ${CI_WIDTH} by ${CI_HEIGHT} at pixel ratio 1: ${JSON.stringify(canvas)}`,
		);
	const delta = held.presentDelta;
	const frames = delta?.frames;
	const presents = delta?.surfacePresents;
	const failures = delta?.surfacePresentFailures;
	if (!(Number(frames) >= 1) || !(Number(presents) >= 1) || failures !== 0)
		throw new Error(
			`the held frame did not present once: ${JSON.stringify({
				before: held.presentBefore,
				present: held.present,
				delta,
			})}`,
		);
	return {
		hold: held.hold,
		time: held.time,
		frame: held.frame,
		width: held.width,
		height: held.height,
		tier: held.tier,
		directDraws: held.directDraws,
		canvas,
		presentBefore: held.presentBefore,
		present: held.present,
		presentDelta: held.presentDelta,
		mode: held.mode ?? null,
		capabilities: held.capabilities ?? null,
	};
}

/** The problems that stop a phone's Chrome from drawing the narrowed CI reference. */
export function preflightProblems(result) {
	const problems = [];
	if (!result?.secure) problems.push('the page is not a secure context');
	if (!result?.gpu) problems.push('navigator.gpu is absent');
	if (!result?.adapter) problems.push('Chrome offered no WebGPU adapter');
	if (result?.error) problems.push(result.error);
	if (!result?.adapter) return problems;
	const features = new Set(result.features ?? []);
	for (const feature of NARROW_FEATURES) {
		if (!features.has(feature)) problems.push(`the adapter lacks feature ${feature}`);
	}
	for (const [name, value] of Object.entries(NARROW_LIMIT_CAPS)) {
		const raw = result.limits?.[name];
		if (typeof raw !== 'number' || raw < value)
			problems.push(
				`the adapter's ${name} is ${raw ?? 'missing'}, and the narrowed profile needs ${value}`,
			);
	}
	return problems;
}

/** The failure markers that must not appear in a CI sketch run's log. */
export const CI_FAILURE_MARKERS = [
	'NULL3D_CI_FAIL',
	'NULL3D_CI_BOOT_FAIL',
	'NULL3D_CI_SKETCH_ERROR',
	'NULL3D_CI_WARN_FAIL',
	'NULL3D_CI_WORKER_RETRY',
	'NULL3D_CI_CONTROL_FAIL',
	'asks for the permutation word',
	'needs a shader file that did not load',
	'did not load its script',
	'the GPU rejected a command',
	'the GPU ran out of memory',
	"the GPU's driver could not build a pipeline",
	'FATAL EXCEPTION',
	'Fatal signal',
];

/** The first failure marker line in a log, or undefined when none appears. */
export function firstFailure(text) {
	return String(text)
		.split('\n')
		.find((line) => CI_FAILURE_MARKERS.some((marker) => line.includes(marker)))
		?.trim();
}

/**
 * Why a log shows no start of the CI sketch, or undefined when it shows one. The app opens another
 * activity when a launcher names none, so a Creek line means that the wrong one started.
 */
export function missingStart(text) {
	if (/\bNULL3D_CI_/.test(text)) return undefined;
	if (/\bNULL3D_CREEK_/.test(text))
		return `the app started its Creek activity, not ${CI_ACTIVITY_CLASS}`;
	return `${CI_ACTIVITY_CLASS} logged no line`;
}

/** Reads the markers of a CI sketch run from a device log. */
export function ciMarkersFromLog(text) {
	const firstFrameLine = String(text)
		.split('\n')
		.find((line) => line.includes('NULL3D_CI_FIRST_FRAME'));
	const frameLine = String(text)
		.split('\n')
		.find((line) => line.includes('NULL3D_CI_FRAME_OK'));
	return {
		firstFrame: firstFrameLine
			? (() => {
					const match =
						/NULL3D_CI_FIRST_FRAME\b.*\bcanvas=(\d+)x(\d+)\b.*\btier=([A-Za-z0-9_-]+)/.exec(
							firstFrameLine,
						);
					return match
						? {
								line: firstFrameLine.trim(),
								width: Number(match[1]),
								height: Number(match[2]),
								tier: match[3],
							}
						: { line: firstFrameLine.trim(), width: null, height: null, tier: null };
				})()
			: null,
		frameOk: frameLine
			? {
					line: frameLine.trim(),
					ms: Number(/NULL3D_CI_FRAME_OK\b.*\bms=(\d+)/.exec(frameLine)?.[1] ?? NaN),
				}
			: null,
		device: parseMarkerFromLog(text, 'NULL3D_CI_DEVICE'),
		gpu: parseMarkerFromLog(text, 'NULL3D_CI_GPU'),
		held: parseMarkerFromLog(text, 'NULL3D_CI_HOLD'),
		capture: parseMarkerFromLog(text, 'NULL3D_CI_CAPTURE_PICTURE'),
		control: parseMarkerFromLog(text, 'NULL3D_CI_CONTROL'),
		controlOk: /NULL3D_CI_CONTROL_OK control=invalid-gpu-call/.test(text),
	};
}

/** The opaque RGBA hash of an RGB PNG picture, matching what the app logs. */
export function opaqueRgbaSha256(picture) {
	const rgba = Buffer.alloc(picture.width * picture.height * 4);
	for (let i = 0, j = 0; j < picture.rgb.length; i += 4, j += 3) {
		rgba[i] = picture.rgb[j];
		rgba[i + 1] = picture.rgb[j + 1];
		rgba[i + 2] = picture.rgb[j + 2];
		rgba[i + 3] = 255;
	}
	return createHash('sha256').update(rgba).digest('hex');
}

/**
 * Checks a copied capture file against the app's capture marker: the dimensions, the PNG hash and
 * the opaque RGBA hash must all agree.
 */
export function verifyCaptureFile(filePath, capture) {
	if (!capture) throw new Error('no NULL3D_CI_CAPTURE_PICTURE marker found');
	if (capture.width !== CI_WIDTH || capture.height !== CI_HEIGHT)
		throw new Error(
			`the capture marker names ${capture.width} by ${capture.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
		);
	const bytes = readFileSync(filePath);
	const pngSha256 = createHash('sha256').update(bytes).digest('hex');
	const picture = loadPng(filePath);
	if (picture.width !== CI_WIDTH || picture.height !== CI_HEIGHT)
		throw new Error(
			`the copied picture is ${picture.width} by ${picture.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
		);
	const rgbaSha256 = opaqueRgbaSha256(picture);
	if (capture.pngSha256 !== pngSha256)
		throw new Error(`the PNG hash ${pngSha256} differs from the app's ${capture.pngSha256}`);
	if (capture.sha256 !== rgbaSha256)
		throw new Error(`the RGBA hash ${rgbaSha256} differs from the app's ${capture.sha256}`);
	return { bytes: bytes.length, pngSha256, rgbaSha256, colors: capture.colors ?? null };
}
