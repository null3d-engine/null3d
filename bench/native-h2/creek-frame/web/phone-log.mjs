// Reads the log of the live app during a steady run of the phone frame time pass, until the app has
// written its result and had time to report a late failure.

import { failureIn, LATE_ERROR_MS } from '../../runner/lib/app-log.mjs';
import { logText, parseMarkerFromLog } from '../../runner/lib/marker.mjs';
import { sleep } from '../../runner/lib/util.mjs';

/** The log tags of the app, with the tag that Android gives an uncaught exception. */
const APP_TAGS = /\b(?:null3d|Null3DCreek|AndroidRuntime)\s*(?:\(\s*\d+\))?:/;

/**
 * The lines that the app itself logged. The app splits a long result over several lines, and a line
 * of another process between two pieces would break the result apart.
 */
const appLines = (text) =>
	String(text)
		.split('\n')
		.filter((line) => APP_TAGS.test(line))
		.join('\n');

/**
 * Waits for the app's result in the phone's log, and throws at a failure of the app. `readLog` gives
 * the log since the last read, and `onText` gets every piece of it. The GPU reports an error after it
 * has worked on the frame, so the last look at the log comes a fixed time after the result, as on
 * Chrome's side. A read that failed is no last look.
 */
export async function watchSteadyLog({
	readLog,
	onText,
	isGone,
	log,
	waitSeconds,
	startWaitSeconds,
}) {
	let deviceText = '';
	let liveText = '';
	let lastLogError;
	let resultAt = Number.POSITIVE_INFINITY;
	const deadline = Date.now() + waitSeconds * 1000;
	const startDeadline = Date.now() + startWaitSeconds * 1000;
	for (;;) {
		const readAt = Date.now();
		try {
			const raw = await readLog();
			const chunk = typeof raw === 'string' ? raw : logText(raw);
			if (chunk) {
				deviceText += `${chunk}\n`;
				onText(`${chunk}\n`);
			}
			const lines = appLines(chunk);
			if (lines) liveText += `${lines}\n`;
			lastLogError = undefined;
		} catch (error) {
			if (isGone(error)) throw error;
			if (error.message !== lastLogError) {
				lastLogError = error.message;
				log(`native log read retry: ${error.message}`);
			}
		}
		const failure = failureIn(deviceText);
		if (failure) throw new Error(`the app reported a failure: ${failure}`);
		const probeOk = /NULL3D_CREEK_STEADY_PROBE_OK/.test(liveText);
		if (probeOk && resultAt === Number.POSITIVE_INFINITY) resultAt = Date.now();
		if (readAt >= resultAt + LATE_ERROR_MS && lastLogError === undefined)
			return {
				steady: parseMarkerFromLog(liveText, 'NULL3D_CREEK_STEADY'),
				memory: parseMarkerFromLog(liveText, 'NULL3D_CREEK_PROBE_MEMORY'),
				profile: parseMarkerFromLog(liveText, 'NULL3D_CREEK_REPLAY_PROFILE'),
				probeOk,
			};
		if (liveText === '' && Date.now() >= startDeadline)
			throw new Error(`the app logged nothing within ${startWaitSeconds} s of its start`);
		if (Date.now() >= deadline)
			throw new Error(`the native steady probe did not finish within ${waitSeconds} s`);
		await sleep(2000);
	}
}
