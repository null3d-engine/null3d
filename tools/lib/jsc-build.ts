// Verifies a built libjsc.so against the pinned WebKitGTK JavaScriptCore inputs, its build
// manifest, its 16 KB page alignment and the hashes pinned for each builder operating system. The
// build script writes the manifest beside the libraries; this module reads it, so CI verifies the
// same artifact that the Android app packs.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NDK_VERSION } from '../build-native.ts';
import { checkLibraryPageSize } from './native-16kb.ts';

/** The Android ABIs that a libjsc build can target. */
export type JscAbi = 'arm64-v8a' | 'x86_64';

/** The builder host families whose builds can differ in bytes. */
export type JscBuilderOs = 'darwin' | 'linux';

const JSC_DIR = 'bench/native-h2/jsc-choice';

/** Every script, patch and control file whose bytes can change a libjsc build. */
export const JSC_BUILD_FILES = [
	'scripts/build-webkit.sh',
	'scripts/common.sh',
	'scripts/manifest.ts',
	'scripts/notices.ts',
	'scripts/check-alignment.ts',
	'scripts/check-exports.ts',
	'scripts/webkit-android.patch',
	'scripts/jsc-api.map',
	'scripts/icu-data-filter.json',
] as const;

const PINNED_INPUTS = {
	webkit: {
		version: '2.54.5',
		url: 'https://webkitgtk.org/releases/webkitgtk-2.54.5.tar.xz',
		sha256: '006a84c92c71a7f168d4dce7db8b3cbe7bd92fe6cb5c87565cdbfd56aedbd7b1',
	},
	icu: {
		version: '79.1',
		url: 'https://github.com/unicode-org/icu/releases/download/release-79.1',
		sourceSha256: '06fa63ecb521048f8082f12ad988f6b678d90cbd88aafce24cbc94902b191d99',
		dataSha256: 'b3a430009bb5fab77b1a4b98fab85cc8f887e26d4e4166121724298ae14d7224',
	},
} as const;

const PINNED_FILES: Readonly<Record<'patch' | 'apiMap' | 'icuDataFilter', string>> = {
	patch: 'scripts/webkit-android.patch',
	apiMap: 'scripts/jsc-api.map',
	icuDataFilter: 'scripts/icu-data-filter.json',
};

const PINNED_BUILD = {
	apiLevel: 29,
	configuration: 'Release',
	cFlags: '-g0 <prefix maps>',
	cxxFlags: '-g0 -DU_STATIC_IMPLEMENTATION=1 <prefix maps>',
	icuCFlags: '-O2 -fPIC -ffunction-sections -fdata-sections <prefix maps>',
	icuCxxFlags: '-O2 -fPIC -ffunction-sections -fdata-sections <prefix maps>',
	linkerFlags:
		'-Wl,-z,max-page-size=16384 -Wl,--gc-sections -Wl,--no-undefined -Wl,--version-script=<root>/scripts/jsc-api.map',
	filePrefixMaps: ['<work>=/webkit', '<ndk>=/ndk', '<root>=/jsc-choice'],
	soname: 'libjsc.so',
} as const;

/**
 * The verified libjsc SHA-256 values for each builder OS and ABI. A hash comes here after a
 * bootstrap build on that builder OS passes the manifest, alignment and export checks and a
 * reviewer accepts its reported hash. CI requires a committed hash for its builder OS.
 */
export const JSC_PINNED_SHA256: Readonly<Record<JscBuilderOs, Partial<Record<JscAbi, string>>>> = {
	darwin: {
		'arm64-v8a': 'f62746b72b84d5dfae36ff6c3e0db945cb863e5c87dbee0c3866d1bfb1410862',
		x86_64: '43043ae957136bb3ead7fc313b4b11c18dd205472082262ee48eb2290474af36',
	},
	linux: {
		x86_64: '9d20ffc0d9dde5e880adb3d5cd4d9221f14f2c38484d30548f5b975901937fe0',
	},
};

interface JscManifest {
	engine: string;
	inputs: {
		webkit: { version: string; url: string; sha256: string };
		icu: { version: string; url: string; sourceSha256: string; dataSha256: string };
		patch: { file: string; sha256: string };
		apiMap: { file: string; sha256: string };
		icuDataFilter: { file: string; sha256: string };
		scripts: Record<string, { file: string; sha256: string }>;
		marker: string;
	};
	build: {
		apiLevel: number;
		abis: string[];
		configuration: string;
		cFlags: string;
		cxxFlags: string;
		icuCFlags: string;
		icuCxxFlags: string;
		linkerFlags: string;
		filePrefixMaps: string[];
		soname: string;
	};
	tools: Record<string, string>;
	outputs: Record<string, { file: string; bytes: number; sha256: string }>;
}

