// Checks the saved games of an app on a connected device or emulator. Run from the repository root,
// with an app that shows native-store-sketch.ts:
//   bun --conditions=null3d-source tests/native/saves-android.ts --serial <device> --apk <file>
//
// The app must pass the cases that the browser passes, in the sketch and in a worker. A value that the
// app called kept must be there after the app is killed, at many moments of the writes. And what a
// game saves at the moment when the player leaves must be there at the next start: after the back
// key, after the home screen and a swipe that ends the app, in a worker, and with a new start at once.
// A game may also save one value after the other then, and the close must wait for the second one.
//
// The last part joins what can hold a close: bytes of a picture's size to save, a sound that plays, a
// long sound file that is being converted and a request that waits for a loopback server that never
// answers, which adb reverse carries into the device. No picture is drawn. The close must still end by
// its one clock (D-490), with both values whole.

import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { resolve } from 'node:path';
import { androidAdb } from '../../tools/lib/android-device.ts';

const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.SoundActivity`;
const KILLS = 12;
const ROUNDS = 5;
/** The longest close, from the moment that the player leaves (D-490). */
const CLOSE_MS = 5000;
/** How long a start waits for the app's process number after the activity reports its status. */
const PID_WAIT_MS = 5000;
/** How long a leave waits for the app process to end. */
const LEAVE_WAIT_MS = 5000;
/** How long a leave waits after HOME for the app activity to stop. */
const STOP_WAIT_MS = 3000;

const option = (name: string) => {
	const at = process.argv.indexOf(name);
	return at < 0 ? undefined : process.argv[at + 1];
};
const { adb, shell } = androidAdb(option('--serial') ?? process.env.ANDROID_SERIAL);
const apk = option('--apk');
if (!apk) throw new Error('--apk must name the app file');

/** The process number in the head of a threadtime log line. */
function pidOfLine(line: string): string | undefined {
	return /^\S+\s+\S+\s+(\d+)\s/.exec(line)?.[1];
}

/** The log lines of the given processes, with the tags that the test reads. */
function linesOf(pids: ReadonlySet<string>): string {
	const log = adb([
		'logcat',
		'-d',
		'-v',
		'threadtime',
		'-s',
		'null3d:V',
		'Null3DSound:E',
		'AndroidRuntime:E',
	]);
	return log
		.split('\n')
		.filter((line) => {
			const pid = pidOfLine(line);
			return pid !== undefined && pids.has(pid);
		})
		.join('\n');
}

/** Waits for the processes of the app that a start opened, or names the fault behind an empty set. */
async function pidsOfStart(plan: string): Promise<Set<string>> {
	const limit = performance.now() + PID_WAIT_MS;
	for (;;) {
		const pids = shell(`pidof ${PACKAGE}`, true)
			.trim()
			.split(/\s+/)
			.filter((pid) => pid !== '');
		if (pids.length > 0) return new Set(pids);
		if (performance.now() > limit) break;
		await Bun.sleep(100);
	}
	const log = adb(['logcat', '-d', '-v', 'threadtime']);
	const fault = /NULL3D_STORE failed.*|NULL3D_SOUND_FAIL.*|FATAL EXCEPTION[\s\S]*?(?=\n\n|$)/.exec(
		log,
	);
	if (fault) throw new Error(`the app failed: ${fault[0].slice(0, 500)}`);
	throw new Error(`the app has no process after its start for "${plan}"`);
}

/** The processes of the start whose lines the test reads. */
let activePids = new Set<string>();
/** The app's store and close lines that were already in the log before this start launched. */
let staleLines = new Set<string>();

/** The lines of the current start, without lines left by an earlier start. */
function freshLinesOf(pids: ReadonlySet<string>): string {
	return linesOf(pids)
		.split('\n')
		.filter((line) => line !== '' && !staleLines.has(line.replace(/\r$/, '')))
		.join('\n');
}

/** The values that the current start logged after a word. */
function logged(word: string): unknown[] {
	const log = freshLinesOf(activePids);
	const fault = /NULL3D_STORE failed.*|NULL3D_SOUND_FAIL.*|FATAL EXCEPTION[\s\S]*?(?=\n\n|$)/.exec(
		log,
	);
	if (fault) throw new Error(`the app failed: ${fault[0].slice(0, 500)}`);
	return [...log.matchAll(new RegExp(`NULL3D_STORE ${word} (.*)`, 'g'))].map(([, json = 'null']) =>
		JSON.parse(json.trim()),
	);
}

/** Waits until the app logs a word, and with `exactPlan` only a value equal to its plan. */
async function waitFor(plan: string, word: string, exactPlan = false): Promise<unknown> {
	const limit = performance.now() + 60_000;
	for (;;) {
		const found = logged(word).filter((value) => !exactPlan || value === plan);
		if (found.length > 0) return found[0];
		if (performance.now() > limit)
			throw new Error(`the app did not log "${word}" for "${plan}" in a minute`);
		await Bun.sleep(200);
	}
}

/** Starts the app with a plan, and waits until it has logged a word. */
async function start(plan: string, word: string): Promise<unknown> {
	const existing = shell(
		`logcat -d -v threadtime -s null3d:V Null3DSound:E AndroidRuntime:E | grep -E 'NULL3D_STORE |close: ended after'`,
		true,
	);
	staleLines = new Set(
		existing
			.split('\n')
			.map((line) => line.replace(/\r$/, ''))
			.filter((line) => line !== ''),
	);
	const opened = shell(`am start -W -n ${ACTIVITY} --es plan '${plan}'`);
	if (opened.includes('Status: error') || !opened.includes('Status: ok'))
		throw new Error(`the app did not start for "${plan}": ${opened.trim().slice(0, 500)}`);
	activePids = await pidsOfStart(plan);
	return waitFor(plan, word, word === 'ready');
}

const end = async (): Promise<void> => {
	shell(`am force-stop ${PACKAGE}`);
	const limit = performance.now() + LEAVE_WAIT_MS;
	while (shell(`pidof ${PACKAGE}`, true).trim() !== '') {
		if (performance.now() > limit) throw new Error('the app process stayed after force-stop');
		await Bun.sleep(100);
	}
};

/** What the device shows when the all start left no held line or no end of close. */
function afterLeave(): string {
	const pids = shell(`pidof ${PACKAGE}`, true).trim() || 'none';
	const app = freshLinesOf(activePids).split('\n').slice(-12).join('\n');
	const crash = adb(['logcat', '-d', '-b', 'crash', '-v', 'threadtime'], true)
		.split('\n')
		.slice(-10)
		.join('\n');
	return `pids now: ${pids}\napp log:\n${app}\ncrash log:\n${crash}`;
}

/** A loopback server that accepts connections and never answers, so a request stays open. */
async function startWaitServer(): Promise<{ port: number; stop: () => void }> {
	const sockets = new Set<Socket>();
	const server = createServer(() => {});
	server.on('connection', (socket: Socket) => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
	});
	const port = await new Promise<number>((resolvePort, rejectPort) => {
		const onError = (error: Error) => rejectPort(error);
		server.once('error', onError);
		server.listen(0, '127.0.0.1', () => {
			server.off('error', onError);
			const address = server.address();
			if (address === null || typeof address === 'string')
				rejectPort(new Error('the waiting server has no TCP address'));
			else resolvePort(address.port);
		});
	});
	return {
		port,
		stop: () => {
			for (const socket of sockets) socket.destroy();
			server.close();
		},
	};
}

interface AppTask {
	readonly taskId: string;
	readonly containerId: string | undefined;
	readonly containerTasks: number;
}

/** The app's tasks in the stack list, with the size of the stack that holds each. */
function listedTasks(): AppTask[] {
	const blocks = shell('am stack list')
		.trim()
		.split(/\n(?=(?:Stack|RootTask) id=\d+\b)/);
	const found: AppTask[] = [];
	for (const block of blocks) {
		const containerId = /^(?:Stack|RootTask) id=(\d+)\b/.exec(block)?.[1];
		const tasks = [...block.matchAll(/^\s*taskId=(\d+):.*$/gm)];
		for (const line of tasks) {
			const text = line[0] ?? '';
			if (!text.includes(PACKAGE)) continue;
			const taskId = /taskId=(\d+):/.exec(text)?.[1];
			if (taskId !== undefined) found.push({ taskId, containerId, containerTasks: tasks.length });
		}
	}
	return found;
}

/** The app's task and the stack that holds it, from dumpsys and the stack list. */
function appTask(): AppTask {
	const listing = shell('dumpsys activity activities');
	const resumedTask = /ResumedActivity[^\n]*dev\.null3d\.nativehost\.live\/[^\n]*?\bt(\d+)\b/.exec(
		listing,
	)?.[1];
	const records: { taskId: string; stackId: string; affinity: string }[] = [];
	for (const match of listing.matchAll(/TaskRecord\{([^}]*)\}/g)) {
		const body = match[1] ?? '';
		const taskId = /#(\d+)/.exec(body)?.[1];
		const stackId = /StackId=(\d+)/.exec(body)?.[1];
		if (taskId === undefined || stackId === undefined) continue;
		records.push({ taskId, stackId, affinity: /\bA=(\S+)/.exec(body)?.[1] ?? '' });
	}
	const activityTask = /dev\.null3d\.nativehost\.live\/[^\n]*?\bt(\d+)\b/.exec(listing)?.[1];
	const ours =
		records.find((record) => record.taskId === resumedTask) ??
		records.find((record) => record.affinity === PACKAGE) ??
		records.find((record) => record.taskId === activityTask);
	const listed = listedTasks();
	const fromList =
		listed.find((task) => task.taskId === ours?.taskId) ??
		listed.find((task) => task.taskId === resumedTask) ??
		listed.find((task) => task.taskId === activityTask) ??
		(listed.length === 1 ? listed[0] : undefined);
	if (fromList !== undefined) return fromList;
	if (ours !== undefined) {
		const ids = new Set(
			records.filter((record) => record.stackId === ours.stackId).map((record) => record.taskId),
		);
		ids.add(ours.taskId);
		return { taskId: ours.taskId, containerId: ours.stackId, containerTasks: ids.size };
	}
	if (activityTask !== undefined)
		return { taskId: activityTask, containerId: undefined, containerTasks: 1 };
	throw new Error('the list of open apps does not name the app');
}

/** True when the app's activity is stopped and no longer resumed, after HOME. */
function appStopped(): boolean {
	const listing = shell('dumpsys activity activities');
	const resumed = new RegExp(`ResumedActivity[^\\n]*${PACKAGE}`).test(listing);
	const stopped = new RegExp(
		`ActivityRecord\\{[^}]*${PACKAGE}/[^}]*\\}[\\s\\S]{0,4000}?state=STOPPED stopped=true`,
	).test(listing);
	return stopped && !resumed;
}

/** Waits after HOME until the app's activity is stopped, bounded by STOP_WAIT_MS. */
async function waitAppStopped(): Promise<boolean> {
	const limit = performance.now() + STOP_WAIT_MS;
	for (;;) {
		if (appStopped()) return true;
		if (performance.now() >= limit) return false;
		await Bun.sleep(100);
	}
}

/** Confirms the app's task has left dumpsys and the stack list, retrying briefly after a removal. */
async function taskGone(taskId: string): Promise<boolean> {
	const limit = performance.now() + 2000;
	const record = new RegExp(`Task(?:Record)?\\{[^}]*#${taskId}\\b`);
	for (;;) {
		const stacks = shell('am stack list');
		const listed = new RegExp(`^\\s*taskId=${taskId}:`, 'm').test(stacks);
		if (!listed && !record.test(shell('dumpsys activity activities'))) return true;
		if (performance.now() >= limit) return false;
		await Bun.sleep(100);
	}
}

