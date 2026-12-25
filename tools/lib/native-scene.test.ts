import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
	fileHash,
	refreshScene,
	refuseOldScene,
	SCENE_RECORD,
	STAGED_SCENE,
	sceneFault,
	sceneInputs,
	writeSceneRecord,
} from './native-scene';

const SKETCH = 'examples/showcase/creek/sketch.ts';
const SHADER = 'crates/null3d-shaders/src/clouds.wgsl';
const PROBE = 'tests/pages/sketches/probe.ts';
const OUT = 'target/native/creek';
const OPTIONS = ['--sketch', SKETCH];

let root = '';
let staged = '';
let library = '';
let runs: string[] = [];
let log: ReturnType<typeof spyOn>;

function write(path: string, text: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

/** Stands in for the scene build: the scene holds the sketch's and the shader's text. */
function buildScene(duringBuild = () => {}): void {
	const inputs = sceneInputs(root);
	const libraryHash = fileHash(library);
	const out = join(root, OUT);
	rmSync(out, { recursive: true, force: true });
	write(`${OUT}/sketch.js`, readFileSync(join(root, SKETCH), 'utf8'));
	write(`${OUT}/sketch.js.map`, JSON.stringify({ sources: [SKETCH, PROBE, '__external'] }));
	write(`${OUT}/assets/clouds.js`, readFileSync(join(root, SHADER), 'utf8'));
	write(`${OUT}/native/libnull3d_native.so`, readFileSync(library, 'utf8'));
	const engine = { package: '@null3d/engine', native: 'native/libnull3d_native.so' };
	write(`${OUT}/null3d-native.json`, JSON.stringify({ nativeModules: [engine, engine] }));
	duringBuild();
	writeSceneRecord(root, out, libraryHash, inputs, { options: OPTIONS, extraInputs: [] });
}

function stageScene(): void {
	cpSync(join(root, OUT), staged, { recursive: true });
}

/** Stands in for Bun: it notes each command and does the work of the script that it names. */
async function run(args: string[]): Promise<void> {
	runs.push(args.join(' '));
	if (args[0]?.endsWith('build-sketch.ts')) buildScene();
	else stageScene();
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'null3d-scene-'));
	staged = join(root, STAGED_SCENE);
	library = join(root, 'target/libnull3d_native.so');
	runs = [];
	log = spyOn(console, 'log').mockImplementation(() => {});
	write(SKETCH, 'sketch one');
	write(SHADER, 'clouds one');
	write(PROBE, 'probe one');
	write('target/libnull3d_native.so', 'library one');
	write(`${STAGED_SCENE}/boot.js`, 'the app starts here');
	buildScene();
	stageScene();
});

afterEach(() => {
	log.mockRestore();
	rmSync(root, { recursive: true, force: true });
});