export interface VerifiedJsc {
	readonly abi: JscAbi;
	readonly sha256: string;
	readonly bytes: number;
	readonly builderOs: JscBuilderOs;
	readonly pinned: boolean;
}

function sha256(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function fileSha256(path: string): string {
	return sha256(readFileSync(path));
}

function fail(message: string): never {
	throw new Error(`libjsc verification failed: ${message}`);
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
	if (value !== null && typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
			a.localeCompare(b),
		);
		return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
	}
	return JSON.stringify(value);
}

function checkEqual(label: string, actual: unknown, expected: unknown): void {
	if (canonical(actual) !== canonical(expected)) {
		fail(`${label} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
	}
}

function currentBuilderOs(): JscBuilderOs {
	let system: string;
	try {
		system = execFileSync('uname', ['-s'], { encoding: 'utf8' }).trim();
	} catch {
		fail('could not read the builder operating system from uname');
	}
	if (system === 'Darwin') return 'darwin';
	if (system === 'Linux') return 'linux';
	fail(`unsupported builder operating system: ${system}`);
}

function checkTools(tools: Record<string, unknown>): void {
	for (const name of [
		'host',
		'ndk',
		'clang',
		'cmake',
		'ninja',
		'perl',
		'python',
		'ruby',
		'gperf',
		'patch',
		'tar',
	]) {
		if (typeof tools[name] !== 'string' || (tools[name] as string).length === 0)
			fail(`the build manifest lacks tool version ${name}`);
	}
	if (!(tools.ndk as string).startsWith(`${NDK_VERSION} `))
		fail(`the build manifest names NDK ${String(tools.ndk)}, expected ${NDK_VERSION}`);
	if (!(tools.clang as string).includes('Android ('))
		fail(`the build manifest names an unexpected Clang: ${String(tools.clang)}`);
	if (!(tools.cmake as string).startsWith('cmake version 3.22.1'))
		fail(`the build manifest names an unexpected CMake: ${String(tools.cmake)}`);
	if (!(tools.ninja as string).startsWith('1.10'))
		fail(`the build manifest names an unexpected Ninja: ${String(tools.ninja)}`);
}

function checkElfLibrary(library: string, bytes: Buffer, abi: JscAbi): void {
	if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46) {
		fail(`${library} is not an ELF file`);
	}
	if (bytes[4] !== 2) fail(`${library} is not a 64-bit ELF file`);
	if (bytes[5] !== 1) fail(`${library} is not a little-endian ELF file`);
	if (bytes.readUInt16LE(16) !== 3) fail(`${library} is not a shared library`);
	const machine = bytes.readUInt16LE(18);
	const expected = abi === 'x86_64' ? 62 : 183;
	if (machine !== expected) {
		fail(`${library} has ELF machine ${machine}, expected ${expected} for ${abi}`);
	}
}

/** Checks a SHA-256 against the committed pin for one builder OS and ABI. */
export function verifyJscPin({
	builderOs,
	abi,
	sha256: actual,
	allowUnpinned = false,
	pins = JSC_PINNED_SHA256,
}: {
	builderOs: JscBuilderOs;
	abi: JscAbi;
	sha256: string;
	allowUnpinned?: boolean;
	pins?: Readonly<Record<JscBuilderOs, Partial<Record<JscAbi, string>>>>;
}): boolean {
	const pinnedHash = pins[builderOs][abi];
	if (pinnedHash === undefined) {
		if (!allowUnpinned) {
			fail(
				`the ${builderOs} ${abi} libjsc SHA-256 ${actual} has no committed pinned hash; run the native-jsc bootstrap workflow, review its artifact, then add the hash to JSC_PINNED_SHA256`,
			);
		}
		return false;
	}
	if (actual !== pinnedHash) {
		fail(
			`the ${builderOs} ${abi} libjsc SHA-256 ${actual}, expected the pinned build ${pinnedHash}`,
		);
	}
	return true;
}

/**
 * Checks a built library against its build manifest, the pinned inputs, scripts and build flags,
 * its ELF identity and page alignment, and the pinned hash for the real builder OS. Returns the
 * verified output identity.
 */
export function verifyJscBuild({
	root,
	abi,
	library,
	manifestPath,
	checkAlignment = true,
	allowUnpinned = false,
}: {
	root: string;
	abi: JscAbi;
	library: string;
	manifestPath: string;
	checkAlignment?: boolean;
	allowUnpinned?: boolean;
}): VerifiedJsc {
	if (!existsSync(manifestPath)) fail(`missing build manifest ${manifestPath}`);
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as JscManifest;
	checkEqual('engine', manifest.engine, 'webkit2545');
	checkEqual('webkit inputs', manifest.inputs?.webkit, PINNED_INPUTS.webkit);
	checkEqual('ICU inputs', manifest.inputs?.icu, PINNED_INPUTS.icu);
	for (const [field, file] of Object.entries(PINNED_FILES)) {
		const entry = manifest.inputs?.[field as keyof typeof PINNED_FILES];
		checkEqual(`${field} file`, entry?.file, file);
		const path = join(root, JSC_DIR, file);
		if (!existsSync(path)) fail(`missing pinned input ${path}`);
		checkEqual(`${field} SHA-256`, entry?.sha256, fileSha256(path));
	}
	const expectedScripts = Object.fromEntries(
		JSC_BUILD_FILES.map((file) => {
			const path = join(root, JSC_DIR, file);
			if (!existsSync(path)) fail(`missing build file ${path}`);
			return [file, { file, sha256: fileSha256(path) }];
		}),
	);
	checkEqual('build scripts', manifest.inputs?.scripts, expectedScripts);
	const markerText = [
		PINNED_INPUTS.webkit.url,
		PINNED_INPUTS.webkit.sha256,
		PINNED_INPUTS.icu.url,
		PINNED_INPUTS.icu.version,
		PINNED_INPUTS.icu.sourceSha256,
		PINNED_INPUTS.icu.dataSha256,
		fileSha256(join(root, JSC_DIR, 'scripts/webkit-android.patch')),
		fileSha256(join(root, JSC_DIR, 'scripts/icu-data-filter.json')),
		fileSha256(join(root, JSC_DIR, 'scripts/jsc-api.map')),
	].join('\n');
	checkEqual('input marker', manifest.inputs?.marker, sha256(Buffer.from(`${markerText}\n`)));
	checkEqual('API level', manifest.build?.apiLevel, PINNED_BUILD.apiLevel);
	checkEqual('build configuration', manifest.build?.configuration, PINNED_BUILD.configuration);
	checkEqual('C flags', manifest.build?.cFlags, PINNED_BUILD.cFlags);
	checkEqual('C++ flags', manifest.build?.cxxFlags, PINNED_BUILD.cxxFlags);
	checkEqual('ICU C flags', manifest.build?.icuCFlags, PINNED_BUILD.icuCFlags);
	checkEqual('ICU C++ flags', manifest.build?.icuCxxFlags, PINNED_BUILD.icuCxxFlags);
	checkEqual('linker flags', manifest.build?.linkerFlags, PINNED_BUILD.linkerFlags);
	checkEqual('prefix maps', manifest.build?.filePrefixMaps, PINNED_BUILD.filePrefixMaps);
	checkEqual('SONAME', manifest.build?.soname, PINNED_BUILD.soname);
	if (!Array.isArray(manifest.build?.abis) || !manifest.build.abis.includes(abi))
		fail(`the build manifest does not name ABI ${abi}`);
	const tools = manifest.tools as unknown as Record<string, unknown>;
	checkTools(tools);
	const builderOs = currentBuilderOs();
	const host = tools.host as string;
	if (builderOs === 'darwin' && !host.startsWith('macOS ')) {
		fail(`the build manifest host ${host} does not match the Darwin builder`);
	}
	if (builderOs === 'linux' && !host.startsWith('Linux ')) {
		fail(`the build manifest host ${host} does not match the Linux builder`);
	}
	const output = manifest.outputs?.[abi];
	checkEqual(`${abi} output file`, output?.file, `${abi}/libjsc.so`);
	if (!existsSync(library)) fail(`missing library ${library}`);
	const bytes = readFileSync(library);
	checkElfLibrary(library, bytes, abi);
	const actual = sha256(bytes);
	checkEqual(`${abi} output size`, output?.bytes, statSync(library).size);
	checkEqual(`${abi} output SHA-256`, output?.sha256, actual);
	if (checkAlignment) checkLibraryPageSize(library, bytes);
	const pinned = verifyJscPin({ builderOs, abi, sha256: actual, allowUnpinned });
	return {
		abi,
		sha256: actual,
		bytes: bytes.length,
		builderOs,
		pinned,
	};
}

/** Checks that a library exports exactly the public C API symbols from the headers and map. */
export function checkJscExports(library: string, root: string, ndkTools: string): void {
	const script = join(root, JSC_DIR, 'scripts/check-exports.ts');
	const result = Bun.spawnSync(
		[
			'bun',
			script,
			'--library',
			library,
			'--headers',
			join(root, JSC_DIR, 'engines/webkit2545/include/JavaScriptCore'),
			'--map-file',
			join(root, JSC_DIR, 'scripts/jsc-api.map'),
			'--ndk-tools',
			ndkTools,
		],
		{ cwd: root, stdout: 'pipe', stderr: 'pipe' },
	);
	if (result.exitCode !== 0) {
		fail(
			`the exported symbols do not match the public API:\n${result.stdout.toString()}${result.stderr.toString()}`.trimEnd(),
		);
	}
}
