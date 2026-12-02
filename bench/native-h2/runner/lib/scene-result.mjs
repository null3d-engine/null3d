// Reads and accepts the scene benchmark result. Every figure is the TypeScript pipeline plus a
// JavaScript core stub; the label must say so, and no scene figure is a native-core figure.

import { jsonObjects, parseMarkers, parseMarkersFromLog } from './marker.mjs';

export const SCENE_MARKER = 'H2SCENE';
export const SCENE_MODE_KEYS = ['ts', 'ts-faithful', 'ts-faithful-replay'];
export const ACCEPTED_SCENE = {
	n: 1000,
	m: 4096,
	frames: 180,
	warmup: 45,
	repeats: 3,
};
const SCENE_LABEL_PARTS = ['TypeScript', 'not a Rust-core figure'];

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/** The scene result among these objects: one with the three scene modes. */
export function sceneOf(raws) {
	for (const raw of raws) {
		if (!raw || typeof raw !== 'object') continue;
		const modes = raw.modes;
		if (!modes || typeof modes !== 'object') continue;
		if (SCENE_MODE_KEYS.some((mode) => modes[mode] && typeof modes[mode] === 'object')) return raw;
	}
	return undefined;
}

/** Every scene result that a text holds, from the H2SCENE marker and its bare JSON objects. */
export function scenesFromText(text) {
	const raws = [...parseMarkers(text, SCENE_MARKER), ...jsonObjects(text)];
	return { raws, scene: sceneOf(raws) };
}

/** Every scene result that a log holds, from its lines as they came and as the app split them. */
export function scenesFromLog(text) {
	const raws = parseMarkersFromLog(text, SCENE_MARKER);
	return { raws, scene: sceneOf(raws) };
}

/** What is wrong with one scene mode's result, as one line for each problem. */
export function sceneModeProblems(mode, raw) {
	if (!raw) return [`the ${mode} scene result is missing`];
	const problems = [];
	for (const [key, expected] of Object.entries(ACCEPTED_SCENE))
		if (raw[key] !== expected) problems.push(`${mode}: ${key} ${raw[key]} (expected ${expected})`);

	const busy = raw.busy;
	if (!busy || typeof busy !== 'object') problems.push(`${mode}: busy is missing`);
	else {
		if (!isNumber(busy.median)) problems.push(`${mode}: busy.median is missing`);
		if (!isNumber(busy.p95)) problems.push(`${mode}: busy.p95 is missing`);
	}

	const update = raw.phases?.update;
	if (!update || typeof update !== 'object') problems.push(`${mode}: update is missing`);
	else {
		if (!isNumber(update.median)) problems.push(`${mode}: update.median is missing`);
		if (!isNumber(update.p95)) problems.push(`${mode}: update.p95 is missing`);
	}

	if (raw.motionChanged !== true)
		problems.push(`${mode}: motionChanged ${raw.motionChanged} (expected true)`);
	if (raw.frameToFrameChanged !== true)
		problems.push(`${mode}: frameToFrameChanged ${raw.frameToFrameChanged} (expected true)`);
	if (raw.deterministic !== true)
		problems.push(`${mode}: deterministic ${raw.deterministic} (expected true)`);
	if (raw.viewsMatch !== true)
		problems.push(`${mode}: viewsMatch ${raw.viewsMatch} (expected true)`);
	if (raw.dirtyClear !== true)
		problems.push(`${mode}: dirtyClear ${raw.dirtyClear} (expected true)`);

	const checksums = raw.checksums;
	if (!Array.isArray(checksums) || checksums.length !== ACCEPTED_SCENE.repeats)
		problems.push(
			`${mode}: checksums ${JSON.stringify(checksums)} (expected ${ACCEPTED_SCENE.repeats})`,
		);
	else if (!checksums.every((value) => value === checksums[0]))
		problems.push(`${mode}: checksums do not agree`);

	return problems;
}

/** The scene result's version and what is wrong with it. */
export function acceptScene({ scene, expectedRuntime } = {}) {
	if (!scene || typeof scene !== 'object')
		return { version: 'scene', problems: ['the scene result is missing'], accepted: false };

	const problems = [];
	const label = String(scene.label ?? '');
	if (SCENE_LABEL_PARTS.some((part) => !label.includes(part)))
		problems.push(`label ${JSON.stringify(scene.label)} (expected the TypeScript-plus-stub label)`);
	if (expectedRuntime && scene.runtime !== expectedRuntime)
		problems.push(`scene: runtime ${scene.runtime} (expected ${expectedRuntime})`);

	const modes = scene.modes && typeof scene.modes === 'object' ? scene.modes : {};
	for (const mode of SCENE_MODE_KEYS)
		for (const problem of sceneModeProblems(mode, modes[mode])) problems.push(problem);

	return { version: 'scene', problems, accepted: problems.length === 0 };
}

/** One scene mode's record, with its figures and its motion checks. */
export function sceneModeRecord(raw, mode) {
	return {
		mode,
		n: raw.n ?? null,
		m: raw.m ?? null,
		frames: raw.frames ?? null,
		warmup: raw.warmup ?? null,
		repeats: raw.repeats ?? null,
		busy: raw.busy ?? null,
		update: raw.phases?.update ?? null,
		motionChanged: raw.motionChanged === true,
		frameToFrameChanged: raw.frameToFrameChanged === true,
		deterministic: raw.deterministic === true,
		viewsMatch: raw.viewsMatch === true,
		dirtyClear: raw.dirtyClear === true,
		checksums: raw.checksums ?? null,
		crossingsPerFrame: raw.crossingsPerFrame ?? null,
		raw,
	};
}

/** The whole scene result as a record for the runner's results file. */
export function sceneRecord(scene) {
	const modes = {};
	for (const mode of SCENE_MODE_KEYS)
		if (scene?.modes?.[mode]) modes[mode] = sceneModeRecord(scene.modes[mode], mode);
	return {
		label: scene?.label ?? null,
		runtime: scene?.runtime ?? null,
		measuredAt: scene?.measuredAt ?? null,
		modes,
		sweep: scene?.sweep ?? null,
		perObjectSlope: scene?.perObjectSlope ?? null,
		commandCost: scene?.commandCost ?? null,
		raw: scene,
	};
}
