import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
	addReleaseInstance,
	artifactFiles,
	artifactsKey,
	type BuildJob,
	baseTreeDamaged,
	buildCodeHash,
	buildLog,
	CORE_WASM_OPT_ARGS,
	cargoHomeRemap,
	checkHeapStart,
	checkNoMachineFolders,
	compilerOptions,
	currentArtifactKeys,
	keepOnlyArtifacts,
	librarySourceRemap,
	lockedVersion,
	machineFolders,
	parseOptions,
	readArtifacts,
	releaseTarget,
	runBuilds,
	sharedGlue,
	sizeCheckLock,
	sizesOnlyBuildsCompiler,
	type ToolVersions,
	toolInputs,
	toolsKey,
	VARIANTS,
	variantKey,
	variantStagingFolder,
	writeArtifacts,
} from './build-wasm';
import { CACHE_ROOT, cargoTargetBase } from './lib/build-cache';
import { compilerInputStamp, inputFiles } from './lib/shader-modules';

/** The crate folders of the modules that the tools and the add-ons load, whose files key their entry. */
const TOOL_FOLDERS = [
	'crates/null3d-shaders-wasm',
	'crates/null3d-assets-wasm',
	'crates/null3d-terrain',
	'crates/null3d-splats',
	'crates/null3d-sound',
];

describe('parseOptions', () => {
	it('reads the size check, its base, the base build, the names build, the pages build, an earlier build and the base alone', () => {
		expect(parseOptions([])).toEqual({
			checkSize: false,
			sizesOnly: false,
			keepNames: false,
			pagesOnly: false,
			prebuilt: false,
			printBase: false,
			cacheKey: false,
			keepCurrent: false,
			noCache: false,
		});
		expect(parseOptions(['--check-size', '--base', 'origin/main'])).toEqual({
			checkSize: true,
			base: 'origin/main',
			sizesOnly: false,
			keepNames: false,
			pagesOnly: false,
			prebuilt: false,
			printBase: false,
			cacheKey: false,
			keepCurrent: false,
			noCache: false,
		});
		expect(parseOptions(['--check-size', '--prebuilt'])).toMatchObject({
			checkSize: true,
			prebuilt: true,
		});
		expect(parseOptions(['--print-base', '--base', 'HEAD^'])).toMatchObject({
			printBase: true,
			cacheKey: false,
			base: 'HEAD^',
		});
		expect(parseOptions(['--sizes-only']).sizesOnly).toBe(true);
		expect(parseOptions(['--names']).keepNames).toBe(true);
		expect(parseOptions(['--no-cache']).noCache).toBe(true);
		expect(parseOptions(['--keep-current']).keepCurrent).toBe(true);
		expect(parseOptions(['--pages-only', '--names', '--no-cache'])).toMatchObject({
			pagesOnly: true,
			keepNames: true,
			noCache: true,
		});
	});

	it('reads the key of the artifacts that CI keeps', () => {
		expect(parseOptions(['--cache-key']).cacheKey).toBe(true);
	});

	it('rejects unknown options, a base without a commit or a check, and builds that exclude each other', () => {
		expect(() => parseOptions(['--update-size'])).toThrow('unknown option --update-size');
		expect(() => parseOptions(['--check-size', '--base'])).toThrow('--base needs a commit');
		expect(() => parseOptions(['--base', 'main'])).toThrow('--base names the commit');
		expect(() => parseOptions(['--check-size', '--names'])).toThrow('cannot measure sizes');
		expect(() => parseOptions(['--sizes-only', '--names'])).toThrow('cannot measure sizes');
		expect(() => parseOptions(['--check-size', '--sizes-only'])).toThrow(
			'cannot also run the check',
		);
		for (const other of ['--check-size', '--sizes-only'])
			expect(() => parseOptions(['--pages-only', other])).toThrow(
				'--pages-only makes no size report',
			);
		for (const other of ['--names', '--pages-only', '--sizes-only'])
			expect(() => parseOptions(['--prebuilt', other])).toThrow(
				'--prebuilt measures the files of an earlier build',
			);
		for (const other of ['--check-size', '--prebuilt', '--sizes-only'])
			expect(() => parseOptions(['--print-base', other])).toThrow('--print-base builds nothing');
	});

	it('reads a part of a split size check, and the run that judges every part', () => {
		expect(parseOptions(['--check-size', '--prebuilt', '--part', '2/6'])).toMatchObject({
			checkSize: true,
			prebuilt: true,
			part: { index: 2, count: 6 },
		});
		expect(
			parseOptions([
				'--check-size',
				'--prebuilt',
				'--judge-parts',
				'target/size-parts',
				'--base',
				'HEAD^',
			]),
		).toMatchObject({ judgeParts: 'target/size-parts', base: 'HEAD^' });
		expect(parseOptions(['--check-size', '--prebuilt'])).not.toHaveProperty('part');
	});

	it('rejects a split size check without its values, outside a check of an earlier build, or mixed', () => {
		const check = ['--check-size', '--prebuilt'];
		expect(() => parseOptions([...check, '--part'])).toThrow('--part needs a part as <i>/<n>');
		expect(() => parseOptions([...check, '--part', '7/6'])).toThrow('a part is <i>/<n>');
		expect(() => parseOptions([...check, '--judge-parts'])).toThrow(
			'--judge-parts needs the folder',
		);
		for (const options of [['--check-size'], ['--prebuilt'], []])
			for (const split of [
				['--part', '1/2'],
				['--judge-parts', 'parts'],
			])
				expect(() => parseOptions([...options, ...split])).toThrow(
					'each needs --check-size --prebuilt',
				);
		expect(() => parseOptions([...check, '--part', '1/2', '--judge-parts', 'parts'])).toThrow(
			'in separate runs',
		);
		expect(() => parseOptions([...check, '--part', '1/2', '--base', 'HEAD^'])).toThrow(
			'--part judges nothing',
		);
	});
});

