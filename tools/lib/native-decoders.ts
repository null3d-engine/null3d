// The native meshoptimizer decoder, meshoptimizer level planner calls and Basis Universal
// transcoder: their pinned sources, and the commands that compile them into a static library for
// the shared host. The web build runs the WebAssembly modules in packages/engine/vendor; these use
// the same upstream versions and compiler definitions, so the two write the same bytes. The sources
// download into target/native-decoders, which git ignores.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type AndroidAbi, androidToolchain, run } from '../build-native.ts';
import { BASIS_DEFINITIONS, BASIS_SOURCE } from './basis-transcoder.ts';
import { unpack } from './emsdk.ts';

/** The repository's root. */
export const REPO_ROOT = join(import.meta.dirname, '../..');

/**
 * meshoptimizer 1.3.0 (tag v1.3), the source that the npm package meshoptimizer@1.3.0 packs its
 * WebAssembly modules from, and the SHA-256 of its source archive.
 */
export const MESHOPT_SOURCE = {
	folder: 'meshoptimizer-1.3',
	url: 'https://github.com/zeux/meshoptimizer/archive/refs/tags/v1.3.tar.gz',
	sha256: 'ca4f47d451201593904b9e3067fa54b65db94bc34ab5173864950862b748a145',
};

/** Where the pinned decoder sources live. */
export const DECODER_SOURCES = join(REPO_ROOT, 'target/native-decoders/sources');

/** Where the compiled decoders go. */
export const DECODER_BUILD = join(REPO_ROOT, 'target/native-decoders/build');

/** The compiler and archiver for a target. */
interface DecoderTools {
	readonly cxx: string;
	readonly cc: string;
	readonly ar: string;
}

/** The files and library that a decoder build made. */
export interface NativeDecoderBuild {
	readonly objects: string[];
	readonly library: string;
	readonly cli?: string;
	readonly meshoptRoot: string;
	readonly basisRoot: string;
}

function toolsFor(target: 'host' | 'android', abi: AndroidAbi = 'arm64-v8a'): DecoderTools {
	if (target === 'android') {
		const tools = androidToolchain(abi);
		return { cxx: tools.cxx, cc: tools.cc, ar: tools.ar };
	}
	return {
		cxx: process.env.CXX ?? 'clang++',
		cc: process.env.CC ?? 'clang',
		ar: process.env.AR ?? 'ar',
	};
}

/** Downloads and verifies the pinned decoder sources, and gives back their folders. */
export async function prepareDecoderSources(): Promise<{ meshoptRoot: string; basisRoot: string }> {
	await unpack(join(DECODER_SOURCES, 'meshopt'), 'meshoptimizer', MESHOPT_SOURCE);
	await unpack(join(DECODER_SOURCES, 'basis'), 'basis', BASIS_SOURCE);
	return {
		meshoptRoot: join(DECODER_SOURCES, 'meshopt', MESHOPT_SOURCE.folder),
		basisRoot: join(DECODER_SOURCES, 'basis', BASIS_SOURCE.folder),
	};
}

/**
 * Compiles the native decoders and their shared wrapper into a static library. A host build also
 * links the command-line test driver that the parity test runs.
 */
