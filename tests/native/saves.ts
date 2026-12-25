// Checks the writer of an app's saved games. Run from the repository root:
//   bun run test:native-saves                       on this computer
//   bun run test:native-saves --hard-cut <avd>      on an emulator that loses its power
//
// The program saves.cpp holds the writer to known answers. Then it saves one numbered value after
// another and is killed at many different moments. The folder must hold a whole value each time, and
// no older one than the last that the writer called kept.
//
// A killed program cannot show a write that only the system's memory holds, because the system
// writes it later. So `--hard-cut` ends a whole emulator in the middle of the writes, starts it again
// and reads the value. It cuts in the middle of many writes, and at once after a single one, because a
// later write also puts the name of the one before on the disk. The same writer must lose a value there
// when it never waits for the disk, and also when it waits for the file and not for the folder that
// names it. Otherwise the check proves nothing. The emulator needs a virtual device of its own, because the check writes to
// it: its name is the argument, and the check starts and ends that emulator by itself.

import { mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { androidToolchain, run } from '../../tools/build-native.ts';
import { type AndroidAdb, androidAdb, findAdb } from '../../tools/lib/android-device.ts';

const ROOT = resolve(import.meta.dir, '../..');
const OUT = join(ROOT, 'target/native-saves');
const SOURCE = join(ROOT, 'native/host/save_files.cpp');
const KILLS = 60;
const CUTS = 5;
const DEVICE_FOLDER = '/data/local/tmp/null3d-saves';
/** The port of the emulator's console, which names its adb serial too. */
const PORT = 5650;

/** Writers with a wait too few: the wait, what takes its place, the cut that shows it, and its words. */
const CARELESS = [
	[
		'saves-no-flush',
		'return fsync(file) == 0;',
		'return file >= 0;',
		'write',
		'never waits for the disk',
	],
	[
		'saves-no-folder-flush',
		'return folder && Flush(folder.get());',
		'return static_cast<bool>(folder);',
		'once',
		'does not wait for the folder',
	],
] as const;

/** Compiles the program with one source of the writer. */
async function compile(name: string, cxx: string, source: string, flags: string[] = []) {
	const program = join(OUT, name);
	await run([
		cxx,
		...['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', ...flags],
		...[`-I${join(ROOT, 'native/host')}`, join(ROOT, 'tests/native/saves.cpp'), source],
		...['-lz', '-o', program],
	]);
	return program;
}

/** Runs a program of this check and returns what it printed. */
async function ask(...command: string[]): Promise<string> {
	const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'inherit' });
	const said = await new Response(child.stdout).text();
	await child.exited;
	return said.trim();
}

/** The number that a program printed last, or what it said in its place. */
function numberOf(output: string): number {
	const last = output.trim().split('\n').at(-1) ?? '';
	if (!/^\d+$/.test(last)) throw new Error(`the program said "${last}" in place of a number`);
	return Number(last);
}

/** Starts the endless writes and collects the numbers that the writer called kept. */
function startWrites(command: string[]) {
	const writes = Bun.spawn(command, { stdout: 'pipe', stderr: 'inherit' });
	let said = '';
	const ended = (async () => {
		for await (const part of writes.stdout) said += new TextDecoder().decode(part);
	})();
	return {
		async started() {
			const limit = performance.now() + 30_000;
			while (!said.includes('\n')) {
				if (performance.now() > limit) throw new Error('no value was saved in 30 seconds');
				await Bun.sleep(1);
			}
		},
		/** Kills the program here, and gives the last whole line that it printed. */
		async kill() {
			writes.kill('SIGKILL');
			await writes.exited;
			await ended;
			return numberOf(said.slice(0, said.lastIndexOf('\n')));
		},
	};
}

async function checkHere(): Promise<void> {
	const program = await compile('saves', 'clang++', SOURCE);
	const folder = join(OUT, 'folder');
	const fresh = () => {
		rmSync(folder, { recursive: true, force: true });
		mkdirSync(folder, { recursive: true });
	};
	fresh();
	const said = await ask(program, 'check', folder);
	if (said !== 'passed') throw new Error(said || 'the program ended early');
	const again = await ask(program, 'again', folder);
	if (again !== 'passed') throw new Error(again || 'the second process ended early');
	console.log('the writer gives the known answers, in its first process and in a second one');

	fresh();
	let ahead = 0;
	for (let i = 0; i < KILLS; i += 1) {
		const writes = startWrites([program, 'write', folder]);
		await writes.started();
		await Bun.sleep((i * 37) % 60);
		const kept = await writes.kill();
		const found = numberOf(await ask(program, 'read', folder));
		// The last write can have ended on the disk before the program could say so.
		if (found !== kept && found !== kept + 1)
			throw new Error(`value ${kept} was kept, and value ${found} is there after the kill`);
		ahead += found - kept;
	}
	console.log(
		`${KILLS} kills left a whole value that is not older than the last kept one; ${ahead} held the write that had just ended`,
	);
}

