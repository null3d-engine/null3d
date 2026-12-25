// The connected Android device or emulator: choosing one, installing the app, pushing a newer
// sketch into its files folder, reloading the sketch, and showing its log.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The activity that every generated app starts. */
export const APP_ACTIVITY = 'dev.null3d.app.MainActivity';

/** The adb program: NULL3D_ADB, the SDK's platform-tools, or adb from PATH. */
export function findAdb() {
	if (process.env.ADB) return process.env.ADB;
	const sdk =
		process.env.ANDROID_HOME ??
		process.env.ANDROID_SDK_ROOT ??
		join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
	const candidate = join(sdk, 'platform-tools', 'adb');
	return existsSync(candidate) ? candidate : 'adb';
}

/**
 * Runs adb and returns its output. Throws with the output when it fails, unless `allowFailure`.
 *
 * @param {string[]} args
 * @param {{ allowFailure?: boolean }} [options]
 */
export function adbSync(args, { allowFailure = false } = {}) {
	const result = spawnSync(findAdb(), args, {
		encoding: 'utf8',
		maxBuffer: 128 * 1024 * 1024,
	});
	if (result.error) throw new Error(`cannot run adb: ${result.error.message}`);
	const output = String(result.stdout ?? '') + String(result.stderr ?? '');
	if (result.status !== 0 && !allowFailure)
		throw new Error(`adb ${args.join(' ')} failed:\n${output.trim()}`);
	return { status: result.status ?? 1, output };
}

/**
 * Lists connected devices, with the state that adb reports for each.
 * @returns {{ serial: string, state: string, model: string }[]}
 */
export function listDevices() {
	const lines = adbSync(['devices', '-l']).output.split('\n');
	const devices = [];
	for (const line of lines) {
		if (line.trim() === '' || line.startsWith('List of devices') || line.startsWith('*')) continue;
		const match = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
		if (!match) continue;
		const serial = match[1] ?? '';
		const state = match[2] ?? '';
		const rest = match[3] ?? '';
		const model = /(?:^|\s)model:(\S+)/.exec(rest)?.[1] ?? '';
		devices.push({ serial, state, model });
	}
	return devices;
}

/**
 * The serial of the one usable device, or of `wanted` when given.
 *
 * @param {string | undefined} wanted
 * @returns {{ serial: string, state: string, model: string }}
 */
export function chooseDevice(wanted) {
	const devices = listDevices();
	if (wanted) {
		const found = devices.find((device) => device.serial === wanted);
		if (!found)
			throw new Error(
				`no Android device with serial ${wanted} is connected. Connected: ${devices.map((d) => `${d.serial} (${d.state})`).join(', ') || 'none'}`,
			);
		if (found.state !== 'device')
			throw new Error(`Android device ${wanted} is ${found.state}, not ready`);
		return found;
	}
	const ready = devices.filter((device) => device.state === 'device');
	if (ready.length === 0) {
		const seen = devices.length
			? devices.map((d) => `${d.serial} (${d.state})`).join(', ')
			: 'none';
		throw new Error(
			`no Android device or emulator is ready. Start one, or connect a phone with USB debugging on. Devices: ${seen}`,
		);
	}
	if (ready.length > 1)
		throw new Error(
			`more than one Android device is connected (${ready.map((d) => d.serial).join(', ')}); choose one with --serial <id>`,
		);
	return /** @type {{ serial: string, state: string, model: string }} */ (ready[0]);
}

/**
 * The processor ABI of a device, in the names that the library uses.
 *
 * @param {string} serial
 */
export function deviceAbi(serial) {
	const abi = adbSync(['-s', serial, 'shell', 'getprop', 'ro.product.cpu.abi']).output.trim();
	if (abi === 'arm64-v8a' || abi === 'x86_64') return abi;
	if (abi.startsWith('arm64')) return 'arm64-v8a';
	if (abi.startsWith('x86_64')) return 'x86_64';
	throw new Error(
		`the device reports processor ABI ${abi || 'unknown'}, which null3D does not build`,
	);
}

/**
 * Installs the debug APK, replacing an older install and keeping the app's data.
 *
 * @param {string} serial
 * @param {string} apk
 */
export function installApk(serial, apk) {
	const output = adbSync(['-s', serial, 'install', '-r', apk]).output;
	if (!/Success/i.test(output)) throw new Error(`adb did not install ${apk}:\n${output.trim()}`);
}

/**
 * Removes the sketch that an earlier development run pushed into the app's files folder.
 *
 * @param {string} serial
 * @param {string} appId
 */
export function clearPushedAssets(serial, appId) {
	adbSync(['-s', serial, 'shell', `run-as ${appId} sh -c 'rm -rf files/null3d files/.null3d.*'`], {
		allowFailure: true,
	});
}

/**
 * The shell steps that receive the sketch tar stream, unpack it into a versioned folder, and
 * switch the `null3d` pointer to it with one rename. A failed unpack or switch keeps the old
 * pointer and removes the new folder.
 */
