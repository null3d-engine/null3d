import { describe, expect, it } from 'bun:test';
import {
	GPU_PATH_EVENT as ENGINE_GPU_PATH_EVENT,
	PERMUTATION_WORD_EVENT as ENGINE_WORD_EVENT,
} from '../../engine/src/shared/permutation-words';
import { WGSL_UPDATE_EVENT as ENGINE_EVENT } from '../../engine/src/shared/wgsl-updates';
import {
	changedLiterals,
	contractOf,
	FileUpdates,
	GPU_PATH_EVENT,
	HotState,
	hotClientCode,
	PERMUTATION_WORD_EVENT,
	UNLISTED_WORD_EVENT,
	UNSHIPPED_PATH_EVENT,
	unshippedPathWarning,
	WGSL_UPDATE_EVENT,
} from './hot';
import type {
	CompiledEffect,
	CompiledMaterial,
	CompiledShader,
	CompiledToneCurve,
} from './shader-types';

/** A script with two tagged literals, whose WGSL the tests change. */
const SCRIPT = `const a = /* wgsl */ \`fn surface() {}\`;
const b = /* wgsl */ \`fn other() {}\`;
export default [a, b];
`;

/** A custom material as the plugin compiles it, with stand-in builds. */
function material(uniforms: CompiledMaterial['uniforms'] = []): CompiledMaterial {
	return {
		kind: 'material',
		functions: ['surface'],
		uniforms,
		textures: [],
		variants: {},
		locations: [0, 1, 2],
		attributes: 0,
		baseColor: true,
		objectIds: false,
		sceneDepth: false,
		readsTime: false,
		alpha: false,
		shapesDepth: false,
	};
}

describe('changedLiterals', () => {
	it('gives each tagged literal whose WGSL alone changed, with its place', () => {
		const after = SCRIPT.replace('fn other() {}', 'fn other() {\n}');
		const changed = changedLiterals(SCRIPT, after, 'src/sketch.ts');
		expect(changed?.map(({ index, literal }) => [index, literal.source])).toEqual([
			[1, 'fn other() {\n}'],
		]);
		expect(changedLiterals(SCRIPT, SCRIPT, 'src/sketch.ts')).toEqual([]);
	});

	it('is null when the code changed outside the literals, or the literals did', () => {
		const file = 'src/sketch.ts';
		expect(changedLiterals(SCRIPT, SCRIPT.replace('[a, b]', '[b, a]'), file)).toBeNull();
		expect(changedLiterals(SCRIPT, SCRIPT.replace('/* wgsl */ `fn other', '`fn other'), file)).toBe(
			null,
		);
		expect(changedLiterals('const a = 1;', 'const a = 2;', file)).toBeNull();
	});
});

