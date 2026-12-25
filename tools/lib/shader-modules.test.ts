import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { scaledBudget } from '../../tests/lib/run-budget.ts';
import { hashOf } from './build-cache';
import { fixture } from './fixture';
import {
	APP_SHADERS,
	adoptModules,
	buildEntriesShard,
	compilerFromOtherSources,
	compilerInputStamp,
	compilerStamp,
	crateFolders,
	ensureShaderModules,
	entryCacheDir,
	entryCacheFolder,
	folderIsComplete,
	inputHash,
	isShaderModule,
	MODULE_DIR,
	moduleHash,
	moduleSetKey,
	modulesCacheDir,
	RECORD,
	refuseStaleCompiler,
	setIsComplete,
	shaderLock,
	shaderModulesFresh,
	shaderSetAlias,
	WEB_SHADERS,
} from './shader-modules';

/**
 * Runs a test with the shared caches in a scratch folder and a stub `cargo` first on the `PATH`. A
 * test then never reads or writes the caches of the machine it runs on, and never runs the real
 * toolchain: the stub prints and exits, which is how a test drives a build that fails. `script`,
 * when given, runs in the stub before it exits, with cargo's arguments.
 */
function withScratchCaches(run: () => void, cargoStatus = 3, script = ''): void {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-shaders-test-'));
	const bin = join(folder, 'bin');
	mkdirSync(bin);
	const cargo = join(bin, 'cargo');
	writeFileSync(cargo, `#!/bin/sh\necho "stub cargo" >&2\n${script}\nexit ${cargoStatus}\n`);
	chmodSync(cargo, 0o755);
	const before = { cache: process.env.NULL3D_BUILD_CACHE, path: process.env.PATH };
	process.env.NULL3D_BUILD_CACHE = join(folder, 'cache');
	process.env.PATH = `${bin}${delimiter}${before.path ?? ''}`;
	try {
		run();
	} finally {
		if (before.cache === undefined) delete process.env.NULL3D_BUILD_CACHE;
		else process.env.NULL3D_BUILD_CACHE = before.cache;
		if (before.path === undefined) delete process.env.PATH;
		else process.env.PATH = before.path;
		// A test that logs the folders its stub program read names the log this way, and no other
		// test may inherit it.
		delete process.env.ENTRY_LOG;
		rmSync(folder, { recursive: true, force: true });
	}
}

/** A repository with the shader crate, its path dependencies and one generated module. */
function repository(): string {
	return fixture({
		'Cargo.toml': '[workspace]\n',
		'Cargo.lock': '',
		'rust-toolchain.toml': '',
		'crates/null3d-shaders/Cargo.toml':
			'[package]\nname = "null3d-shaders"\n\n[dependencies]\ngpu = { path = "../null3d-gpu" }\n',
		'crates/null3d-shaders/src/lib.rs': '',
		'crates/null3d-shaders/wgsl/lit.wgsl': 'fn main() {}\n',
		'crates/null3d-shaders/tests/cli.rs': '',
		'crates/null3d-gpu/Cargo.toml':
			'[package]\nname = "null3d-gpu"\n\n[dependencies]\ncore = { path = "../null3d-core" }\n',
		'crates/null3d-gpu/src/lib.rs': '',
		'crates/null3d-core/Cargo.toml': '[package]\nname = "null3d-core"\n',
		'crates/unrelated/Cargo.toml': '[package]\nname = "unrelated"\n',
		[`${MODULE_DIR}/shaders.ts`]: 'export {};\n',
		[`${MODULE_DIR}/gpu.ts`]: 'export {};\n',
	});
}

/**
 * A lock that names the fixture's crates, one registry package that null3d-core reaches, and a
 * workspace crate with its own dependency that no crate of the shader closure reaches.
 */
const LOCKED = `version = 4

[[package]]
name = "null3d-core"
version = "0.0.0"
dependencies = [
 "registry-dep",
]

[[package]]
name = "null3d-gpu"
version = "0.0.0"
dependencies = [
 "null3d-core",
]

[[package]]
name = "null3d-shaders"
version = "0.0.0"
dependencies = [
 "null3d-gpu",
]

[[package]]
name = "null3d-wind"
version = "0.1.0"
dependencies = [
 "wind-dep",
]

[[package]]
name = "registry-dep"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "1111111111111111111111111111111111111111111111111111111111111111"

[[package]]
name = "wind-dep"
version = "2.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "2222222222222222222222222222222222222222222222222222222222222222"
`;

/** The bytes of the program that the fixture's compiler builds, unless a test writes others. */
const PROGRAM_TEXT = '#!/bin/sh\nexit 0\n';

/**
 * The stub cargo notes each build in the target folder that cargo itself would use, `--target-dir`
 * else `CARGO_TARGET_DIR`, and copies the checkout's `program-shape` there as the shader build. A
 * test gives that shape the program that it needs: the program stores one new entry in the folder
 * it is given, and writes that folder to `ENTRY_LOG` when the test sets it. A test that only reads
 * the program's bytes gives the shape no use.
 */
const buildsProgram = `
if [ "$1" = build ]; then
	dir="$CARGO_TARGET_DIR"
	previous=""
	for argument in "$@"; do
		if [ "$previous" = --target-dir ]; then dir="$argument"; fi
		previous="$argument"
	done
	mkdir -p "$dir/shader"
	echo build >> "$dir/cargo-builds"
	cp "$PWD/program-shape" "$dir/shader/shader-build"
	chmod 755 "$dir/shader/shader-build"
fi`;