describe('sizesOnlyBuildsCompiler', () => {
	it('tells a build script that builds the shader compiler for sizes-only from an older one', () => {
		const script = readFileSync(join(import.meta.dirname, 'build-wasm.ts'), 'utf8');
		expect(sizesOnlyBuildsCompiler(script)).toBe(true);
		const older = script.replaceAll('SIZES_ONLY_TOOLS', 'TOOLS_SKIPPED');
		expect(sizesOnlyBuildsCompiler(older)).toBe(false);
	});
});

describe('lockedVersion', () => {
	it('reads a package version from Cargo.lock', () => {
		const lock =
			'[[package]]\nname = "once_cell"\nversion = "1.21.4"\n\n[[package]]\nname = "wasm-bindgen"\nversion = "0.2.129"\n';
		expect(lockedVersion(lock, 'wasm-bindgen')).toBe('0.2.129');
		expect(() => lockedVersion(lock, 'missing')).toThrow('missing is not in Cargo.lock');
	});
});

describe('releaseTarget', () => {
	it('names the prebuilt wasm-bindgen download for each supported machine', () => {
		expect(releaseTarget('darwin', 'arm64')).toBe('aarch64-apple-darwin');
		expect(releaseTarget('darwin', 'x64')).toBe('x86_64-apple-darwin');
		expect(releaseTarget('linux', 'x64')).toBe('x86_64-unknown-linux-musl');
		expect(() => releaseTarget('win32', 'x64')).toThrow('no prebuilt wasm-bindgen');
	});
});

describe('addReleaseInstance', () => {
	const glue = [
		'let cachedFloat64ArrayMemory0 = null;',
		'let cachedTextDecoder = new TextDecoder();',
		'let cachedUint8ArrayMemory0 = null;',
		'let wasmModule, wasmInstance, wasm;',
		'function initSync(module, memory) {',
		'    if (wasm !== undefined) return wasm;',
		'}',
		'',
	].join('\n');

	it('adds functions that drop every view of its memory, and the instance with them', () => {
		const released = addReleaseInstance(glue);
		expect(released.startsWith(glue)).toBe(true);
		expect(released.slice(glue.length)).toBe(
			[
				'',
				'export function dropMemoryViews() {',
				'    cachedFloat64ArrayMemory0 = null;',
				'    cachedUint8ArrayMemory0 = null;',
				'}',
				'',
				'export function releaseInstance() {',
				'    wasmModule = wasmInstance = wasm = undefined;',
				'    dropMemoryViews();',
				'}',
				'',
			].join('\n'),
		);
	});

	it('fails on glue that holds its instance in another way', () => {
		expect(() => addReleaseInstance(glue.replace('wasmInstance, ', ''))).toThrow(
			'update addReleaseInstance',
		);
	});
});