export const PUSH_ASSETS_SCRIPT =
	'cd files 2>/dev/null || { mkdir -p files && cd files; } || exit 1; ' +
	'next=".null3d.next.$$"; while [ -e "$next" ]; do next="$next.x"; done; mkdir -p "$next" || exit 1; ' +
	'tar -xf - -C "$next" || { rm -rf "$next"; exit 1; }; ' +
	'old=""; if [ -L null3d ]; then old=$(readlink null3d); elif [ -e null3d ]; then old=".null3d.dir.$$"; mv null3d "$old" || { rm -rf "$next"; exit 1; }; fi; ' +
	'ln -s "$next" ".null3d.link.$$" || { rm -rf "$next"; exit 1; }; ' +
	'mv -f -T ".null3d.link.$$" null3d 2>/dev/null || { rm -f null3d; mv -f ".null3d.link.$$" null3d; } || { rm -rf ".null3d.link.$$" "$next"; exit 1; }; ' +
	'if [ -n "$old" ] && [ "$old" != "$next" ]; then rm -rf "$old"; fi; ' +
	'for d in .null3d.next.*; do [ "$d" = "$next" ] && continue; [ -e "$d" ] && rm -rf "$d"; done; exit 0';

/**
 * Copies the sketch's files into the app's files folder through run-as, as a tar stream. This
 * needs the debug app, whose process can read its own private files.
 *
 * @param {string} serial
 * @param {string} appId
 * @param {string} source
 * @returns {Promise<void>}
 */
export function pushAssets(serial, appId, source) {
	return new Promise((resolve, reject) => {
		const tar = spawn('tar', ['--format=ustar', '-cf', '-', '-C', source, '.'], {
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const remote = spawn(
			findAdb(),
			['-s', serial, 'shell', `run-as ${appId} sh -c '${PUSH_ASSETS_SCRIPT}'`],
			{
				stdio: ['pipe', 'pipe', 'pipe'],
			},
		);
		let remoteError = '';
		let tarError = '';
		remote.stderr.on('data', (/** @type {unknown} */ chunk) => (remoteError += String(chunk)));
		tar.stderr.on('data', (/** @type {unknown} */ chunk) => (tarError += String(chunk)));
		tar.stdout.pipe(remote.stdin);
		/** @type {Error | null} */
		let failed = null;
		tar.once('error', (error) => {
			failed = new Error(`cannot run tar: ${error.message}`);
			remote.kill();
		});
		remote.once('error', (error) => {
			failed = new Error(`cannot run adb: ${error.message}`);
			tar.kill();
		});
		remote.once('close', (code) => {
			if (failed) return reject(failed);
			if (code !== 0)
				return reject(
					new Error(`pushing the sketch to ${appId} failed:\n${(remoteError || tarError).trim()}`),
				);
			resolve(undefined);
		});
	});
}

/**
 * Starts the app's activity, stopping an old process first.
 *
 * @param {string} serial
 * @param {string} appId
 * @param {{ options?: string, preset?: string }} [start]
 */
export function startApp(serial, appId, { options, preset } = {}) {
	const args = ['-s', serial, 'shell', 'am', 'start', '-S', '-n', `${appId}/${APP_ACTIVITY}`];
	if (options) args.push('--es', 'null3d_options', options);
	if (preset) args.push('--es', 'null3d_preset', preset);
	const result = adbSync(args, { allowFailure: true });
	const problem = reloadProblem(result.status, result.output);
	if (problem) throw new Error(`could not start ${appId}:\n${problem}`);
}

/**
 * Why `am start` failed, or null when it printed the expected start line and no error.
 *
 * @param {number} status
 * @param {string} output
 */
export function reloadProblem(status, output) {
	const text = String(output ?? '').trim();
	if (status !== 0) return text || `am start exited with status ${status}`;
	if (/(^|\n)\s*Error:/.test(text)) return text;
	if (!/Starting: Intent/.test(text)) return text || 'am start printed no Starting: Intent line';
	return null;
}

/**
 * Asks the running app to stop the sketch and start it again from its assets.
 *
 * @param {string} serial
 * @param {string} appId
 */
export function reloadApp(serial, appId) {
	const result = adbSync(
		[
			'-s',
			serial,
			'shell',
			'am',
			'start',
			'-n',
			`${appId}/${APP_ACTIVITY}`,
			'--ez',
			'null3d_reload',
			'true',
		],
		{ allowFailure: true },
	);
	const problem = reloadProblem(result.status, result.output);
	if (problem) throw new Error(`could not send the reload to ${appId}:\n${problem}`);
}

/**
 * Streams the app's log to this process's output. Console logs from the sketch go to the tag
 * `null3d`; the app's lifecycle lines go to `Null3D`.
 *
 * @param {string} serial
 * @param {{ onLine?: (line: string) => void }} [options]
 */
export function streamLogs(serial, { onLine } = {}) {
	const child = spawn(
		findAdb(),
		['-s', serial, 'logcat', '-v', 'brief', '-s', 'null3d:V', 'Null3D:V', 'AndroidRuntime:E'],
		{ stdio: ['ignore', 'pipe', 'pipe'] },
	);
	const emit = (/** @type {unknown} */ chunk) => {
		const text = String(chunk);
		if (onLine) for (const line of text.split('\n')) if (line.trim() !== '') onLine(line);
		process.stdout.write(text);
	};
	child.stdout.on('data', emit);
	child.stderr.on('data', emit);
	return {
		stop() {
			if (child.exitCode === null) child.kill();
		},
	};
}

/**
 * Clears the log buffer, so the next run's lines arrive alone.
 *
 * @param {string} serial
 */
export function clearLogs(serial) {
	adbSync(['-s', serial, 'logcat', '-c'], { allowFailure: true });
}