interface LeaveOutcome {
	readonly failure?: string;
	readonly killed: boolean;
}

/** Waits for the app process to end once its task is gone, killing the cached process if it stays. */
async function processGone(): Promise<LeaveOutcome> {
	const limit = performance.now() + LEAVE_WAIT_MS;
	let nextKill = 0;
	let killed = false;
	let lastSaid = '';
	for (;;) {
		const pid = shell(`pidof ${PACKAGE}`, true).trim();
		if (pid === '') return { killed };
		const now = performance.now();
		if (now >= nextKill) {
			lastSaid = shell(`am kill ${PACKAGE}`, true).trim();
			if (/error|unknown|exception|usage|denied/i.test(lastSaid))
				return { failure: `am kill ${PACKAGE}: ${lastSaid}`, killed };
			killed = true;
			nextKill = now + 500;
		}
		if (now >= limit) {
			const why = lastSaid === '' ? '' : ` (am kill: ${lastSaid})`;
			return { failure: `the app process ${pid} stayed after its task was removed${why}`, killed };
		}
		await Bun.sleep(100);
	}
}

/** Runs a removal command, confirms the task left the lists, then ends its cached process. */
async function removeTaskBy(command: string, taskId: string): Promise<LeaveOutcome> {
	const said = shell(command, true).trim();
	if (/error|unknown|exception|usage|denied/i.test(said))
		return { failure: `${command}: ${said}`, killed: false };
	if (!(await taskGone(taskId)))
		return {
			failure: `${command}: the app task ${taskId} stayed after the command`,
			killed: false,
		};
	return processGone();
}