describe('the scene that an app packs', () => {
	test('passes when nothing changed, and builds and stages nothing again', async () => {
		expect(sceneFault(root, staged, library)).toBeNull();
		const scene = await refreshScene(root, staged, library, run);
		expect(runs).toEqual([]);
		expect(scene.files).toMatch(/^[0-9a-f]{64}$/);
	});

	test('is refused when its sketch changed, with the commands that cure it', () => {
		write(SKETCH, 'sketch two');
		expect(() => refuseOldScene(root, staged, library)).toThrow(
			`bun tools/native/build-sketch.ts --sketch ${SKETCH} --out ${OUT} --library target/libnull3d_native.so\n` +
				`  bun tools/native/stage-android-sketch.ts --source ${OUT}`,
		);
	});

	test('is refused when only a shader changed, came or went', () => {
		write(SHADER, 'clouds two');
		expect(sceneFault(root, staged, library)?.message).toContain('from other sources');
		write(SHADER, 'clouds one');
		expect(sceneFault(root, staged, library)).toBeNull();
		const added = 'crates/null3d-shaders/src/fog.wgsl';
		write(added, 'fog');
		expect(sceneFault(root, staged, library)?.old).toBe(true);
		rmSync(join(root, added));
		rmSync(join(root, SHADER));
		expect(sceneFault(root, staged, library)?.old).toBe(true);
	});

	test('is refused when a source outside the shared folders changed', () => {
		write(PROBE, 'probe two');
		expect(sceneFault(root, staged, library)?.old).toBe(true);
	});

	test('is refused when a built module of an add-on changed', () => {
		write('packages/wind/dist/wind.wasm', 'another module');
		expect(sceneFault(root, staged, library)?.old).toBe(true);
	});

	test('is refused when the app packs another native library', () => {
		write('target/libnull3d_native.so', 'library two');
		expect(sceneFault(root, staged, library)?.message).toContain('another native library');
	});

	test('is refused when its own engine library is another build than its record names', () => {
		const path = join(staged, SCENE_RECORD);
		write('target/libnull3d_native.so', 'library two');
		const record = { ...JSON.parse(readFileSync(path, 'utf8')), library: fileHash(library) };
		writeFileSync(path, JSON.stringify(record));
		expect(sceneFault(root, staged, library)?.message).toContain('another native library');
	});

	test('is refused when a shader changed although the scene names a module built from it', () => {
		// The scene's source map names a module of the app's shader set, which a build writes again
		// from the shader sources. The sources decide, so the module itself is no input.
		const module = 'target/app-shaders/shaders.ts';
		write(module, 'modules of clouds one');
		write(`${OUT}/sketch.js.map`, JSON.stringify({ sources: [SKETCH, module] }));
		const inputs = sceneInputs(root);
		const out = join(root, OUT);
		const build = { options: OPTIONS, extraInputs: [] };
		const record = writeSceneRecord(root, out, fileHash(library), inputs, build);
		expect(record.extraInputs).toEqual([]);
		stageScene();
		write(module, 'the same modules, written again');
		expect(sceneFault(root, staged, library)).toBeNull();
		write(SHADER, 'clouds two');
		expect(sceneFault(root, staged, library)?.message).toContain('from other sources');
	});

	test('is refused when the library changed while the scene was built', () => {
		buildScene(() => write('target/libnull3d_native.so', 'library two'));
		stageScene();
		expect(sceneFault(root, staged, library)?.message).toContain('another native library');
	});

	test('is refused when it was copied from a checkout with other sources', () => {
		const other = mkdtempSync(join(tmpdir(), 'null3d-other-'));
		cpSync(root, other, { recursive: true });
		writeFileSync(join(other, SHADER), 'clouds of another commit');
		const fault = sceneFault(
			other,
			join(other, STAGED_SCENE),
			join(other, 'target/libnull3d_native.so'),
		);
		rmSync(other, { recursive: true, force: true });
		expect(fault?.message).toContain('from other sources');
	});

	test('does not depend on tests, notes or build output', () => {
		write('examples/showcase/creek/sketch.test.ts', 'a test');
		write('packages/engine/README.md', 'notes');
		write('packages/engine/src/generated/shaders-one.js', 'a shader module');
		write('packages/vite-plugin/dist/shader-compiler.wasm', 'the shader compiler');
		write('crates/null3d-shaders/target/debug/out.txt', 'output');
		expect(sceneFault(root, staged, library)).toBeNull();
	});
});

describe('an app build with an old scene', () => {
	test('builds it again with its own options and stages it', async () => {
		const before = refuseOldScene(root, staged, library);
		write(SHADER, 'clouds two');
		const after = await refreshScene(root, staged, library, run);
		expect(runs).toEqual([
			`tools/native/build-sketch.ts --sketch ${SKETCH} --out ${OUT} --library target/libnull3d_native.so`,
			`tools/native/stage-android-sketch.ts --source ${OUT}`,
		]);
		expect(readFileSync(join(staged, 'assets/clouds.js'), 'utf8')).toBe('clouds two');
		expect(after.files).not.toBe(before.files);
	});

	test('only stages a scene that is built already', async () => {
		write(SHADER, 'clouds two');
		buildScene();
		await refreshScene(root, staged, library, run);
		expect(runs).toEqual([`tools/native/stage-android-sketch.ts --source ${OUT}`]);
	});

	test('stops for a scene without a record', async () => {
		rmSync(join(staged, SCENE_RECORD));
		await expect(refreshScene(root, staged, library, run)).rejects.toThrow(
			'no scene with a record',
		);
		expect(runs).toEqual([]);
	});

	test('stops for a scene with a file that the build did not write', async () => {
		write(`${STAGED_SCENE}/assets/clouds.js`, 'clouds by hand');
		await expect(refreshScene(root, staged, library, run)).rejects.toThrow('are not the ones');
		expect(runs).toEqual([]);
	});
});
