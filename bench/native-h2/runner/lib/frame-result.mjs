// Reads and judges the results of the app that replays a recorded frame (creek-frame). For each
// record the app writes a CREEK_RESULT line on its calls and a CREEK_PICTURE line on the picture
// that it saved, then CREEK_DONE with the number of records. The app judges nothing. A record is
// good only when four checks hold: no error, every call made, the right picture, and no shader
// change beyond the allowed count.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { judge, sameBuild } from '../../creek-frame/web/compare.mjs';
import { loadPng } from '../../creek-frame/web/page.mjs';
import { compactLog, parseMarkersFromLog } from './marker.mjs';

/** What the app wrote in a log: its results, its pictures, its GPU and why it stopped. */
export function framesFromLog(text) {
	const done = /CREEK_DONE: (\d+)/.exec(compactLog(text));
	const error =
		/CREEK_ERROR: ([^\n]*)/.exec(text) ?? /(Fatal signal [^\n]*|FATAL EXCEPTION[^\n]*)/.exec(text);
	return {
		frames: parseMarkersFromLog(text, 'CREEK_RESULT'),
		pictures: parseMarkersFromLog(text, 'CREEK_PICTURE'),
		adapter: parseMarkersFromLog(text, 'CREEK_ADAPTER')[0],
		expected: done ? Number(done[1]) : undefined,
		appError: error?.[1].trim(),
	};
}

/** Whether the app ran all its records, or stopped on an error. */
export const framesEnded = ({ expected, appError }) =>
	expected !== undefined || appError !== undefined;

/** The reference picture and its limits, with the engine build that drew it. */
export function loadReference(path, limitsPath) {
	const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
	const buildPath = `${path}.json`;
	if (!existsSync(buildPath))
		throw new Error(`${buildPath} is missing; a reference must name the engine build that drew it`);
	const build = json(buildPath);
	if (!build?.coreSha256)
		throw new Error(`${buildPath} does not name the engine core build that drew the reference`);
	return {
		picture: loadPng(path),
		build,
		limits: limitsPath ? json(limitsPath) : undefined,
	};
}

function pictureResult(frame, logged, file, reference) {
	if (!logged) return { passed: false, text: 'the app saved none' };
	if (!file) return { passed: false, text: 'the file did not arrive' };
	const picture = loadPng(file);
	const rgba = new Uint8Array(picture.width * picture.height * 4).fill(255);
	for (let from = 0, to = 0; from < picture.rgb.length; from += 3, to += 4)
		rgba.set(picture.rgb.subarray(from, from + 3), to);
	if (createHash('sha256').update(rgba).digest('hex') !== logged.sha256)
		return { passed: false, text: 'the file is not the picture that the app logged' };
	if (!reference) return { passed: false, text: 'not judged, because no reference was given' };
	try {
		sameBuild(reference.build, frame.engine);
	} catch (error) {
		return { passed: false, text: `not judged: ${error.message}` };
	}
	return judge(reference.picture, picture, reference.limits);
}

/**
 * Judges a whole run. `files` names the saved picture of each record. `shaderChanges` is the number
 * of shaders that the app may have changed for a driver, which is none on a phone.
 */
export function judgeFrames(run, { files = {}, reference, shaderChanges = 0 } = {}) {
	const records = run.frames.map((frame) => {
		const logged = run.pictures.find((each) => each.record === frame.record);
		const errors = {
			passed: frame.validationErrors === 0 && !frame.firstError,
			text: `${frame.validationErrors ?? 'unknown'} ${frame.firstError ?? ''}`.trim(),
		};
		const counts = { passed: frame.counts === 'equal', text: frame.counts ?? 'unknown' };
		const picture = pictureResult(frame, logged, files[frame.record], reference);
		const changes = frame.shaderChanges;
		const shaders = {
			passed: typeof changes === 'number' && changes <= shaderChanges,
			text: [changes ?? 'not reported', ...(frame.changedShaders ?? [])].join(' '),
		};
		const ok = [errors, counts, picture, shaders].every((result) => result.passed);
		const diagnostic = frame.diagnostic === true;
		return { record: frame.record, diagnostic, ok, errors, counts, picture, shaders };
	});
	const problems = [];
	if (run.appError) problems.push(`the app stopped: ${run.appError}`);
	if (run.expected === undefined) problems.push('the app did not finish its records');
	else if (run.expected !== records.length)
		problems.push(`${records.length} results for ${run.expected} records`);
	// A diagnostic record explains a difference. It can neither pass a run nor fail it.
	const counted = records.filter((record) => !record.diagnostic);
	if (counted.length === 0) problems.push('no record that a run can pass by');
	for (const record of counted)
		for (const name of ['errors', 'counts', 'picture', 'shaders'])
			if (!record[name].passed) problems.push(`${record.record}, ${name}: ${record[name].text}`);
	return { accepted: problems.length === 0, problems, records };
}

/** The results of a run, one line for each record. */
export const describeFrames = ({ records }) =>
	records
		.map(
			({ record, diagnostic, ok, errors, counts, picture, shaders }) =>
				`${record}${diagnostic ? ' (diagnostic, not counted)' : ''}: ${ok ? 'ok' : 'NOT OK'}; errors: ${errors.text}; counts: ${counts.text}; picture: ${picture.text}; changed shaders: ${shaders.text}`,
		)
		.join('\n');