/** Swipes the app's card away in Recents, confirms the task is gone, and ends its cached process. */
async function swipeInRecents(taskId: string): Promise<LeaveOutcome> {
	shell('input keyevent KEYCODE_APP_SWITCH');
	await Bun.sleep(1000);
	const path = '/data/local/tmp/null3d-recents.xml';
	shell(`rm -f ${path}`, true);
	const dumped = shell(`uiautomator dump ${path}`, true).trim();
	const xml = shell(`cat ${path}`, true);
	const nodes = [...xml.matchAll(/<node\b[^>]*>/g)].map((match) => match[0]);
	const boxOf = (node: string) => {
		const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
		if (bounds === null) return undefined;
		const [, left = '0', top = '0', right = '0', bottom = '0'] = bounds;
		const box = {
			left: Number(left),
			top: Number(top),
			right: Number(right),
			bottom: Number(bottom),
		};
		return box.right > box.left && box.bottom > box.top ? box : undefined;
	};
	const boxes: { left: number; top: number; right: number; bottom: number }[] = [];
	for (const node of nodes) {
		if (!node.includes(PACKAGE) && !/null3d/i.test(node)) continue;
		const box = boxOf(node);
		if (box !== undefined) boxes.push(box);
	}
	if (boxes.length === 0) {
		for (const pattern of [/:id\/snapshot"/, /resource-id="[^"]*(?:task_view|task_card)[^"]*"/i]) {
			for (const node of nodes) {
				if (!pattern.test(node)) continue;
				const box = boxOf(node);
				if (box !== undefined) {
					boxes.push(box);
					break;
				}
			}
			if (boxes.length > 0) break;
		}
	}
	if (boxes.length === 0)
		return {
			failure: `the Recents screen showed no bounds for the app card (uiautomator: ${dumped.slice(0, 160)})`,
			killed: false,
		};
	boxes.sort(
		(a, b) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top),
	);
	const [box] = boxes;
	if (box === undefined)
		return { failure: 'the Recents screen showed no bounds for the app card', killed: false };
	const x = Math.round((box.left + box.right) / 2);
	const y = Math.round((box.top + box.bottom) / 2);
	const command = `input swipe ${x} ${y} ${x} 0 300`;
	const said = shell(command, true).trim();
	if (/error|unknown|exception|usage|denied/i.test(said))
		return { failure: `${command}: ${said}`, killed: false };
	if (!(await taskGone(taskId)))
		return { failure: `${command}: the app task ${taskId} stayed after the swipe`, killed: false };
	return processGone();
}