export async function buildNativeDecoders({
	target = 'host',
	root = REPO_ROOT,
	sanitize = false,
	abi = 'arm64-v8a',
}: {
	target?: 'host' | 'android';
	root?: string;
	sanitize?: boolean;
	abi?: AndroidAbi;
} = {}): Promise<NativeDecoderBuild> {
	const { meshoptRoot, basisRoot } = await prepareDecoderSources();
	const tools = toolsFor(target, abi);
	const out = join(
		DECODER_BUILD,
		target === 'android' ? `android-${abi}` : sanitize ? 'host-sanitized' : 'host',
	);
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });

	const header = join(root, 'native/host');
	const definitions = BASIS_DEFINITIONS.filter((definition) => definition !== 'NDEBUG').map(
		(definition) => `-D${definition}`,
	);
	// WebAssembly leaves multiply-add pairs unfused. Native arm64 contracts them, which changes a
	// near-tie in Basis's BC7 mode choice and wrote other bytes on some blocks.
	const sanitize_flags = sanitize
		? [
				'-O1',
				'-g',
				'-fno-omit-frame-pointer',
				'-fsanitize=address,undefined',
				'-fno-sanitize-recover=all',
			]
		: ['-O3'];
	const common = [
		...sanitize_flags,
		'-DNDEBUG',
		'-fno-strict-aliasing',
		'-ffp-contract=off',
		'-fPIC',
	];
	const pthread = target === 'host' ? ['-pthread'] : [];
	const objects: string[] = [];
	const compile = async (compiler: string, args: string[], source: string, name: string) => {
		const object = join(out, `${name}.o`);
		await run([...compiler.split(' '), ...args, '-c', source, '-o', object]);
		objects.push(object);
	};

	for (const [name, file] of [
		['meshopt-vertexcodec', 'vertexcodec.cpp'],
		['meshopt-indexcodec', 'indexcodec.cpp'],
		['meshopt-vertexfilter', 'vertexfilter.cpp'],
		['meshopt-simplifier', 'simplifier.cpp'],
		['meshopt-vcacheoptimizer', 'vcacheoptimizer.cpp'],
		['meshopt-clusterizer', 'clusterizer.cpp'],
		['meshopt-meshletutils', 'meshletutils.cpp'],
		['meshopt-allocator', 'allocator.cpp'],
	] as const) {
		await compile(
			tools.cxx,
			['-std=c++17', ...common, `-I${join(meshoptRoot, 'src')}`],
			join(meshoptRoot, 'src', file),
			name,
		);
	}
	for (const [name, file] of [
		['meshopt_decoder', 'meshopt_decoder.cpp'],
		['meshopt_levels', 'meshopt_levels.cpp'],
	] as const) {
		await compile(
			tools.cxx,
			[
				'-std=c++17',
				...common,
				'-Wall',
				'-Wextra',
				'-Werror',
				`-I${header}`,
				`-I${join(meshoptRoot, 'src')}`,
			],
			join(header, file),
			name,
		);
	}

	await compile(
		tools.cxx,
		['-std=c++17', ...common, ...pthread, ...definitions, `-I${join(basisRoot, 'transcoder')}`],
		join(basisRoot, 'transcoder/basisu_transcoder.cpp'),
		'basisu_transcoder',
	);
	await compile(
		tools.cc,
		[...common, ...definitions],
		join(basisRoot, 'zstd/zstddeclib.c'),
		'zstddeclib',
	);
	await compile(
		tools.cxx,
		[
			'-std=c++17',
			...common,
			'-Wall',
			'-Wextra',
			'-Werror',
			...pthread,
			...definitions,
			`-I${header}`,
			`-I${join(basisRoot, 'transcoder')}`,
		],
		join(header, 'basis_transcoder.cpp'),
		'basis_transcoder',
	);

	const library = join(out, 'libnull3d_decoders.a');
	await run([tools.ar, 'rcs', library, ...objects]);

	let cli: string | undefined;
	if (target === 'host') {
		cli = join(out, 'decoders');
		const sanitizer_link = sanitize
			? [
					'-O1',
					'-g',
					'-fno-omit-frame-pointer',
					'-fsanitize=address,undefined',
					'-fno-sanitize-recover=all',
				]
			: ['-O2'];
		await run([
			tools.cxx,
			'-std=c++20',
			...sanitizer_link,
			'-Wall',
			'-Wextra',
			'-Werror',
			'-pthread',
			'-I',
			header,
			join(root, 'tests/native/decoders.cpp'),
			library,
			'-o',
			cli,
		]);
	}
	return { objects, library, cli, meshoptRoot, basisRoot };
}