describe('hot state', () => {
	it('swaps a material whose uniforms, textures, vertex inputs and vertex offset stay', () => {
		const hot = new HotState();
		const tint = [{ name: 'tint', type: 'vec3f', offset: 0 }] as const;
		hot.remember('a.wgsl', material(tint));
		expect(hot.swaps('a.wgsl', { ...material(tint), functions: ['surface'] })).toBe(true);
		// A vertex offset that comes or goes changes the material's shadow casters.
		expect(hot.swaps('a.wgsl', { ...material(tint), functions: ['surface', 'vertexOffset'] })).toBe(
			false,
		);
		// A surface alpha that comes or goes changes the material's cut-out builds and the draw
		// list's mask, which the engine fixes when it creates the material.
		expect(hot.swaps('a.wgsl', { ...material(tint), alpha: true })).toBe(false);
		// A discard that comes or goes moves the material's surfaces out of the depth prepass or in.
		expect(hot.swaps('a.wgsl', { ...material(tint), shapesDepth: true })).toBe(false);
		expect(hot.swaps('a.wgsl', material())).toBe(false);
		expect(hot.swaps('a.wgsl', { ...material(tint), locations: [0, 1, 2, 5] })).toBe(false);
		expect(hot.swaps('b.wgsl', material(tint))).toBe(false);
	});

	it('reloads for a material whose WGSL another key holds too, which shares its template', () => {
		const hot = new HotState();
		const tint = [{ name: 'tint', type: 'vec3f', offset: 0 }] as const;
		hot.remember('src/a.ts#0', material(tint));
		hot.remember('src/a.ts#1', material(tint));
		hot.remember('src/b.ts#0', { ...material(tint), functions: ['surface', 'other'] });
		expect(hot.swaps('src/a.ts#0', material(tint))).toBe(false);
		expect(hot.swaps('src/b.ts#0', material(tint))).toBe(true);
	});

	it('swaps for one file that several modules import, which is one place', () => {
		const hot = new HotState();
		const tint = [{ name: 'tint', type: 'vec3f', offset: 0 }] as const;
		// Each module that imports the file reads its WGSL under the file's one key.
		hot.remember('src/tint.wgsl', material(tint));
		hot.remember('src/tint.wgsl', material(tint));
		expect(hot.swaps('src/tint.wgsl', material(tint))).toBe(true);
	});

	it('never swaps a whole shader, which code outside the engine draws', () => {
		const shader = { kind: 'shader', webgpu: {}, webgl2: null } as unknown as CompiledShader;
		expect(contractOf(shader)).toBeNull();
		const hot = new HotState();
		hot.remember('a.wgsl', shader);
		expect(hot.swaps('a.wgsl', shader)).toBe(false);
	});

	it('never swaps a custom effect or tone curve, so their edits reload the page', () => {
		const effect = {
			kind: 'effect',
			uniforms: [],
			depth: false,
			variants: {},
		} as unknown as CompiledEffect;
		const curve = { kind: 'toneCurve', variants: {} } as unknown as CompiledToneCurve;
		const hot = new HotState();
		for (const shader of [effect, curve]) {
			expect(contractOf(shader)).toBeNull();
			hot.remember('a.wgsl', shader);
			expect(hot.swaps('a.wgsl', shader)).toBe(false);
		}
	});
});

describe('the hot client', () => {
	it("fires the engine's event with the updates, and closes Vite's overlay", () => {
		expect(WGSL_UPDATE_EVENT).toBe(ENGINE_EVENT);
		const code = hotClientCode('/@null3d/words', false);
		expect(code).toContain(`import.meta.hot.on("${WGSL_UPDATE_EVENT}"`);
		expect(code).toContain(`new CustomEvent("${WGSL_UPDATE_EVENT}"`);
		expect(code).toContain("querySelectorAll('vite-error-overlay')");
		expect(code).not.toContain(PERMUTATION_WORD_EVENT);
	});

	it("sends the engine's words to the dev server in a project with a shader list", () => {
		expect(PERMUTATION_WORD_EVENT).toBe(ENGINE_WORD_EVENT);
		const code = hotClientCode('/@null3d/words', true);
		expect(code).toContain(`globalThis.addEventListener("${PERMUTATION_WORD_EVENT}"`);
		expect(code).toContain(`import.meta.hot.send("${PERMUTATION_WORD_EVENT}"`);
		expect(code).toContain(`import.meta.hot.on("${UNLISTED_WORD_EVENT}"`);
		expect(code).toContain('console.warn(');
		// A recording run sends none, because it adds the page's words to the list.
		expect(code).toContain("get('permutations') !== 'record'");
	});

	it("sends each engine's GPU path to the dev server in a build that ships one path", () => {
		expect(GPU_PATH_EVENT).toBe(ENGINE_GPU_PATH_EVENT);
		const code = hotClientCode('/@null3d/words', false, true);
		expect(code).toContain(`globalThis.addEventListener("${GPU_PATH_EVENT}"`);
		expect(code).toContain(`import.meta.hot.send("${GPU_PATH_EVENT}"`);
		expect(code).toContain(`import.meta.hot.on("${UNSHIPPED_PATH_EVENT}"`);
		// A project that ships both paths asks for none of it.
		expect(hotClientCode('/@null3d/words', false, false)).not.toContain(GPU_PATH_EVENT);
	});

	it('hands the engine each material with the address of its builds', () => {
		const meta = {
			url: 'http://localhost:5173/app/@null3d/hot.js',
			hot: { on: (_: string, hear: typeof update) => (update = hear) },
		};
		let update = (_: { updates: object[] }) => {};
		const page = { querySelectorAll: () => [] };
		const heard: Event[] = [];
		const target = { dispatchEvent: (event: Event) => heard.push(event) };
		const code = hotClientCode('/app/@null3d/words', false).replaceAll('import.meta', 'meta');
		new Function('meta', 'document', 'globalThis', code)(meta, page, target);
		const words = { shader: { kind: 'material', words: 'abc' } };
		const whole = { shader: { kind: 'effect' } };
		update({ updates: [words, whole] });
		expect(words.shader.words).toBe('http://localhost:5173/app/@null3d/words#abc');
		expect(whole.shader).toEqual({ kind: 'effect' });
		expect(heard).toHaveLength(1);
	});

	it('parses as JavaScript', () => {
		// The page's module parses the same code, so a stray quote or brace would stop it there.
		for (const listed of [false, true])
			for (const paths of [false, true])
				expect(
					() =>
						new Function(
							hotClientCode('/@null3d/words', listed, paths).replaceAll('import.meta', 'meta'),
						),
				).not.toThrow();
	});
});