const shape = `#!/bin/sh
while [ $# -gt 0 ]; do
	if [ "$1" = --cache ]; then
		mkdir -p "$2"
		if [ -n "$ENTRY_LOG" ]; then echo "$2" >> "$ENTRY_LOG"; fi
		echo {} > "$2/lit.new.json"
	fi
	shift
done`;

/**
 * Keeps a program for the checkout's sources, which the module set's key reads: its bytes name the
 * set, so a test that stores or reads one names a compiler without running cargo.
 */
function keepProgram(root: string, text = PROGRAM_TEXT): void {
	const kept = join(entryCacheDir(), compilerStamp(root), 'program', 'shader-build');
	mkdirSync(dirname(kept), { recursive: true });
	writeFileSync(kept, text);
}

/** Stores `files` in the shared cache as the module set of `root`'s sources, with its record. */
function storeCachedSet(root: string, files: Record<string, string>): string {
	keepProgram(root);
	const cached = join(modulesCacheDir(), moduleSetKey(root));
	mkdirSync(cached, { recursive: true });
	const record: Record<string, string> = {};
	for (const [name, text] of Object.entries(files)) {
		writeFileSync(join(cached, name), text);
		record[name] = hashOf(text);
	}
	writeFileSync(join(cached, 'modules.json'), JSON.stringify(record));
	return cached;
}

/**
 * Runs `ensureShaderModules` on `root` in a process of its own with `env`, stopped after `timeout`
 * milliseconds, and returns how it ended. The script is a file of its own because a `-e` import of
 * an absolute TypeScript path is not portable: on CI's runner the child prints nothing at all.
 */
function runEnsureInChild(root: string, env: NodeJS.ProcessEnv, timeout: number) {
	const script = join(root, 'copy-set.ts');
	writeFileSync(
		script,
		`import { ensureShaderModules } from ${JSON.stringify(join(import.meta.dirname, 'shader-modules.ts'))};\nconsole.log(ensureShaderModules(${JSON.stringify(root)}));\n`,
	);
	return spawnSync('bun', [script], { env, encoding: 'utf8', timeout });
}

/** Takes the lock at `lock` under the id of a running process, this test's. */
function holdLock(lock: string): void {
	mkdirSync(lock, { recursive: true });
	writeFileSync(join(lock, 'pid'), String(process.pid));
}

/**
 * Runs `ensureShaderModules` on `root` in a process of its own with `env`, and returns what it
 * printed; it fails unless the child prints false, which says that it built nothing.
 */
function ensureInChild(root: string, env: NodeJS.ProcessEnv): string {
	const run = runEnsureInChild(root, env, scaledBudget(30_000));
	if (run.stdout.trim() !== 'false')
		throw new Error(
			`the child printed ${JSON.stringify(run.stdout.trim())}, not false, and wrote ${JSON.stringify(run.stderr.trim())}`,
		);
	return run.stdout;
}

/** The environment without CI's demand that the shader set be freshly built. */
function withoutFreshShaders(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const copy = { ...env };
	delete copy.NULL3D_REQUIRE_FRESH_SHADERS;
	return copy;
}