/** The ways in which a player leaves the app for good. */
const LEAVES: Record<string, () => Promise<void>> = {
	'the back key': async () => {
		shell('input keyevent KEYCODE_BACK');
		await Bun.sleep(3000);
	},
	'the home screen and a swipe': async () => {
		const task = appTask();
		shell('input keyevent KEYCODE_HOME');
		await Bun.sleep(300);
		const sdk = Number(shell('getprop ro.build.version.sdk').trim() || 0);
		const failures: string[] = [];
		const stopped = await waitAppStopped();
		const listed = listedTasks().find((entry) => entry.taskId === task.taskId);
		if (!stopped) {
			failures.push(`the app activity did not stop within ${STOP_WAIT_MS} ms after HOME`);
		} else if (listed === undefined) {
			failures.push(`the app task ${task.taskId} is not in am stack list after HOME`);
		} else {
			const current = listed;
			if (sdk >= 31) {
				const byTask = await removeTaskBy(`am task remove ${task.taskId}`, task.taskId);
				const taskFailure = byTask.failure;
				if (taskFailure === undefined) {
					const killNote = byTask.killed ? ' + am kill' : ' (no am kill needed)';
					console.log(
						`the home screen and a swipe: task path, am task remove ${task.taskId}${killNote}`,
					);
					return;
				}
				failures.push(taskFailure);
				const byStack = await removeTaskBy(`am stack remove ${task.taskId}`, task.taskId);
				const stackFailure = byStack.failure;
				if (stackFailure === undefined) {
					const killNote = byStack.killed ? ' + am kill' : ' (no am kill needed)';
					console.log(
						`the home screen and a swipe: stack path, am stack remove ${task.taskId}${killNote}`,
					);
					return;
				}
				failures.push(stackFailure);
			} else if (current.containerId !== undefined && current.containerTasks === 1) {
				const byStack = await removeTaskBy(`am stack remove ${current.containerId}`, task.taskId);
				const stackFailure = byStack.failure;
				if (stackFailure === undefined) {
					const killNote = byStack.killed
						? ' + am kill (stand-in for a Recents swipe: task removed, then cached process ended)'
						: ' (no am kill needed; the stack removal ended the process)';
					console.log(
						`the home screen and a swipe: stack path, am stack remove ${current.containerId}${killNote}`,
					);
					return;
				}
				failures.push(stackFailure);
			} else if (current.containerId !== undefined) {
				failures.push(
					`am stack remove ${current.containerId}: skipped because the stack holds ${current.containerTasks} tasks`,
				);
			} else {
				failures.push('am stack remove: skipped because the stack of the app task is not known');
			}
			if (sdk < 31) {
				const swiped = await swipeInRecents(task.taskId);
				const swipeFailure = swiped.failure;
				if (swipeFailure === undefined) {
					const killNote = swiped.killed
						? ' + am kill (task removed, then cached process ended)'
						: ' (no am kill needed)';
					console.log(
						`the home screen and a swipe: recents path, swiped the app card in Recents${killNote}`,
					);
					return;
				}
				failures.push(swipeFailure);
			}
		}
		throw new Error(failures.join('; ') || 'the swipe did not end the app');
	},
	'the back key, and a new start at once': async () => {
		shell('input keyevent KEYCODE_BACK');
	},
};

