// Reads and judges the results of the app that replays a recorded frame (creek-frame). For each
// record the app writes one CREEK_RESULT line on the calls and one CREEK_PICTURE line on the saved
// picture, then CREEK_DONE with the number of records. The app does not judge its picture: this
// module compares the saved file with a reference, by the same rules as creek-frame's own tool.

import { createHash } from 'node:crypto';
import { judge } from '../../creek-frame/web/compare.mjs';
import { loadPng } from '../../creek-frame/web/page.mjs';
import { compactLog, parseMarkersFromLog } from './marker.mjs';

/** A picture with fewer colors is blank or nearly so. */
const FEWEST_COLORS = 5000;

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

/**
 * Why the replay itself does not count, or an empty list when it does: an error, a call that is
 * missing, or a shader that the app changed for the GPU's driver.
 */
export function replayProblems({ frames, pictures, expected, appError }) {
	const problems = [];
	if (appError) problems.push(`the app stopped: ${appError}`);
	if (expected === undefined) problems.push('the app did not finish its records');
	else if (expected < 1 || frames.length !== expected)
		problems.push(`${frames.length} results for ${expected} records`);
	for (const frame of frames) {
		const say = (problem) => problems.push(`${frame.record}: ${problem}`);
		if (frame.replay !== 'clean')
			say(
				`the replay is ${frame.replay}: ${
					frame.firstError || `changed shaders: ${frame.repairedShaders?.join(', ') || 'none'}`
				}`,
			);
		if (frame.validationErrors !== 0) say(`validation errors: ${frame.validationErrors}`);
		if (frame.counts !== 'equal') say(`the calls are ${frame.counts ?? 'not compared'}`);
		const picture = pictures.find((each) => each.record === frame.record);
		if (!picture) say('the app saved no picture');
		else if (!(picture.colors >= FEWEST_COLORS)) say(`the picture has ${picture.colors} colors`);
	}
	return problems;
}

/** Whether a saved picture is whole, by the hash that the app logged, and matches the reference. */
export function judgePicture(file, logged, reference) {
	const picture = loadPng(file);
	const rgba = new Uint8Array(picture.width * picture.height * 4).fill(255);
	for (let from = 0, to = 0; from < picture.rgb.length; from += 3, to += 4)
		rgba.set(picture.rgb.subarray(from, from + 3), to);
	const sha256 = createHash('sha256').update(rgba).digest('hex');
	if (sha256 !== logged.sha256)
		return { passed: false, text: 'refused: the file is not the picture that the app logged' };
	return judge(loadPng(reference), picture);
}

/** One line on the replays. */
export const describeFrames = (frames) =>
	frames
		.map(
			({ record, replay, validationErrors, counts }) =>
				`${record}: ${replay}, ${validationErrors} validation errors, calls ${counts}`,
		)
		.join('; ');