/** An emulator that this check starts and ends. */
class Emulator {
	private child: Bun.Subprocess | undefined;
	readonly device: AndroidAdb = androidAdb(`emulator-${PORT}`);

	constructor(private readonly avd: string) {}

	async start(): Promise<void> {
		const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk');
		this.child = Bun.spawn(
			[
				join(sdk, 'emulator/emulator'),
				...['-avd', this.avd, '-port', String(PORT), '-no-window', '-no-audio'],
				...['-no-boot-anim', '-no-snapshot', '-memory', '4096'],
			],
			{ stdout: Bun.file(join(OUT, 'emulator.log')), stderr: 'inherit' },
		);
		const limit = performance.now() + 240_000;
		while (this.device.shell('getprop sys.boot_completed', true).trim() !== '1') {
			if (this.child.exitCode !== null) throw new Error('the emulator ended while it started');
			if (performance.now() > limit) throw new Error('the emulator did not start in 4 minutes');
			await Bun.sleep(2000);
		}
	}

	/** Ends the emulator with no word to the system in it, as a phone whose battery is pulled. */
	async cut(): Promise<void> {
		this.child?.kill('SIGKILL');
		await this.child?.exited;
		this.child = undefined;
		// adb drops the device a moment later.
		await Bun.sleep(2000);
	}
}

/** A cut in the middle of writes without end, or right after a single write. */
type Cut = 'write' | 'once';

/** Cuts the emulator up to several times, and says whether a cut lost a kept value. */
async function losesValue(emulator: Emulator, program: string, cut: Cut): Promise<boolean> {
	const folder = `${DEVICE_FOLDER}/${program}-${cut}`;
	const { device } = emulator;
	for (let i = 0; i < CUTS; i += 1) {
		await emulator.start();
		device.shell(`mkdir -p ${folder}`);
		device.adb(['push', join(OUT, program), `${DEVICE_FOLDER}/${program}.run`]);
		// The program itself must outlast the cut, and it is not what the check is about.
		device.shell(`chmod 755 ${DEVICE_FOLDER}/${program}.run && sync`);
		const tool = `${DEVICE_FOLDER}/${program}.run`;
		const writes = startWrites([
			...[findAdb(), '-s', `emulator-${PORT}`, 'exec-out'],
			`${tool} ${cut} ${folder}`,
		]);
		await writes.started();
		if (cut === 'write') await Bun.sleep(3000 + i * 700);
		await emulator.cut();
		const kept = await writes.kill();
		await emulator.start();
		const said = device.shell(`${tool} read ${folder}`).trim();
		console.log(
			`${program}, ${cut}, cut ${i + 1}: value ${kept} was kept, and the folder holds ${said}`,
		);
		await emulator.cut();
		if (!/^\d+$/.test(said) || Number(said) < kept) return true;
	}
	return false;
}

async function checkCuts(avd: string): Promise<void> {
	const { cxx } = androidToolchain();
	await compile('saves-android', cxx, SOURCE, ['-static-libstdc++']);
	const text = await Bun.file(SOURCE).text();
	for (const [name, wait, none] of CARELESS) {
		if (text.split(wait).length !== 2)
			throw new Error('a wait for the disk is not where the check looks');
		const careless = join(OUT, `${name}.cpp`);
		await Bun.write(careless, text.replace(wait, none));
		await compile(name, cxx, careless, ['-static-libstdc++']);
	}
	const emulator = new Emulator(avd);
	try {
		for (const cut of ['once', 'write'] as const)
			if (await losesValue(emulator, 'saves-android', cut))
				throw new Error('a cut lost a value that the writer called kept');
		for (const [name, , , cut, what] of CARELESS)
			if (!(await losesValue(emulator, name, cut)))
				throw new Error(`a writer that ${what} lost nothing, so the check is blind`);
		console.log(`${2 * CUTS} cuts lost nothing, and both writers with a wait too few did`);
	} finally {
		await emulator.cut();
	}
}

mkdirSync(OUT, { recursive: true });
const at = process.argv.indexOf('--hard-cut');
if (at < 0) await checkHere();
else {
	const avd = process.argv[at + 1];
	if (!avd) throw new Error('--hard-cut needs the name of a virtual device of its own');
	await checkCuts(avd);
}
