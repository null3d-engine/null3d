// Fixed paths for Rust compiler locations, so a built module or library holds no folder of the
// machine that built it. The WebAssembly and native builds share these options and checks.

import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The compiler option that names the Rust library's source folder by the fixed path that the
 * toolchain's own build gives it, `/rustc/<commit>`, from `rustc -vV`'s output. With the library's
 * source installed, the compiler writes that folder's place on the machine into the panic
 * locations of the library code that it compiles. Each machine then built other bytes, and so the
 * hashed name of every file that names a module differed too, and with it that file's size.
 */
export function librarySourceRemap(sysroot: string, rustcVersion: string): string {
	const commit = /^commit-hash: ([0-9a-f]+)$/m.exec(rustcVersion)?.[1];
	if (!commit)
		throw new Error(
			'rustc -vV names no commit hash, so the build cannot give the Rust library source a fixed path',
		);
	return `--remap-path-prefix=${sysroot}/lib/rustlib/src/rust=/rustc/${commit}`;
}

/**
 * The compiler option that names cargo's home folder, where it keeps the sources of the crates that
 * the build downloads, by the fixed path `/cargo`. Those crates write their source paths into
 * their panic locations as the Rust library does, from a folder in each machine's home.
 */
export function cargoHomeRemap(cargoHome: string): string {
	return `--remap-path-prefix=${cargoHome}=/cargo`;
}

/**
 * Refuses a built module or library that holds one of `folders`, the folders of the machine that
 * built it. A folder in the bytes makes each machine build other bytes, and every page that loads
 * the module would download the folder's name.
 */
export function checkNoMachineFolders(
	bytes: Uint8Array,
	folders: readonly string[],
	module: string,
): void {
	const held = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const found = folders.filter((folder) => held.includes(folder));
	if (found.length > 0)
		throw new Error(
			`${module} holds the build machine's folder ${found.join(' and ')}: give the folder a fixed path with --remap-path-prefix in the build's compiler options`,
		);
}

/** A folder's path without its trailing slashes. */
const trimmed = (folder: string) => folder.replace(/\/+$/, '');

/**
 * Each folder with one trailing slash, as a path inside it starts. The root folder is left out,
 * since every absolute path starts with it.
 */
export function machineFolders(folders: readonly string[]): string[] {
	return folders
		.map(trimmed)
		.filter((folder) => folder !== '')
		.map((folder) => `${folder}/`);
}

export interface RustMachine {
	/** The compiler options that fix the toolchain paths. */
	readonly options: string[];
	/** The machine folders that no built file may hold. */
	readonly folders: string[];
}

/**
 * The compiler options that a Rust build adds to its own, and the folders that no built file may
 * hold: the Rust toolchain's, cargo's home, the checkout's and the home folder. The compiler
 * applies the last option whose folder matches, so the library source's option comes last, in case
 * cargo's home holds it.
 */
export function rustMachine(root: string): RustMachine {
	const rustc = (args: string[]) => execFileSync('rustc', args, { cwd: root, encoding: 'utf8' });
	const sysroot = trimmed(rustc(['--print', 'sysroot']).trim());
	const cargoHome = trimmed(process.env.CARGO_HOME || join(homedir(), '.cargo'));
	return {
		options: [cargoHomeRemap(cargoHome), librarySourceRemap(sysroot, rustc(['-vV']))],
		folders: machineFolders([sysroot, cargoHome, root, homedir()]),
	};
}