describe('checkHeapStart', () => {
	/** A module's first bytes up to an import section with a shared memory of `initial` pages. */
	const withMemory = (initial: number) => {
		const entry = [1, 0x61, 1, 0x6d, 2, 3, initial, 0x80, 0x80, 0x04];
		return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 2, entry.length + 1, 1, ...entry]);
	};

	it('passes when wasm-bindgen added one page', () => {
		expect(() => checkHeapStart(withMemory(17), withMemory(18))).not.toThrow();
	});

	it('fails on any other count, which would move the heap onto its pages', () => {
		expect(() => checkHeapStart(withMemory(17), withMemory(17))).toThrow('BINDGEN_PAGES');
		expect(() => checkHeapStart(withMemory(17), withMemory(19))).toThrow('19 pages');
	});
});

describe('librarySourceRemap', () => {
	const sysroot = '/Users/someone/.rustup/toolchains/nightly-2026-09-26-aarch64-apple-darwin';

	it("names the library source by the toolchain's own fixed path", () => {
		const version = 'rustc 1.92.0-nightly\nbinary: rustc\ncommit-hash: 5ceaf6608eb3\nhost: x\n';
		expect(librarySourceRemap(sysroot, version)).toBe(
			`--remap-path-prefix=${sysroot}/lib/rustlib/src/rust=/rustc/5ceaf6608eb3`,
		);
	});

	it('fails when the compiler names no commit, rather than build bytes that differ by machine', () => {
		expect(() => librarySourceRemap(sysroot, 'rustc 1.92.0\ncommit-hash: unknown\n')).toThrow(
			'no commit hash',
		);
	});
});

describe('cargoHomeRemap', () => {
	it("names cargo's home, where the downloaded crates' sources live, by a fixed path", () => {
		expect(cargoHomeRemap('/home/runner/.cargo')).toBe(
			'--remap-path-prefix=/home/runner/.cargo=/cargo',
		);
	});
});

describe('machineFolders', () => {
	it('gives each folder one trailing slash, so a path inside it matches', () => {
		expect(machineFolders(['/home/runner/.cargo/', '/home/runner//', '/srv/null3d'])).toEqual([
			'/home/runner/.cargo/',
			'/home/runner/',
			'/srv/null3d/',
		]);
	});

	it('leaves out the root folder, which starts every absolute path', () => {
		expect(machineFolders(['/', '/home/runner'])).toEqual(['/home/runner/']);
	});
});

describe('compilerOptions', () => {
	it("hands cargo a variant's options in order, then the added ones, each whole", () => {
		const added = ['--remap-path-prefix=/Users/some one/.cargo=/cargo'];
		const options = compilerOptions(VARIANTS[1]!.rustflags, added).CARGO_ENCODED_RUSTFLAGS;
		expect(options?.split('\x1f')).toEqual([...VARIANTS[1]!.rustflags.split(' '), ...added]);
		expect(compilerOptions(VARIANTS[0]!.rustflags, []).CARGO_ENCODED_RUSTFLAGS).toBe(
			VARIANTS[0]!.rustflags.split(' ').join('\x1f'),
		);
	});
});

describe('sharedGlue', () => {
	const glue = (pages: number, body = '') =>
		`memory: memory || new WebAssembly.Memory({initial:${pages}})\n${body}        module_or_path = new URL('null3d_bg.wasm', import.meta.url);\n`;

	it("gives one glue for cores that differ in their memory's first size, and names no core", () => {
		const shared = sharedGlue([glue(18), glue(19)]);
		expect(shared).toContain('initial:18');
		expect(shared).not.toContain('null3d_bg.wasm');
	});

	it('refuses cores that need different glue, and a glue it does not know', () => {
		expect(() => sharedGlue([glue(18), glue(18, 'import x;')])).toThrow('cannot share one file');
		expect(() => sharedGlue(['x', 'x'])).toThrow('update sharedGlue');
	});
});

describe('checkNoMachineFolders', () => {
	const folders = ['/home/runner/.rustup/toolchains/x/', '/home/runner/'];
	const module = (text: string) => new TextEncoder().encode(`\0asm${text}`);

	it('passes a module whose paths are all fixed or relative', () => {
		const paths = '/rustc/5ceaf66/library/core/src/str.rs crates/null3d-render/src/taa.rs';
		expect(() => checkNoMachineFolders(module(paths), folders, 'the core')).not.toThrow();
	});

	it('names each folder of the build machine that the module holds', () => {
		const path = '/home/runner/.rustup/toolchains/x/lib/rustlib/src/rust/library/core/src/str.rs';
		expect(() => checkNoMachineFolders(module(path), folders, 'the core')).toThrow(
			"the core holds the build machine's folder /home/runner/.rustup/toolchains/x/ and /home/runner/",
		);
	});
});

