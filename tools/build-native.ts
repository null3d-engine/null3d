// Builds the engine's core as a native library: crates/null3d-native, whose C interface is
// crates/null3d-native/include/null3d.h. Run from the repository root:
//   bun tools/build-native.ts             build for this computer
//   bun tools/build-native.ts --android   build for 64-bit Arm Android devices, and check the library
//   bun tools/build-native.ts --android --abi x86_64   build for 64-bit x86 Android devices
//
// The Android build needs the Rust target and the NDK that this file names. ANDROID_NDK_HOME gives
// the NDK's folder where it lies outside the Android SDK.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { checkLibraryPageSize } from './lib/native-16kb.ts';
import { checkNoMachineFolders, rustMachine } from './lib/rust-remap.ts';

const ROOT = join(import.meta.dir, '..');

/** The NDK that every native build of the repository uses. */
export const NDK_VERSION = '28.2.13676358';

/** The oldest Android version that runs the engine, as its API level. */
const ANDROID_API = 29;

/** The Android processor ABIs that the native builds support. */
export const ANDROID_ABIS = ['arm64-v8a', 'x86_64'] as const;

/** One Android processor ABI that the native builds support. */
export type AndroidAbi = (typeof ANDROID_ABIS)[number];

/** The Rust target for each Android ABI. */
export const ANDROID_TARGETS: Readonly<Record<AndroidAbi, string>> = {
	'arm64-v8a': 'aarch64-linux-android',
	x86_64: 'x86_64-linux-android',
};

/** Reads an Android ABI from a command line or a property, with Arm as the default. */
export function parseAndroidAbi(text: string | undefined = undefined): AndroidAbi {
	if (text === undefined || text === '') return 'arm64-v8a';
	if ((ANDROID_ABIS as readonly string[]).includes(text)) return text as AndroidAbi;
	throw new Error(`unknown Android ABI ${text}; use ${ANDROID_ABIS.join(' or ')}`);
}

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

/** The NDK toolchain for one Android ABI. */
export function androidToolchain(abi: AndroidAbi = 'arm64-v8a'): AndroidToolchain {
	const tools = ndkTools();
	const target = ANDROID_TARGETS[abi];
	const prefix = join(tools, `${target}${ANDROID_API}-`);
	return {
		tools,
		cxx: `${prefix}clang++`,
		cc: `${prefix}clang`,
		ar: join(tools, 'llvm-ar'),
		target,
	};
}

/** Throws unless an Android library passes Google Play's full 16 KB memory page rule. */
export async function checkAlignment(_tools: string, library: string): Promise<void> {
	checkLibraryPageSize(library, readFileSync(library));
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
	abi = 'arm64-v8a',
}: {
	android?: boolean;
	webMath?: boolean;
	abi?: AndroidAbi;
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
	const target = ANDROID_TARGETS[abi];
	const tools = ndkTools();
	const linker = join(tools, `${target}${ANDROID_API}-clang`);
	const remap = rustMachine(ROOT);
	const linkerVariable = `CARGO_TARGET_${target.toUpperCase().replaceAll('-', '_')}_LINKER`;
	await run([...command, '--target', target], {
		[linkerVariable]: linker,
		CARGO_ENCODED_RUSTFLAGS: remap.options.join('\x1f'),
	});
	const path = join(ROOT, folder, target, 'release/libnull3d_native.so');
	await checkAlignment(tools, path);
	checkNoMachineFolders(readFileSync(path), remap.folders, path);
	await checkExports([join(tools, 'llvm-nm'), '-D', '--defined-only'], path);
	return { path, cxx: `${linker}++`, target };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const at = args.indexOf('--abi');
	if (at !== -1 && args[at + 1] === undefined) throw new Error('--abi needs an Android ABI');
	const abi = parseAndroidAbi(at === -1 ? undefined : args[at + 1]);
	const android = args.includes('--android');
	if (at !== -1 && !android) throw new Error('--abi applies only with --android');
	const { path } = await buildNative({ android, abi });
	console.log(`${path}: ${(Bun.file(path).size / 1024).toFixed(0)} KB`);
}