describe("the dev server's GPU path warning", () => {
	it('names the page and the option when the page draws WebGL2', () => {
		const message = unshippedPathWarning('webgl2', '/play', false);
		expect(message).toContain('/play');
		expect(message).toContain("shaders.gpuPaths: ['webgpu']");
		expect(message).toContain('E1308');
	});

	it('says nothing for a path that the build ships', () => {
		expect(unshippedPathWarning('webgl2', '/', true)).toBeUndefined();
		expect(unshippedPathWarning('webgpu', '/', false)).toBeUndefined();
	});
});

describe('the hot updates of each file', () => {
	/** Waits past a check of the tests' updates, which read again after a few milliseconds. */
	const pastCheck = () => Bun.sleep(40);

	it('names only the newest update of a file as current', () => {
		const updates = new FileUpdates(5);
		const first = updates.start('a.wgsl');
		const other = updates.start('b.wgsl');
		expect(updates.newest('a.wgsl', first)).toBe(true);
		const second = updates.start('a.wgsl');
		expect(updates.newest('a.wgsl', first)).toBe(false);
		expect(updates.newest('a.wgsl', second)).toBe(true);
		expect(updates.newest('b.wgsl', other)).toBe(true);
		updates.close();
	});

	it('reports a file that holds other text once the check comes', async () => {
		const updates = new FileUpdates(5);
		const changed: string[] = [];
		const update = updates.start('a.wgsl');
		updates.check(
			'a.wgsl',
			update,
			'first',
			async () => 'second',
			() => changed.push('a.wgsl'),
		);
		await pastCheck();
		expect(changed).toEqual(['a.wgsl']);
		updates.close();
	});

	it('reports nothing when the file holds what the newest update read', async () => {
		const updates = new FileUpdates(5);
		const changed: string[] = [];
		const report = () => changed.push('a.wgsl');
		updates.check('a.wgsl', updates.start('a.wgsl'), 'same', async () => 'same', report);
		// An update that a newer one overtook leaves the check to the newer one.
		const older = updates.start('a.wgsl');
		updates.start('a.wgsl');
		updates.check('a.wgsl', older, 'old', async () => 'new', report);
		// A file that went away is the watcher's to report.
		updates.check(
			'b.wgsl',
			updates.start('b.wgsl'),
			'text',
			async () => {
				throw new Error('gone');
			},
			report,
		);
		await pastCheck();
		expect(changed).toEqual([]);
		updates.close();
	});

	it('stops its checks when the dev server closes', async () => {
		const updates = new FileUpdates(5);
		const changed: string[] = [];
		updates.check(
			'a.wgsl',
			updates.start('a.wgsl'),
			'first',
			async () => 'second',
			() => changed.push('a.wgsl'),
		);
		updates.close();
		await pastCheck();
		expect(changed).toEqual([]);
	});
});