describe('the shader modules', () => {
	it('are the main module and the device modules beside it', () => {
		expect(isShaderModule('shaders.ts')).toBe(true);
		expect(isShaderModule('shaders-glsl-draw-index.js')).toBe(true);
		expect(isShaderModule('shaders-wgsl-combos.ts')).toBe(true);
		// Each target's combos table is split by the half-precision bit, and the suffixed files count.
		expect(isShaderModule('shaders-wgsl-combos-half.ts')).toBe(true);
		expect(isShaderModule('shaders-glsl-combos-half.ts')).toBe(true);
		expect(isShaderModule('shaders-glsl-draw-index.ts')).toBe(false);
		expect(isShaderModule('shader-features.ts')).toBe(true);
		expect(isShaderModule('shader-permutations.ts')).toBe(true);
		expect(isShaderModule('shaders-environment-wgsl.ts')).toBe(true);
		// A target's table of shared paragraphs is plain JavaScript beside the device modules. Its
		// name carries no `shaders-` prefix, so the offline file list reads it as no feature.
		expect(isShaderModule('shader-paragraphs-glsl.js')).toBe(true);
		expect(isShaderModule('shader-paragraphs-wgsl.js')).toBe(true);
		expect(isShaderModule('gpu.ts')).toBe(false);
		expect(isShaderModule('shaders.ts.map')).toBe(false);
	});

	it('come from the shader crate and the crates it depends on by path', () => {
		expect(crateFolders(repository())).toEqual([
			'crates/null3d-core',
			'crates/null3d-gpu',
			'crates/null3d-shaders',
		]);
	});

	it('keep the keys when the release version changes', () => {
		const root = repository();
		const manifest = (version: string) =>
			`[workspace]\n\n[workspace.package]\nversion = "${version}"\n`;
		// A release writes its version into every workspace package of the lock.
		const lock = (version: string) =>
			LOCKED.replace(
				/(name = "(?:null3d-core|null3d-gpu|null3d-shaders)"\nversion = ")[^"]*(")/g,
				`$1${version}$2`,
			);
		writeFileSync(join(root, 'Cargo.toml'), manifest('0.1.6'));
		writeFileSync(join(root, 'Cargo.lock'), lock('0.1.6'));
		const inputs = inputHash(root);
		const stamp = compilerStamp(root);
		writeFileSync(join(root, 'Cargo.toml'), manifest('0.1.7'));
		writeFileSync(join(root, 'Cargo.lock'), lock('0.1.7'));
		expect(inputHash(root)).toBe(inputs);
		expect(compilerStamp(root)).toBe(stamp);
	});

	it('change the keys when a lock entry inside the shader closure changes', () => {
		const root = repository();
		writeFileSync(join(root, 'Cargo.lock'), LOCKED);
		const inputs = inputHash(root);
		const stamp = compilerStamp(root);
		// A new version of a registry package that null3d-core reaches through the lock's tables.
		writeFileSync(
			join(root, 'Cargo.lock'),
			LOCKED.replace(
				'name = "registry-dep"\nversion = "1.0.0"',
				'name = "registry-dep"\nversion = "1.0.1"',
			),
		);
		expect(inputHash(root)).not.toBe(inputs);
		expect(compilerStamp(root)).not.toBe(stamp);
	});

	it('keep the keys when a lock entry outside the shader closure changes', () => {
		const root = repository();
		writeFileSync(join(root, 'Cargo.lock'), LOCKED);
		const inputs = inputHash(root);
		const stamp = compilerStamp(root);
		// A new version of a registry package that only the unreached workspace crate depends on,
		// and another package beside it, which no shader dependency reaches.
		writeFileSync(
			join(root, 'Cargo.lock'),
			`${LOCKED.replace(
				'name = "wind-dep"\nversion = "2.0.0"',
				'name = "wind-dep"\nversion = "2.0.1"',
			)}
[[package]]
name = "wind-extra"
version = "0.2.0"
`,
		);
		expect(inputHash(root)).toBe(inputs);
		expect(compilerStamp(root)).toBe(stamp);
	});

	it('key the shared set by the compiler program and the shader sources', () => {
		withScratchCaches(
			() => {
				const root = repository();
				writeFileSync(join(root, 'program-shape'), 'one compiler\n');
				const key = moduleSetKey(root);
				// A comment in a crate that the compiler depends on changes its sources, and the program
				// that cargo rebuilds has the same bytes, so the set is still the one it wrote.
				writeFileSync(join(root, 'crates/null3d-gpu/src/lib.rs'), '// a comment\n');
				expect(moduleSetKey(root)).toBe(key);
				// A shader source decides the set's content, so a change to it gives another key.
				writeFileSync(join(root, 'crates/null3d-shaders/wgsl/lit.wgsl'), 'fn main() { }\n');
				const shader = moduleSetKey(root);
				expect(shader).not.toBe(key);
				// A compiler source change that alters the program is another compiler, whose set is its
				// own.
				writeFileSync(join(root, 'crates/null3d-shaders/src/lib.rs'), 'pub fn other() {}\n');
				writeFileSync(join(root, 'program-shape'), 'another compiler\n');
				expect(moduleSetKey(root)).not.toBe(shader);
			},
			0,
			buildsProgram,
		);
	});

	it('are out of date when an input changes, and not when a crate test changes', () => {
		const root = repository();
		const before = inputHash(root);
		writeFileSync(join(root, 'crates/null3d-shaders/tests/cli.rs'), '// another test\n');
		expect(inputHash(root)).toBe(before);
		writeFileSync(join(root, 'crates/null3d-shaders/wgsl/lit.wgsl'), 'fn main() { }\n');
		expect(inputHash(root)).not.toBe(before);
		const gpu = inputHash(root);
		writeFileSync(join(root, 'crates/null3d-gpu/src/lib.rs'), 'pub const A: u32 = 1;\n');
		expect(inputHash(root)).not.toBe(gpu);
	});

	it('hash every module, and none without the main module', () => {
		const root = repository();
		const one = moduleHash(root);
		expect(one).not.toBeNull();
		writeFileSync(join(root, MODULE_DIR, 'shaders-wgsl.js'), 'export {};\n');
		const two = moduleHash(root);
		expect(two).not.toBe(one);
		writeFileSync(join(root, MODULE_DIR, 'gpu.ts'), 'export const A = 1;\n');
		expect(moduleHash(root)).toBe(two);
		expect(moduleHash(fixture({ [`${MODULE_DIR}/gpu.ts`]: '' }))).toBeNull();
	});

	it('are incomplete when the main module loads a module that is missing', () => {
		const root = repository();
		// The build's main module loads each target's combos table for the half-precision bit too.
		writeFileSync(
			join(root, MODULE_DIR, 'shaders.ts'),
			"const load = () => import('./shaders-wgsl-combos-half');\n",
		);
		expect(folderIsComplete(join(root, MODULE_DIR))).toBe(false);
		expect(moduleHash(root)).toBeNull();
		writeFileSync(
			join(root, MODULE_DIR, 'shaders-wgsl-combos-half.ts'),
			'export const FILES = {};\n',
		);
		expect(folderIsComplete(join(root, MODULE_DIR))).toBe(true);
		expect(moduleHash(root)).not.toBeNull();
	});

	it('change the cache key with the manifest feature list', () => {
		const root = repository();
		writeFileSync(join(root, 'crates/null3d-shaders/shaders.toml'), '[features]\n');
		const before = inputHash(root);
		writeFileSync(
			join(root, 'crates/null3d-shaders/shaders.toml'),
			'[features]\n[first_use.new]\n',
		);
		expect(inputHash(root)).not.toBe(before);
	});

	it('skip the build when the record matches the inputs and the modules', () => {
		const root = repository();
		mkdirSync(join(root, 'target'));
		const record = { inputs: inputHash(root), modules: moduleHash(root) };
		writeFileSync(join(root, RECORD), JSON.stringify(record));
		expect(ensureShaderModules(root)).toBe(false);
	});

	it('take a whole set made elsewhere as the build of these sources, with no build', () => {
		withScratchCaches(() => {
			const root = repository();
			expect(shaderModulesFresh(root)).toBe(false);
			adoptModules(root);
			expect(shaderModulesFresh(root)).toBe(true);
			// The stub cargo fails, so a build that ran at all would throw.
			expect(ensureShaderModules(root)).toBe(false);
		});
	});

	it('refuse to take an incomplete set as the build of these sources', () => {
		const root = repository();
		writeFileSync(
			join(root, MODULE_DIR, 'shaders.ts'),
			"const load = () => import('./shaders-wgsl');\n",
		);
		expect(() => adoptModules(root)).toThrow('incomplete');
		expect(existsSync(join(root, RECORD))).toBe(false);
	});

	it('answer whether a build would change anything, and take no lock to answer', () => {
		const root = repository();
		mkdirSync(join(root, 'target'));
		const inputs = inputHash(root);
		writeFileSync(join(root, RECORD), JSON.stringify({ inputs, modules: moduleHash(root) }));
		expect(shaderModulesFresh(root)).toBe(true);
		// A source that the build reads is what decides, not the record alone.
		writeFileSync(join(root, 'crates/null3d-shaders/wgsl/lit.wgsl'), 'fn main() { }\n');
		expect(shaderModulesFresh(root)).toBe(false);
		// The question compiles nothing, so it must leave no lock for a build to wait behind.
		expect(existsSync(shaderLock(inputs))).toBe(false);
	});

	it('read no module byte when every file has the size and time that the record keeps', () => {
		withScratchCaches(() => {
			const root = repository();
			mkdirSync(join(root, 'target'));
			const record = { inputs: inputHash(root), modules: moduleHash(root) };
			writeFileSync(join(root, RECORD), JSON.stringify(record));
			// The first check reads the bytes, which match, and keeps the files' sizes and times.
			expect(ensureShaderModules(root)).toBe(false);
			expect(JSON.parse(readFileSync(join(root, RECORD), 'utf8')).stats).toBeString();
			// The main module, which the hash reads, cannot be read, so a check that passes read no byte.
			const main = join(root, MODULE_DIR, 'shaders.ts');
			chmodSync(main, 0o000);
			try {
				expect(ensureShaderModules(root)).toBe(false);
			} finally {
				chmodSync(main, 0o644);
			}
			// A module of another size is a change: the bytes then decide, and the stub cargo fails the build.
			writeFileSync(main, 'export const CHANGED = 1;\n');
			expect(() => ensureShaderModules(root)).toThrow();
		});
	});

	it('run the build when a module changed, and release the lock when the build fails', () => {
		withScratchCaches(() => {
			const root = repository();
			mkdirSync(join(root, 'target'));
			const record = { inputs: inputHash(root), modules: moduleHash(root) };
			writeFileSync(join(root, RECORD), JSON.stringify(record));
			writeFileSync(join(root, MODULE_DIR, 'shaders.ts'), 'export const EDITED = 1;\n');
			// The stub cargo fails at once, which is what a build on a machine without the toolchain
			// does too: the command reports the failure and the lock is released.
			expect(() => ensureShaderModules(root)).toThrow();
			expect(existsSync(shaderLock(inputHash(root)))).toBe(false);
		});
	});

	it(
		'build without waiting for a build of other sources, and wait for one of the same sources',
		() => {
			withScratchCaches(() => {
				const root = repository();
				mkdirSync(join(root, 'target'));
				// A child inside the job queue would refuse to build before it reached the lock.
				const { NULL3D_HEAVY_SLOT: _slot, ...env } = withoutFreshShaders(process.env);
				// Another checkout builds other sources: the build here runs at once, and its stub cargo
				// fails it, which is how the test sees that it started.
				const other = shaderLock(hashOf('other sources'));
				holdLock(other);
				const beside = runEnsureInChild(root, env, scaledBudget(30_000));
				expect(beside.signal, beside.stdout).toBeNull();
				expect(beside.stderr).toContain('stub cargo');
				expect(beside.stdout).not.toContain('waiting for the lock');
				rmSync(other, { recursive: true, force: true });
				// Another checkout builds the same sources: the build here waits for it, and builds nothing.
				// A kept program names the cached set without cargo, so the stub runs only in a build.
				keepProgram(root);
				holdLock(shaderLock(inputHash(root)));
				const behind = runEnsureInChild(root, env, scaledBudget(5_000));
				expect(behind.signal).toBe('SIGTERM');
				expect(behind.stdout).toContain(`waiting for the lock at ${shaderLock(inputHash(root))}`);
				expect(behind.stderr).not.toContain('stub cargo');
			});
		},
		scaledBudget(60_000),
	);

	it(
		"take a set that the shared cache holds without waiting for another checkout's build",
		() => {
			withScratchCaches(() => {
				const root = repository();
				mkdirSync(join(root, 'target'));
				// The set of these inputs, as another checkout's build stored it.
				const files = {
					'shaders.ts': 'export const CACHED = 1;\n',
					'shaders-wgsl.js': 'export {};\n',
				};
				storeCachedSet(root, files);
				// A build of the same sources holds their lock, under the id of a running process.
				const lock = shaderLock(inputHash(root));
				holdLock(lock);
				// In a process of its own, so that a wait for the lock fails the test rather than hanging it.
				// CI's docs-and-tools job asks for fresh shaders, and the child would inherit it and refuse
				// the cached set before it read it, which is not what this test is about.
				ensureInChild(root, withoutFreshShaders(process.env));
				expect(readFileSync(join(root, MODULE_DIR, 'shaders.ts'), 'utf8')).toBe(
					files['shaders.ts'],
				);
				expect(existsSync(join(lock, 'pid'))).toBe(true);
			});
			// The run starts a process of its own, which a loaded machine starts slowly.
		},
		scaledBudget(60_000),
	);

	it(
		'link a cached set into place on a machine that GitHub hosts for CI, and copy it on any other',
		() => {
			withScratchCaches(() => {
				const files = { 'shaders.ts': 'export const CACHED = 1;\n' };
				for (const ci of [true, false]) {
					const root = repository();
					mkdirSync(join(root, 'target'));
					const cached = storeCachedSet(root, files);
					const env = withoutFreshShaders(process.env);
					if (ci) env.RUNNER_ENVIRONMENT = 'github-hosted';
					else delete env.RUNNER_ENVIRONMENT;
					ensureInChild(root, env);
					const placed = statSync(join(root, MODULE_DIR, 'shaders.ts'));
					expect(readFileSync(join(root, MODULE_DIR, 'shaders.ts'), 'utf8')).toBe(
						files['shaders.ts'],
					);
					expect(placed.ino === statSync(join(cached, 'shaders.ts')).ino, String(ci)).toBe(ci);
					rmSync(cached, { recursive: true, force: true });
				}
			});
		},
		scaledBudget(60_000),
	);

	it('fail at once instead of building when the run takes the modules from the build job', () => {
		withScratchCaches(() => {
			const root = repository();
			mkdirSync(join(root, 'target'));
			process.env.NULL3D_REQUIRE_FRESH_SHADERS = '1';
			try {
				// A set that matches its record passes with no build, as it does without the switch.
				writeFileSync(
					join(root, RECORD),
					JSON.stringify({ inputs: inputHash(root), modules: moduleHash(root) }),
				);
				expect(ensureShaderModules(root)).toBe(false);
				// A list asks for another set than the full one, so the message names the list.
				const list = join(root, 'list.txt');
				writeFileSync(list, '0x00000000\n');
				process.env.NULL3D_SHADER_PERMUTATIONS = list;
				try {
					expect(() => ensureShaderModules(root)).toThrow(/set of the list .*list\.txt/);
				} finally {
					delete process.env.NULL3D_SHADER_PERMUTATIONS;
				}
				// A record that names modules the artifact did not deliver stops the run at once, and
				// names the file it lacks, in place of a build that costs minutes in every job.
				writeFileSync(
					join(root, RECORD),
					JSON.stringify({
						inputs: inputHash(root),
						modules: 'another set',
						names: ['shaders.ts', 'shader-paragraphs-wgsl.js'],
					}),
				);
				expect(() => ensureShaderModules(root)).toThrow(/shader-paragraphs-wgsl\.js/);
			} finally {
				delete process.env.NULL3D_REQUIRE_FRESH_SHADERS;
			}
		});
	});
});

describe("the app's set of shader modules", () => {
	/**
	 * A shader build that writes one module, into the folder that `--webgpu-only` names or into the
	 * web's, and notes the arguments of each run that name a set.
	 */
	const writesSet = `#!/bin/sh
folder=${MODULE_DIR}
while [ $# -gt 0 ]; do
	if [ "$1" = --webgpu-only ]; then folder="$2"; fi
	shift
done
echo "$folder" >> built
mkdir -p "$folder"
echo "export const SET = '$folder';" > "$folder/shaders.ts"`;

	/** A checkout without any shader module, whose shader build writes the set it is asked for. */
	function emptyCheckout(): string {
		const root = repository();
		rmSync(join(root, MODULE_DIR, 'shaders.ts'));
		writeFileSync(join(root, 'program-shape'), writesSet);
		return root;
	}

	/** The folders that the checkout's shader build wrote, in order. */
	const built = (root: string): string[] =>
		existsSync(join(root, 'built'))
			? readFileSync(join(root, 'built'), 'utf8').trim().split('\n')
			: [];

	const textOf = (root: string, dir: string) => readFileSync(join(root, dir, 'shaders.ts'), 'utf8');

	/** Runs `run` as on a machine that builds its own modules, which a job of CI may not be. */
	function withBuilds(run: () => void): void {
		const demanded = process.env.NULL3D_REQUIRE_FRESH_SHADERS;
		delete process.env.NULL3D_REQUIRE_FRESH_SHADERS;
		try {
			withScratchCaches(run, 0, buildsProgram);
		} finally {
			if (demanded !== undefined) process.env.NULL3D_REQUIRE_FRESH_SHADERS = demanded;
		}
	}

	it('never stands for the web set, and the web set never for it', () => {
		withBuilds(() => {
			const root = emptyCheckout();
			expect(ensureShaderModules(root, APP_SHADERS)).toBe(true);
			expect(built(root)).toEqual([APP_SHADERS.dir]);
			expect(existsSync(join(root, MODULE_DIR, 'shaders.ts'))).toBe(false);
			// A checkout that holds the app's set alone still builds the whole set for the web.
			expect(shaderModulesFresh(root)).toBe(false);
			expect(ensureShaderModules(root)).toBe(true);
			expect(built(root)).toEqual([APP_SHADERS.dir, MODULE_DIR]);
			// Both sets stay as they are, and neither builds again.
			for (const set of [APP_SHADERS, WEB_SHADERS]) {
				expect(shaderModulesFresh(root, set), set.name).toBe(true);
				expect(ensureShaderModules(root, set), set.name).toBe(false);
				expect(textOf(root, set.dir)).toBe(`export const SET = '${set.dir}';\n`);
			}
			expect(built(root)).toHaveLength(2);
		});
	});

	it('builds again when a shader changes', () => {
		withBuilds(() => {
			const root = emptyCheckout();
			ensureShaderModules(root, APP_SHADERS);
			writeFileSync(join(root, 'crates/null3d-shaders/wgsl/lit.wgsl'), 'fn other() {}\n');
			expect(shaderModulesFresh(root, APP_SHADERS)).toBe(false);
			expect(ensureShaderModules(root, APP_SHADERS)).toBe(true);
			expect(built(root)).toEqual([APP_SHADERS.dir, APP_SHADERS.dir]);
		});
	});

	it('comes from the shared cache in another checkout, each set from its own entry', () => {
		withBuilds(() => {
			const first = emptyCheckout();
			ensureShaderModules(first, APP_SHADERS);
			ensureShaderModules(first);
			const second = emptyCheckout();
			for (const set of [WEB_SHADERS, APP_SHADERS]) {
				expect(ensureShaderModules(second, set), set.name).toBe(false);
				expect(textOf(second, set.dir)).toBe(`export const SET = '${set.dir}';\n`);
			}
			expect(built(second)).toEqual([]);
		});
	});

	it('names its own folder and artifact when a job that must not build lacks it', () => {
		withScratchCaches(() => {
			const root = repository();
			adoptModules(root);
			const demanded = process.env.NULL3D_REQUIRE_FRESH_SHADERS;
			process.env.NULL3D_REQUIRE_FRESH_SHADERS = '1';
			try {
				expect(ensureShaderModules(root)).toBe(false);
				expect(() => ensureShaderModules(root, APP_SHADERS)).toThrow(
					/target\/app-shaders are not the set.*app-shaders artifact/,
				);
			} finally {
				if (demanded === undefined) delete process.env.NULL3D_REQUIRE_FRESH_SHADERS;
				else process.env.NULL3D_REQUIRE_FRESH_SHADERS = demanded;
			}
		});
	});

	it("takes the place of the web's modules in the engine's imports, and of no other file", () => {
		const { find, replacement } = shaderSetAlias('/repo', APP_SHADERS);
		const resolved = (source: string) => source.replace(find, replacement);
		expect(resolved('./generated/shaders')).toBe('/repo/target/app-shaders/shaders');
		expect(resolved('../../generated/shaders-environment-wgsl')).toBe(
			'/repo/target/app-shaders/shaders-environment-wgsl',
		);
		expect(resolved('../generated/shader-permutations')).toBe(
			'/repo/target/app-shaders/shader-permutations',
		);
		for (const other of ['../generated/gpu', '../generated/core', './shaders-wgsl-combos'])
			expect(resolved(other)).toBe(other);
	});
});

describe('a shard of the shader entries', () => {
	/** A repository whose stub program has the given text, and the log of the folders it read. */
	function shardRepository(program = shape): { root: string; log: string } {
		const root = repository();
		writeFileSync(join(root, 'program-shape'), program);
		const log = join(root, 'entry-folders');
		process.env.ENTRY_LOG = log;
		return { root, log };
	}

	it('copies the entries that it stored, and none that the cache held before', () => {
		withScratchCaches(
			() => {
				const { root } = shardRepository();
				const folder = join(entryCacheDir(), compilerStamp(root));
				mkdirSync(folder, { recursive: true });
				writeFileSync(join(folder, 'pick.old.json'), '{}');
				const out = join(root, 'target', 'shader-entries');
				expect(buildEntriesShard(root, '1/2', out).stored).toEqual(['lit.new.json']);
				// They go out under the name of the folder that holds them.
				expect(readdirSync(out)).toEqual([compilerStamp(root)]);
				expect(readdirSync(join(out, compilerStamp(root)))).toEqual(['lit.new.json']);
				// The folder records the compiler whose program wrote the entries it holds.
				expect(readdirSync(folder).sort()).toEqual([
					'compiler',
					'lit.new.json',
					'pick.old.json',
					'program',
				]);
			},
			0,
			buildsProgram,
		);
	});

	it("keeps the program under its compiler's stamp, and the first shard hands it over", () => {
		withScratchCaches(
			() => {
				const { root } = shardRepository();
				const out = join(root, 'target', 'shader-entries');
				const first = buildEntriesShard(root, '0/2', out);
				expect(first.folder).toBe(join(entryCacheDir(), compilerStamp(root)));
				const handed = join(out, compilerStamp(root));
				expect(readdirSync(handed).sort()).toEqual(['lit.new.json', 'program']);
				expect(readdirSync(join(handed, 'program'))).toEqual(['shader-build']);
				// Another checkout of the same compiler runs the kept program, and cargo builds nothing.
				const other = repository();
				rmSync(join(first.folder, 'lit.new.json'));
				const second = buildEntriesShard(other, '1/2');
				expect(second.stored).toEqual(['lit.new.json']);
				expect(second.folder).toBe(first.folder);
				expect(readFileSync(join(root, 'target', 'cargo-builds'), 'utf8')).toBe('build\n');
				expect(existsSync(join(other, 'target', 'cargo-builds'))).toBe(false);
			},
			0,
			buildsProgram,
		);
	});

	it('builds the program in the folder that the override names, and runs it from there', () => {
		const other = mkdtempSync(join(tmpdir(), 'null3d-shaders-target-'));
		const before = process.env.NULL3D_CARGO_TARGET;
		process.env.NULL3D_CARGO_TARGET = other;
		try {
			withScratchCaches(
				() => {
					const { root } = shardRepository();
					expect(buildEntriesShard(root, '0/1').stored).toEqual(['lit.new.json']);
					expect(readFileSync(join(other, 'cargo-builds'), 'utf8')).toBe('build\n');
					expect(existsSync(join(other, 'shader', 'shader-build'))).toBe(true);
					expect(existsSync(join(root, 'target', 'cargo-builds'))).toBe(false);
				},
				0,
				buildsProgram,
			);
		} finally {
			if (before === undefined) delete process.env.NULL3D_CARGO_TARGET;
			else process.env.NULL3D_CARGO_TARGET = before;
			rmSync(other, { recursive: true, force: true });
		}
	});

	it('keeps every entry when a compiler source changes but its program does not', () => {
		withScratchCaches(
			() => {
				const { root, log } = shardRepository();
				const first = buildEntriesShard(root, '0/1');
				// A comment in a crate that the compiler depends on changes the stamp of its sources.
				writeFileSync(join(root, 'crates/null3d-gpu/src/lib.rs'), '// a comment\n');
				const second = buildEntriesShard(root, '0/1');
				expect(second.folder).toBe(first.folder);
				expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([first.folder, first.folder]);
			},
			0,
			buildsProgram,
		);
	});

	it('hands over new entries under the earlier folder that the same program reads', () => {
		withScratchCaches(
			() => {
				const { root } = shardRepository();
				const first = buildEntriesShard(root, '0/1');
				rmSync(join(first.folder, 'lit.new.json'));
				// A comment changes the stamp of the compiler's sources and leaves its program as it was,
				// so the shard fills the earlier folder, and the job that joins the entries must too.
				writeFileSync(join(root, 'crates/null3d-gpu/src/lib.rs'), '// a comment\n');
				const out = join(root, 'target', 'shader-entries');
				const second = buildEntriesShard(root, '0/1', out);
				expect(second.folder).toBe(first.folder);
				const stamp = compilerStamp(root);
				expect(basename(first.folder)).not.toBe(stamp);
				expect(readdirSync(join(out, basename(first.folder)))).toEqual(['lit.new.json']);
				// The program goes under this stamp's folder, where the joining job's build looks first.
				expect(readdirSync(join(out, stamp, 'program'))).toEqual(['shader-build']);
			},
			0,
			buildsProgram,
		);
	});

	it('names the folder a build used, also when the module set came from the cache', () => {
		withScratchCaches(
			() => {
				const { root } = shardRepository();
				const first = buildEntriesShard(root, '0/1');
				expect(entryCacheFolder(root)).toBe(first.folder);
				// A source change leaves no kept program of its own. The restored folder still names
				// the compiler, and its entries are checked against their own inputs.
				writeFileSync(join(root, 'crates/null3d-gpu/src/lib.rs'), '// a comment\n');
				expect(entryCacheFolder(root)).toBe(first.folder);
			},
			0,
			buildsProgram,
		);
	});

	it('takes a folder of its own when another compiler holds the stamp', () => {
		withScratchCaches(
			() => {
				const { root } = shardRepository();
				// A folder of another compiler under this source stamp: its entries share the stamp
				// in their keys, so this compiler must not write its entries beside them.
				const named = join(entryCacheDir(), compilerStamp(root));
				mkdirSync(named, { recursive: true });
				writeFileSync(join(named, 'compiler'), 'another compiler\n');
				writeFileSync(join(named, 'pick.old.json'), '{}');
				const run = buildEntriesShard(root, '0/1');
				expect(run.folder).not.toBe(named);
				expect(run.folder.startsWith(`${named}-`)).toBe(true);
				// The other compiler's folder keeps its marker and entry.
				expect(readFileSync(join(named, 'compiler'), 'utf8').trim()).toBe('another compiler');
				expect(existsSync(join(named, 'pick.old.json'))).toBe(true);
			},
			0,
			buildsProgram,
		);
	});

	it('never reads a folder whose recorded program has other bytes', () => {
		withScratchCaches(
			() => {
				const { root } = shardRepository();
				const first = buildEntriesShard(root, '0/1');
				// A program that compiles differently is another compiler, so its entries are its own.
				writeFileSync(join(root, 'crates/null3d-gpu/src/lib.rs'), 'pub const A: u32 = 1;\n');
				writeFileSync(join(root, 'program-shape'), `${shape}\n# another output\n`);
				const second = buildEntriesShard(root, '0/1');
				expect(second.folder).not.toBe(first.folder);
				expect(readFileSync(join(first.folder, 'compiler'), 'utf8').trim()).not.toBe(
					readFileSync(join(second.folder, 'compiler'), 'utf8').trim(),
				);
			},
			0,
			buildsProgram,
		);
	});

	it('refuses to run while the caches are off', () => {
		withScratchCaches(() => {
			process.env.NULL3D_NO_CACHE = '1';
			try {
				expect(() => buildEntriesShard(repository(), '0/2')).toThrow(/per-entry shader cache/);
			} finally {
				delete process.env.NULL3D_NO_CACHE;
			}
		});
	});
});

describe('a set in the shared cache', () => {
	/** A cache entry that holds `shaders.ts` and one device module, with their record. */
	function set(folder: string): void {
		mkdirSync(folder, { recursive: true });
		const files: Record<string, string> = {
			'shaders.ts': 'export {};\n',
			'shaders-wgsl.js': 'export {};\n',
		};
		const record: Record<string, string> = {};
		for (const [name, text] of Object.entries(files)) {
			writeFileSync(join(folder, name), text);
			record[name] = hashOf(text);
		}
		writeFileSync(join(folder, 'modules.json'), JSON.stringify(record));
	}

	it('is complete only while every file is the one its record names', () => {
		const cache = join(mkdtempSync(join(tmpdir(), 'null3d-set-')), 'entry');
		try {
			set(cache);
			expect(setIsComplete(cache)).toBe(true);
			// A file whose bytes changed, or one that lost a file, is a miss: a set that a stopped or
			// two racing builds left half written must never be handed to a checkout as a built set.
			writeFileSync(join(cache, 'shaders-wgsl.js'), 'export const A = 1;\n');
			expect(setIsComplete(cache)).toBe(false);
			set(cache);
			rmSync(join(cache, 'modules.json'));
			expect(setIsComplete(cache)).toBe(false);
			set(cache);
			rmSync(join(cache, 'shaders-wgsl.js'));
			expect(setIsComplete(cache)).toBe(false);
		} finally {
			rmSync(cache, { recursive: true, force: true });
		}
	});
});

describe("the Vite plugin's shader compiler in a checkout", () => {
	/** A checkout with the compiler's crate and no build of it. */
	function checkout(): string {
		const root = repository();
		mkdirSync(join(root, 'crates/null3d-shaders-wasm/src'), { recursive: true });
		writeFileSync(
			join(root, 'crates/null3d-shaders-wasm/Cargo.toml'),
			'[package]\nname = "null3d-shaders-wasm"\n',
		);
		writeFileSync(join(root, 'crates/null3d-shaders-wasm/src/lib.rs'), '');
		writeFileSync(
			join(root, 'crates/null3d-shaders/shaders.toml'),
			'[shaders.lit]\nfile = "lit.wgsl"\ncustom_materials = true\n',
		);
		return root;
	}

	/** Writes the record that a compiler build leaves beside the compiler, naming `version`. */
	function build(root: string, version = compilerInputStamp(root)): void {
		mkdirSync(join(root, 'packages/vite-plugin/dist'), { recursive: true });
		writeFileSync(
			join(root, 'packages/vite-plugin/dist/shader-compiler.stamp.json'),
			JSON.stringify({ format: 1, version }),
		);
	}

	it('passes a compiler that this checkout built', () => {
		const root = checkout();
		build(root);
		expect(compilerFromOtherSources(root)).toBeNull();
		expect(() => refuseStaleCompiler(root)).not.toThrow();
	});

	it('refuses a compiler that the checkout built before a shader changed', () => {
		const root = checkout();
		build(root);
		writeFileSync(join(root, 'crates/null3d-shaders/wgsl/lit.wgsl'), 'fn main() { }\n');
		expect(compilerFromOtherSources(root)).toContain('Run bun run build.');
		expect(() => refuseStaleCompiler(root)).toThrow('custom materials would compile');
	});

	it('refuses a compiler that wrote no record, or a record of another format', () => {
		const root = checkout();
		expect(compilerFromOtherSources(root)).toContain('Run bun run build.');
		build(root, 'not a version');
		expect(compilerFromOtherSources(root)).toContain('Run bun run build.');
	});

	it('asks nothing of a project that installs the plugin package', () => {
		const root = fixture({ 'package.json': '{ "name": "a project" }\n' });
		expect(compilerFromOtherSources(root)).toBeNull();
		expect(() => refuseStaleCompiler(root)).not.toThrow();
	});
});