/** Who saves when the player leaves, by the word of the plan. */
const SAVERS: Record<string, string> = {
	leave: 'the sketch',
	worker: 'a worker',
	chain: 'the sketch in a second save after the first',
	twice: 'the sketch in two saves of one name',
};

adb(['install', '-r', resolve(apk)]);
shell(`pm clear ${PACKAGE}`);

const cases = (await start('cases', 'cases')) as { sketch: string[]; worker: string[] };
if (cases.sketch.length === 0 || cases.sketch.join() !== cases.worker.join())
	throw new Error('the sketch and the worker did not run the same cases');
console.log(`${cases.sketch.length} cases pass in the sketch and in a worker`);
await end();

for (let i = 0; i < KILLS; i += 1) {
	await start('write', 'kept');
	await Bun.sleep(500 + i * 130);
	await end();
	const kept = Number(logged('kept').at(-1));
	const found = Number(await start('read', 'found'));
	await end();
	if (!(found === kept || found === kept + 1))
		throw new Error(`the app kept ${kept} and was killed, and the next start found ${found}`);
}
console.log(`${KILLS} kills during the writes lost no kept value`);

let round = 0;
for (const [way, leave] of Object.entries(LEAVES))
	for (const who of Object.keys(SAVERS)) {
		for (let i = 0; i < ROUNDS; i += 1) {
			round += 1;
			const text = `${who} ${round}`;
			await start(`${who}:${text}`, 'ready');
			await Bun.sleep(500);
			await leave();
			const found = await start('read', 'found');
			await end();
			if (found !== text)
				throw new Error(`after ${way}, the next start found ${found} and not "${text}"`);
		}
		console.log(`${way}: what ${SAVERS[who]} saved then was there ${ROUNDS} times of ${ROUNDS}`);
	}