const TOOLS: ToolVersions = {
	rust: 'channel = "nightly-2026-09-26"',
	bindgen: '0.2.129-aarch64-apple-darwin',
	wasmOpt: '132.0.0-darwin-arm64',
};

describe('variantKey', () => {
	it('is the same for the same inputs and differs for a changed source, flag, variant or tool', () => {
		const variant = VARIANTS[0]!;
		const key = variantKey(variant, 'stamp', false, TOOLS);
		expect(variantKey(variant, 'stamp', false, TOOLS)).toBe(key);
		expect(variantKey(variant, 'other sources', false, TOOLS)).not.toBe(key);
		expect(variantKey(variant, 'stamp', true, TOOLS)).not.toBe(key);
		expect(variantKey(VARIANTS[1]!, 'stamp', false, TOOLS)).not.toBe(key);
		expect(variantKey(variant, 'stamp', false, { ...TOOLS, rust: 'other' })).not.toBe(key);
		expect(variantKey(variant, 'stamp', false, { ...TOOLS, bindgen: '0.2.130' })).not.toBe(key);
		expect(variantKey(variant, 'stamp', false, { ...TOOLS, wasmOpt: '133.0.0' })).not.toBe(key);
	});
});

describe('artifactsKey', () => {
	it("is one key of this checkout's artifacts, the same at each call", () => {
		const key = artifactsKey();
		expect(key).toMatch(/^[0-9a-f]{64}$/);
		expect(artifactsKey()).toBe(key);
	});

	it('names an entry for each core variant and one for the tools, each its own key', () => {
		const keys = currentArtifactKeys();
		expect(keys).toHaveLength(VARIANTS.length + 1);
		expect(new Set(keys).size).toBe(keys.length);
	});
});

describe('keepOnlyArtifacts', () => {
	it('removes every entry but the named ones, and leaves a lock and an entry that a build is writing', () => {
		const base = mkdtempSync(join(tmpdir(), 'null3d-artifacts-'));
		try {
			for (const name of ['a', 'b', 'c', 'd.123.partial']) mkdirSync(join(base, name));
			writeFileSync(join(base, 'e.lock'), '');
			expect(keepOnlyArtifacts(base, new Set(['a'])).sort()).toEqual(['b', 'c']);
			expect(readdirSync(base).sort()).toEqual(['a', 'd.123.partial', 'e.lock']);
			expect(keepOnlyArtifacts(join(base, 'missing'), new Set())).toEqual([]);
		} finally {
			rmSync(base, { recursive: true, force: true });
			rmSync(`${base}.prune.lock`, { recursive: true, force: true });
		}
	});
});

