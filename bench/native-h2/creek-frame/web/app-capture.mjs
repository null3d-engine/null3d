// One picture run of the live app on a cloud phone: uploads the app, starts one of its screens, reads
// the log until the picture is ready, copies the picture out of the phone, and closes the phone. The
// whole device log is then read for a failure that the live readings missed.

import { failureIn } from '../../runner/lib/app-log.mjs';
import { sleep, writeText } from '../../runner/lib/util.mjs';

const READ_EVERY_MS = 2000;
/** The wait between the app's last line and the copy of the picture, in milliseconds. */
const SETTLE_MS = 1000;

/** Stops the run when the app logged a failure. */
function refuseFailure(text) {
	const failure = failureIn(text);
	if (failure) throw new Error(`the app reported a failure: ${failure}`);
}

/**
 * Runs one capture and returns what `use` makes of the log and the picture's bytes. `finished` says
 * when a log holds the whole run, and `stalled` may name the reason why the app will not get there.
 * The session counts as passed when nothing failed and `accepts` takes the answer. The log is
 * saved to `logPath`, also for a run that fails.
 */
export async function captureInApp({
	service,
	app,
	phone,
	names,
	component,
	extras,
	pullPaths,
	waitSeconds,
	finished,
	stalled = () => undefined,
	use,
	accepts = () => true,
	logPath,
}) {
	service.closeOnStop();
	const appUrl = await service.upload(app);
	service.log(`uploaded: ${appUrl}`);
	const session = await service.open(appUrl, phone, names);
	service.log(`session: ${session.id}`);
	let text = '';
	let answer;
	let fault;
	try {
		await session.open(component, extras);
		const startedAt = Date.now();
		for (;;) {
			text += `${await session.readLog()}\n`;
			refuseFailure(text);
			if (finished(text)) break;
			const seconds = (Date.now() - startedAt) / 1000;
			const reason = stalled(text, seconds);
			if (reason) throw new Error(reason);
			if (seconds > waitSeconds)
				throw new Error(`the capture did not finish within ${waitSeconds} s`);
			await sleep(session.logPause(READ_EVERY_MS));
		}
		await sleep(SETTLE_MS);
		answer = await use({
			text,
			bytes: await session.pull(pullPaths),
			sessionId: session.id,
			appUrl,
		});
	} catch (error) {
		fault = error;
	}
	const { log: whole, mark, notClosed } = await service.close(session, finished);
	if (notClosed) service.log(`WARNING  ${notClosed}`);
	text += whole;
	writeText(logPath, service.redact(text));
	try {
		refuseFailure(text);
	} catch (error) {
		fault ??= error;
	}
	await mark(fault === undefined && accepts(answer));
	if (fault) throw fault;
	return answer;
}