// The held line proves that a conversion starts as the player leaves; the close then joins the
// decoder, and its clock bounds that work with the saves. The line alone does not say how far the
// conversion had got when the close cut it.
const waitServer = await startWaitServer();
try {
	adb(['reverse', `tcp:${waitServer.port}`, `tcp:${waitServer.port}`]);
	for (let i = 0; i < ROUNDS; i += 1) {
		const text = `all ${i}`;
		const plan = `all:${text}:${waitServer.port}`;
		await start(plan, 'ready');
		await waitFor(plan, 'shown', true);
		await Bun.sleep(1000);
		shell('input keyevent KEYCODE_BACK');
		let held: { request: boolean; sound: boolean; converting: boolean } | undefined;
		let took: string | undefined;
		const limit = performance.now() + CLOSE_MS + 3000;
		for (;;) {
			const [seen] = logged('held') as (typeof held)[];
			if (seen !== undefined) held = seen;
			const ended = /close: ended after (\d+) ms/.exec(freshLinesOf(activePids))?.[1];
			if (ended !== undefined) {
				took = ended;
				break;
			}
			if (performance.now() > limit) break;
			await Bun.sleep(150);
		}
		if (!held?.request || !held.sound || !held.converting)
			throw new Error(
				`a part of the load had ended before: ${JSON.stringify(held)}\n${afterLeave()}`,
			);
		if (took === undefined) throw new Error(`the log has no end of the close\n${afterLeave()}`);
		if (Number(took) > CLOSE_MS)
			throw new Error(`the close took ${took} ms, and it may take ${CLOSE_MS}`);
		if ((await start('read', 'found')) !== text) throw new Error(`"${text}" was not saved`);
		await end();
		if ((await start(`picture:${text}`, 'found')) !== true)
			throw new Error(`the picture of "${text}" was not saved whole`);
		await end();
		console.log(
			`a picture, a sound, a conversion and an open request: closed after ${took} ms, all saved`,
		);
	}
} finally {
	adb(['reverse', '--remove', `tcp:${waitServer.port}`], true);
	waitServer.stop();
}