describe('CORE_WASM_OPT_ARGS', () => {
	/** A module whose export calls a function with a loop over `stores` stores, its only caller. */
	const moduleWith = (stores: number) => `(module
		(memory (export "memory") 1)
		(func $fill (param $at i32) (param $end i32)
			(loop $next
				${Array.from({ length: stores }, (_, k) => `(i32.store8 offset=${k * 3} (local.get $at) (i32.const ${k + 1}))`).join('\n\t\t\t\t')}
				(local.set $at (i32.add (local.get $at) (i32.const 1)))
				(br_if $next (i32.lt_u (local.get $at) (local.get $end)))))
		(func (export "run") (param $end i32)
			(call $fill (i32.const 0) (local.get $end))))`;

	/** How many functions are left in such a module after wasm-opt with `options`. */
	function functionsAfter(options: readonly string[], stores: number): number {
		const folder = mkdtempSync(join(tmpdir(), 'null3d-wasm-opt-'));
		try {
			const source = join(folder, 'module.wat');
			writeFileSync(source, moduleWith(stores));
			const text = execFileSync(
				join(import.meta.dir, '../node_modules/.bin/wasm-opt'),
				[...options, source, '-S', '-o', '-'],
				{ encoding: 'utf8' },
			);
			return text.match(/^ \(func /gm)?.length ?? 0;
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}

	it('keep a large function with one caller apart, which -O3 alone moves into its caller', () => {
		expect(functionsAfter(['-O3'], 100)).toBe(1);
		expect(functionsAfter(CORE_WASM_OPT_ARGS, 100)).toBe(2);
	});

	it('move a small function into its only caller', () => {
		expect(functionsAfter(CORE_WASM_OPT_ARGS, 1)).toBe(1);
	});
});

describe('buildCodeHash', () => {
	it('changes with each module of the build that decides what an entry holds', () => {
		// The script sets the flags and the staging, the glue module rewrites every built module, and
		// the remap module gives the options that hide the machine's folders. None is a Rust source, so
		// none reaches the sources' stamp, and without this an edit here would keep serving an entry
		// an earlier version wrote.
		const files = ['tools/build-wasm.ts', 'tools/lib/core-sources.ts', 'tools/lib/rust-remap.ts'];
		const root = mkdtempSync(join(tmpdir(), 'null3d-code-'));
		try {
			for (const file of files) {
				mkdirSync(dirname(join(root, file)), { recursive: true });
				cpSync(join(process.cwd(), file), join(root, file));
			}
			for (const file of files) {
				const before = buildCodeHash(root);
				expect(buildCodeHash(root)).toBe(before);
				writeFileSync(join(root, file), '// another line\n', { flag: 'a' });
				expect(buildCodeHash(root)).not.toBe(before);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('variantStagingFolder', () => {
	it('stages inside the checkout, in a folder of its own', () => {
		// A shared staging folder lets one build's rm -rf take another's half-written core out from
		// under wasm-opt. The process id keeps two builds from sharing one staging folder even in the
		// same checkout, which is what lets ordinary builds run at the same time.
		for (const variant of VARIANTS) {
			const staged = variantStagingFolder(variant);
			expect(staged.startsWith(`${process.cwd()}/target/`)).toBe(true);
			expect(staged.endsWith(`out-${process.pid}`)).toBe(true);
		}
	});
});

describe('sizeCheckLock', () => {
	it('gives two checkouts two lock files, each inside its own target folder', () => {
		// A lock in the shared cache root serialised the whole machine: every size check on a Mac
		// waited on one file, and a size check holds it across its base build.
		expect(sizeCheckLock('/work/one')).toBe('/work/one/target/build.lock');
		expect(sizeCheckLock('/work/two')).not.toBe(sizeCheckLock('/work/one'));
		expect(sizeCheckLock(process.cwd()).startsWith(CACHE_ROOT)).toBe(false);
	});
});

describe('toolsKey', () => {
	it('is the same for the same crate inputs and differs for a changed crate input or toolchain', () => {
		const key = toolsKey(['shaders', 'assets', 'terrain'], TOOLS);
		expect(toolsKey(['shaders', 'assets', 'terrain'], TOOLS)).toBe(key);
		expect(toolsKey(['changed', 'assets', 'terrain'], TOOLS)).not.toBe(key);
		expect(toolsKey(['shaders', 'changed', 'terrain'], TOOLS)).not.toBe(key);
		expect(toolsKey(['shaders', 'assets', 'changed'], TOOLS)).not.toBe(key);
		expect(toolsKey(['shaders', 'assets', 'terrain'], { ...TOOLS, rust: 'other' })).not.toBe(key);
	});
});

describe('toolInputs', () => {
	it('hashes each module crate by the folder that holds it, which must exist', () => {
		// A crate named by its package instead of its folder throws here, which would fail every
		// build before it could write or read an entry.
		const inputs = toolInputs(process.cwd());
		expect(inputs.length).toBe(TOOL_FOLDERS.length);
		for (const input of inputs) expect(input).toMatch(/^[0-9a-f]{64}$/);
		expect(new Set(inputs).size).toBe(inputs.length);
	});
});

describe('compilerInputStamp', () => {
	/** The manifest of a tiny shader crate: one template, one engine entry shader. */
	const MANIFEST = [
		'[shaders.lit]',
		'file = "lit.wgsl"',
		'custom_materials = true',
		'variants.webgpu = { targets = ["wgsl"] }',
		'',
		'[shaders.cull]',
		'file = "cull.wgsl"',
		'variants.webgpu = { targets = ["wgsl"] }',
		'',
	].join('\n');
	/** The files of a tree whose compile reads the template and one library module. */
	const FILES: Record<string, string> = {
		'Cargo.toml': '[workspace]\nmembers = ["crates/null3d-shaders"]\n',
		'Cargo.lock': 'version = 4\n',
		'rust-toolchain.toml': '[toolchain]\nchannel = "nightly"\n',
		'crates/null3d-shaders/Cargo.toml': '[package]\nname = "null3d-shaders"\nversion = "0.0.0"\n',
		'crates/null3d-shaders/src/lib.rs': '// the compiler\n',
		'crates/null3d-shaders/shaders.toml': MANIFEST,
		'crates/null3d-shaders/wgsl/lit.wgsl': '#define_import_path null3d::lit\n',
		'crates/null3d-shaders/wgsl/cull.wgsl': '// the cull pass\n',
		'crates/null3d-shaders/wgsl/lib/math.wgsl': '#define_import_path null3d::math\n',
		'crates/null3d-shaders-wasm/Cargo.toml':
			'[package]\nname = "null3d-shaders-wasm"\nversion = "0.0.0"\n',
		'crates/null3d-shaders-wasm/src/lib.rs': '// the wrapper\n',
	};
	/** The stamp of a tree of `FILES`, with `changes` written over it. */
	const stampOf = (changes: Record<string, string> = {}): string => {
		const root = mkdtempSync(join(tmpdir(), 'null3d-compiler-inputs-'));
		try {
			for (const [file, text] of Object.entries({ ...FILES, ...changes })) {
				mkdirSync(dirname(join(root, file)), { recursive: true });
				writeFileSync(join(root, file), text);
			}
			return compilerInputStamp(root);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	};

	it('moves its stamp when a top-level shader changes', () => {
		// The compiler embeds every shader in the folder, so a change to an entry shader that no
		// template marks can change a project's compile: the held entries must compile again.
		const base = stampOf();
		expect(stampOf({ 'crates/null3d-shaders/wgsl/cull.wgsl': '// a changed pass\n' })).not.toBe(
			base,
		);
	});

	it('keeps its stamp when the manifest adds a shader without a file change', () => {
		const base = stampOf();
		expect(
			stampOf({
				'crates/null3d-shaders/shaders.toml': `${MANIFEST}\n[shaders.other]\nfile = "cull.wgsl"\nvariants.webgpu = { targets = ["wgsl"] }\n`,
			}),
		).toBe(base);
	});

	it('moves its stamp when a library module, a template, a template table or the code changes', () => {
		const base = stampOf();
		expect(
			stampOf({ 'crates/null3d-shaders/wgsl/lib/math.wgsl': '// a changed module\n' }),
		).not.toBe(base);
		expect(stampOf({ 'crates/null3d-shaders/wgsl/lit.wgsl': '// a changed template\n' })).not.toBe(
			base,
		);
		expect(
			stampOf({
				'crates/null3d-shaders/shaders.toml': MANIFEST.replace(
					'custom_materials = true',
					'custom_materials = true\nmore = 1',
				),
			}),
		).not.toBe(base);
		expect(stampOf({ 'crates/null3d-shaders/src/lib.rs': '// changed\n' })).not.toBe(base);
		expect(stampOf({ 'crates/null3d-shaders-wasm/src/lib.rs': '// changed\n' })).not.toBe(base);
	});
});

describe('the cache keys', () => {
	it("come from the checkout's own crate files alone, never from its path or another checkout", () => {
		// A key is a hash of the files that a checkout's build compiles, by their paths inside the
		// checkout, and the build compiles them into that checkout's own Rust build folder. So an
		// entry's key and its contents come from one checkout's crates, and two checkouts with the
		// same crates share the entry.
		const files = [...new Set(TOOL_FOLDERS.flatMap((folder) => inputFiles(process.cwd(), folder)))];
		const copies = mkdtempSync(join(tmpdir(), 'null3d-keys-'));
		try {
			const [one, two] = ['one', 'two'].map((name) => join(copies, name));
			for (const checkout of [one!, two!])
				for (const file of files) cpSync(join(process.cwd(), file), join(checkout, file));
			const here = toolInputs(process.cwd());
			expect(toolInputs(one!)).toEqual(here);
			expect(toolInputs(two!)).toEqual(here);
			// A crate that the shader compiler depends on, edited in one checkout only.
			const gpu = files.find((file) => file.startsWith('crates/null3d-gpu/src/'));
			expect(gpu).toBeDefined();
			writeFileSync(join(two!, gpu!), "// another checkout's edit\n", { flag: 'a' });
			expect(toolInputs(two!)[0]).not.toBe(here[0]);
			expect(toolInputs(one!)).toEqual(here);
			expect(dirname(cargoTargetBase(two!))).toBe(two!);
		} finally {
			rmSync(copies, { recursive: true, force: true });
		}
	});
});

describe('the artifact cache', () => {
	/** A temporary cache base, removed after the test. */
	const withBase = (run: (base: string) => void): void => {
		const base = mkdtempSync(join(tmpdir(), 'null3d-artifacts-'));
		try {
			run(base);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	};

	it('misses a missing entry, hits a complete one, and misses a corrupted file or record', () => {
		withBase((base) => {
			const source = join(base, 'source.bin');
			writeFileSync(source, 'the bytes');
			expect(readArtifacts(base, 'key', ['a.bin'])).toBeNull();
			expect(artifactFiles(join(base, 'key'))).toEqual([]);
			writeArtifacts(base, 'key', [['a.bin', source]]);
			expect(readArtifacts(base, 'key', ['a.bin'])).toBe(join(base, 'key'));
			expect(artifactFiles(join(base, 'key'))).toEqual(['a.bin']);
			// A stored file with other bytes is a miss, so the caller builds again.
			writeFileSync(join(base, 'key', 'a.bin'), 'other bytes');
			expect(readArtifacts(base, 'key', ['a.bin'])).toBeNull();
			// A record that is not the recorded hash is a miss too.
			writeFileSync(join(base, 'key', 'artifacts.json'), 'not json');
			expect(readArtifacts(base, 'key', ['a.bin'])).toBeNull();
			// An entry that lacks a named file is a miss.
			writeArtifacts(base, 'key', [['a.bin', source]]);
			expect(readArtifacts(base, 'key', ['a.bin', 'b.bin'])).toBeNull();
		});
	});

	it('names every file of an entry, and misses the entry when an extra file changed', () => {
		withBase((base) => {
			const source = join(base, 'source.bin');
			writeFileSync(source, 'the bytes');
			writeArtifacts(base, 'key', [
				['a.bin', source],
				['b.bin', source],
			]);
			expect(artifactFiles(join(base, 'key'))).toEqual(['a.bin', 'b.bin']);
			// A hit copies every file, so a changed file that no caller named is a miss too.
			writeFileSync(join(base, 'key', 'b.bin'), 'other bytes');
			expect(readArtifacts(base, 'key', ['a.bin'])).toBeNull();
		});
	});

	it('returns false, and does not throw, when the cache cannot be written', () => {
		withBase((base) => {
			const source = join(base, 'source.bin');
			writeFileSync(source, 'bytes');
			// A base that is a file, not a folder, cannot hold an entry.
			const blocked = join(base, 'blocked');
			writeFileSync(blocked, 'a file, not a folder');
			expect(writeArtifacts(blocked, 'key', [['a.bin', source]])).toBe(false);
			expect(readArtifacts(blocked, 'key', ['a.bin'])).toBeNull();
			expect(writeArtifacts(base, 'key', [['a.bin', source]])).toBe(true);
		});
	});
});

describe('buildLog', () => {
	it("prints each line at once with the build's name, keeps it, and names a command that failed", async () => {
		const printed: [string, boolean][] = [];
		const log = buildLog('tools', (line, stderr) => printed.push([line, stderr]));
		log.say('building');
		await log.run('sh', ['-c', 'echo compiled; echo warned >&2']);
		await expect(log.run('sh', ['-c', 'echo broke; exit 2'])).rejects.toThrow(
			'sh -c echo broke; exit 2 failed: its exit status was 2',
		);
		expect(printed[0]).toEqual(['[tools] building', false]);
		// Each output's lines arrive through a pipe of its own, so only each one's own order is certain.
		expect(printed.slice(1, 3).sort()).toEqual([
			['[tools] compiled', false],
			['[tools] warned', true],
		]);
		expect(printed.slice(3)).toEqual([
			[expect.stringMatching(/^\[tools\] sh took \d+ s$/), false],
			['[tools] broke', false],
		]);
		expect(log.text()).toBe(
			`${printed.map(([line]) => line.slice('[tools] '.length)).join('\n')}\n`,
		);
	});
});

describe('baseTreeDamaged', () => {
	/** Runs git in the test tree, with an identity of its own and no hooks or signing. */
	const git = (cwd: string, ...args: string[]) =>
		execFileSync(
			'git',
			[
				'-c',
				'user.email=test@example.com',
				'-c',
				'user.name=test',
				'-c',
				'commit.gpgsign=false',
				'-c',
				'core.hooksPath=/dev/null',
				...args,
			],
			{ cwd, stdio: 'ignore' },
		);

	it('is true for a tree that is gone or has lost a file, and false for a whole checkout', () => {
		const tree = mkdtempSync(join(tmpdir(), 'null3d-base-tree-'));
		try {
			expect(baseTreeDamaged(tree)).toBe(true);
			git(tree, 'init', '--quiet');
			writeFileSync(join(tree, 'a.txt'), 'a\n');
			git(tree, 'add', 'a.txt');
			git(tree, 'commit', '--quiet', '-m', 'first');
			expect(baseTreeDamaged(tree)).toBe(false);
			rmSync(join(tree, 'a.txt'));
			expect(baseTreeDamaged(tree)).toBe(true);
		} finally {
			rmSync(tree, { recursive: true, force: true });
		}
	});
});

describe('runBuilds', () => {
	it('prints every line as it comes, runs every build to its end, then prints a failed log whole', async () => {
		const printed: [string, boolean][] = [];
		const run = runBuilds(
			[
				{
					name: 'slow',
					work: async (log) => {
						log.say('slow starts');
						await Bun.sleep(40);
						log.say('slow ends');
					},
				},
				{
					name: 'broken',
					work: async (log) => {
						log.say('broken starts');
						await Bun.sleep(15);
						throw new Error('cargo build failed');
					},
				},
				{
					name: 'quick',
					work: async (log) => {
						log.say('quick starts');
						await Bun.sleep(1);
						log.say('quick ends');
					},
				},
			],
			(line, stderr) => printed.push([line.replace(/\d+ s/, 'N s'), stderr]),
		);
		await expect(run).rejects.toThrow('the broken build failed; its whole log is above');
		// The builds run at once, so their lines may mix in any order. Each build's own lines keep
		// the order that it emits them, after its start, and the failed build's whole log prints
		// once, after every build has ended.
		const lines = printed.map(([line]) => line);
		const ofBuild = (name: string) => lines.filter((line) => line.startsWith(`[${name}] `));
		expect(ofBuild('slow')).toEqual([
			'[slow] slow starts',
			'[slow] slow ends',
			'[slow] done in N s',
		]);
		expect(ofBuild('broken')).toEqual([
			'[broken] broken starts',
			'[broken] error: cargo build failed',
			'[broken] failed after N s',
		]);
		expect(ofBuild('quick')).toEqual([
			'[quick] quick starts',
			'[quick] quick ends',
			'[quick] done in N s',
		]);
		const whole = printed.at(-1);
		expect(whole?.[1]).toBe(true);
		expect(whole?.[0]).toContain('the whole log of the broken build, which failed after N s:');
		expect(whole?.[0]).toContain('broken starts');
		expect(whole?.[0]).toContain('error: cargo build failed');
		// The whole log comes last, so no build's own line follows it.
		expect(lines.slice(0, -1).every((line) => /^\[(slow|broken|quick)\] /.test(line))).toBe(true);
		// The error lines go to stderr, and the progress lines do not.
		const stderrOf = (line: string) => printed.find(([text]) => text === line)?.[1];
		expect(stderrOf('[broken] error: cargo build failed')).toBe(true);
		expect(stderrOf('[broken] failed after N s')).toBe(true);
		expect(stderrOf('[slow] done in N s')).toBe(false);
	});

	it('names every build that failed, in the order of the builds', async () => {
		const failing = (name: string, ms: number): BuildJob => ({
			name,
			work: async () => {
				await Bun.sleep(ms);
				throw new Error('cargo build failed');
			},
		});
		const builds = [failing('threaded', 20), failing('single', 1), failing('tools', 10)];
		await expect(runBuilds(builds, () => {})).rejects.toThrow(
			'the threaded, single and tools builds failed; their whole logs are above',
		);
		await expect(runBuilds([{ name: 'tools', work: async () => {} }], () => {})).resolves.toBe(
			undefined,
		);
	});
});
