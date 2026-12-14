// Builds the engine's core as a native library: crates/null3d-native, whose C interface is
// crates/null3d-native/include/null3d.h. Run from the repository root:
//   bun tools/build-native.ts             build for this computer
//   bun tools/build-native.ts --android   build for 64-bit Arm Android devices, and check the library
//
// The Android build needs the Rust target and the NDK that this file names. ANDROID_NDK_HOME gives
// the NDK's folder where it lies outside the Android SDK.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');

/** The NDK that every native build of the repository uses. */
export const NDK_VERSION = '28.2.13676358';

/** The oldest Android version that runs the engine, as its API level. */
const ANDROID_API = 29;

const ANDROID_TARGET = 'aarch64-linux-android';

/** Android loads a library on each device only when its segments start at a multiple of this. */
const PAGE_BYTES = 16 * 1024;

export interface NativeLibrary {
	/** The library's file. */
	path: string;
	/** The C++ compiler that makes programs for the same system. */
	cxx: string;
	/** The Rust target that the library was built for. */
	target: string;
}

/** The host's Rust target, as `rustc` names it. */
function hostTarget(): string {
	const printed = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
	const host = /^host: (.+)$/m.exec(printed)?.[1]?.trim();
	if (!host) throw new Error('rustc -vV printed no host target');
	return host;
}

/** Runs a command, shows its output, and throws where it fails. */
export async function run(command: string[], env: Record<string, string> = {}): Promise<void> {
	const child = Bun.spawn(command, {
		cwd: ROOT,
		env: { ...process.env, ...env },
		stdout: 'inherit',
		stderr: 'inherit',
	});
	const code = await child.exited;
	if (code !== 0) throw new Error(`${command.slice(0, 3).join(' ')} failed with code ${code}`);
}

/** The folder of the NDK's compilers and tools. */
export function ndkTools(): string {
	const sdk =
		process.env.ANDROID_HOME ??
		join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
	const ndk = process.env.ANDROID_NDK_HOME ?? join(sdk, 'ndk', NDK_VERSION);
	const system = process.platform === 'darwin' ? 'darwin-x86_64' : 'linux-x86_64';
	const tools = join(ndk, 'toolchains/llvm/prebuilt', system, 'bin');
	if (!existsSync(tools))
		throw new Error(`no NDK in ${ndk}: install ndk;${NDK_VERSION}, or set ANDROID_NDK_HOME`);
	return tools;
}

/** The NDK compilers and archiver that build a shared native C++ extension for Android. */
export interface AndroidToolchain {
	readonly tools: string;
	readonly cxx: string;
	readonly cc: string;
	readonly ar: string;
	readonly target: string;
}

/** The NDK toolchain for 64-bit Arm Android. */
export function androidToolchain(): AndroidToolchain {
	const tools = ndkTools();
	const prefix = join(tools, `${ANDROID_TARGET}${ANDROID_API}-`);
	return {
		tools,
		cxx: `${prefix}clang++`,
		cc: `${prefix}clang`,
		ar: join(tools, 'llvm-ar'),
		target: ANDROID_TARGET,
	};
}

/** Throws unless every segment of an Android library starts at a multiple of a 16 KB page. */
export async function checkAlignment(tools: string, library: string): Promise<void> {
	const headers = await Bun.$`${join(tools, 'llvm-readelf')} -lW ${library}`.text();
	const alignments = headers
		.split('\n')
		.filter((line) => line.trim().startsWith('LOAD'))
		.map((line) => Number(line.trim().split(/\s+/).at(-1)));
	if (alignments.length === 0 || alignments.some((bytes) => bytes % PAGE_BYTES !== 0))
		throw new Error(`${library} has segments aligned to ${alignments.join(', ')} bytes`);
}

/** Throws unless a library exports the functions that its header declares, and no others. */
async function checkExports(nm: string[], library: string): Promise<void> {
	const header = await Bun.file(join(ROOT, 'crates/null3d-native/include/null3d.h')).text();
	const declared = new Set(Array.from(header.matchAll(/\b(null3d_\w+)\(/g), ([, name]) => name));
	const symbols = await Bun.$`${nm} ${library}`.text();
	const exported = new Set(
		Array.from(symbols.matchAll(/\bT _?(null3d_\w+)$/gm), ([, name]) => name),
	);
	const apart = [...declared, ...exported].filter(
		(name) => !declared.has(name) || !exported.has(name),
	);
	if (apart.length > 0)
		throw new Error(
			`null3d.h declares and ${library} exports other functions: ${apart.join(', ')}`,
		);
}

/**
 * Builds the library for this computer, or with `android` for an Android device. With `webMath` it
 * has the web build's mathematics, and goes to a folder of its own, since nobody ships that build.
 */
export async function buildNative({
	android = false,
	webMath = false,
} = {}): Promise<NativeLibrary> {
	const folder = webMath ? 'target/web-math' : 'target';
	const command = ['cargo', 'build', '--release', '-p', 'null3d-native', '--target-dir', folder];
	if (webMath) command.push('--features', 'web-math');
	if (!android) {
		await run(command);
		const mac = process.platform === 'darwin';
		const name = mac ? 'libnull3d_native.dylib' : 'libnull3d_native.so';
		const path = join(ROOT, folder, 'release', name);
		await checkExports(mac ? ['nm', '-gU'] : ['nm', '-D', '--defined-only'], path);
		return { path, cxx: 'clang++', target: hostTarget() };
	}
	const tools = ndkTools();
	const linker = join(tools, `${ANDROID_TARGET}${ANDROID_API}-clang`);
	await run([...command, '--target', ANDROID_TARGET], {
		CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: linker,
	});
	const path = join(ROOT, folder, ANDROID_TARGET, 'release/libnull3d_native.so');
	await checkAlignment(tools, path);
	await checkExports([join(tools, 'llvm-nm'), '-D', '--defined-only'], path);
	return { path, cxx: `${linker}++`, target: ANDROID_TARGET };
}

if (import.meta.main) {
	const { path } = await buildNative({ android: process.argv.includes('--android') });
	console.log(`${path}: ${(Bun.file(path).size / 1024).toFixed(0)} KB`);
}
