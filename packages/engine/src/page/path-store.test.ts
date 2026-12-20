import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { TEMPLATE_CUSTOM_FIRST, TEMPLATE_INSTANCED_LIT } from '../generated/gpu';
import { failureReason } from '../gpu/webgpu/backend';
import { PIPELINE_REFUSED, SHADER_REFUSED } from '../shared/tier';
import { VERSION } from '../shared/version';
import type { CapabilityReport } from './capabilities';
import { PathStore, pathConditions, pathVerdict } from './path-store';

const SKETCH = 'https://example.com/sketch.js';
const CHROME = 'Mozilla/5.0 (Linux; Android 10; K) Chrome/152.0.0.0 Mobile';

/** A localStorage stand-in that keeps its items in a map, or refuses every call when `blocked`. */
function memoryStorage(blocked = false) {
	const items = new Map<string, string>();
	const refuse = () => {
		throw new Error('SecurityError');
	};
	const storage = {
		getItem: (key: string) => (blocked ? refuse() : (items.get(key) ?? null)),
		setItem: (key: string, value: string) => (blocked ? refuse() : void items.set(key, value)),
		removeItem: (key: string) => (blocked ? refuse() : void items.delete(key)),
	};
	return { items, storage: storage as unknown as Storage };
}

const report = (vendor: string) =>
	({
		webgpu: { adapterInfo: { vendor }, coreFeaturesAndLimits: false },
	}) as unknown as CapabilityReport;

const CORE = 'https://example.com/assets/null3d_bg-B1x2.wasm';
const CONDITIONS = pathConditions(report('arm'), CORE, CHROME);

/** The page's error for a shader that the compiler refused, and for a pipeline without its text. */
const REFUSED = { code: 'E1404' as const, message: `E1404: ${SHADER_REFUSED}: S0032.` };
const SUSPECT = { code: 'E1404' as const, message: `E1404: ${PIPELINE_REFUSED}: invalid.` };

/** The store of one start of the sketch, which reads the notes as the engine does. */
function start(storage: Storage | undefined, sketch = SKETCH, conditions = CONDITIONS) {
	const store = new PathStore(sketch, conditions, storage);
	return { store, refusal: store.read() };
}

describe('the note of a refused GPU path', () => {
	afterEach(() => {
		setSystemTime();
	});

	it("gives the compiler's reason to the next start of the same sketch", () => {
		const { storage } = memoryStorage();
		expect(start(storage).store.fail(REFUSED)).toBe(true);
		expect(start(storage).refusal).toBe(REFUSED.message);
		expect(start(storage, `${SKETCH}?2`).refusal).toBeUndefined();
	});

	it('needs a second failed start in a row without the text of the compiler', () => {
		const { storage } = memoryStorage();
		const first = start(storage);
		// More failures of one start count as one.
		expect([first.store.fail(SUSPECT), first.store.fail(SUSPECT)]).toEqual([false, false]);
		const second = start(storage);
		expect(second.refusal).toBeUndefined();
		// A failure after the first frame still belongs to a start that failed.
		second.store.drew();
		expect(second.store.fail(SUSPECT)).toBe(true);
		expect(start(storage).refusal).toBe(SUSPECT.message);
	});

	it('forgets the suspicion after a start that drew', () => {
		const { items, storage } = memoryStorage();
		const first = start(storage);
		first.store.fail(SUSPECT);
		// The start that failed does not clear its own suspicion.
		first.store.drew();
		expect(items.size).toBe(1);
		start(storage).store.drew();
		expect(items.size).toBe(0);
		expect(start(storage).store.fail(SUSPECT)).toBe(false);
	});

	it("turns into a suspicion again after a week, unless the compiler's text proves it", () => {
		const { storage } = memoryStorage();
		const later = () => setSystemTime(Date.now() + 8 * 24 * 3600 * 1000);
		start(storage).store.fail(SUSPECT);
		start(storage).store.fail(SUSPECT);
		expect(start(storage).refusal).toBe(SUSPECT.message);
		later();
		const next = start(storage);
		expect(next.refusal).toBeUndefined();
		expect(next.store.fail(SUSPECT)).toBe(true);
		const proven = memoryStorage().storage;
		start(proven).store.fail(REFUSED);
		later();
		expect(start(proven).refusal).toBe(REFUSED.message);
	});

	it('is forgotten with a new browser or another build of the engine, and on another GPU', () => {
		expect(CONDITIONS).toContain(VERSION);
		const others = [
			pathConditions(report('arm'), CORE, CHROME.replace('152', '153')),
			pathConditions(report('arm'), CORE.replace('B1x2', 'C3y4'), CHROME),
			CONDITIONS.replace(VERSION, '999.0.0'),
			pathConditions(report('qualcomm'), CORE, CHROME),
		];
		for (const other of others)
			for (const error of [REFUSED, SUSPECT]) {
				const { items, storage } = memoryStorage();
				start(storage).store.fail(error);
				const next = start(storage, SKETCH, other);
				expect(next.refusal).toBeUndefined();
				expect(items.size).toBe(0);
				expect(next.store.fail(SUSPECT)).toBe(false);
			}
	});

	it('counts as none when storage fails or holds another text', () => {
		const blocked = start(memoryStorage(true).storage);
		blocked.store.fail(REFUSED);
		blocked.store.drew();
		expect(blocked.refusal).toBeUndefined();
		expect(start(undefined).refusal).toBeUndefined();
		const { items, storage } = memoryStorage();
		start(storage).store.fail(REFUSED);
		const [key] = items.keys();
		for (const text of ['', 'null', '7', '{', '{"reason":"x"}']) {
			items.set(key as string, text);
			expect(start(storage).refusal).toBeUndefined();
		}
	});
});

describe('the failures that refuse a GPU path', () => {
	const S0032 = "0:11: S0032: no default precision defined for variable 'vec3[9]'";
	/**
	 * What Chrome says when the compiler of an OpenGL ES driver refused a shader with `log`, word for
	 * word after the shader's own text. Newer versions add where in Chrome's code it arose.
	 */
	const compilerText = (log: string, newer = false) =>
		`${'#version 310 es\nvoid main() {}\n'.repeat(3000)}\nProgram compilation failed:\n${log}\n - While initializing [RenderPipeline "mesh lit"]\n${newer ? '    at CreateGLShaderObject (../../third_party/dawn/src/dawn/native/opengl/ShaderModuleGL.cpp:590)\n' : ''}`;

	/** The page's error for a pipeline of `template` that did not build with `reason`. */
	const failure = (
		reason: string | undefined,
		text: string,
		template = TEMPLATE_INSTANCED_LIT,
		code: 'E1404' | 'E1307' = 'E1404',
	) => ({
		code,
		message: `${code}: the render worker failed: ${failureReason(
			Object.assign(new Error(text), { reason }),
			template,
		)}.`,
	});

	it("are the engine's shaders that the compiler refused with its own text", () => {
		for (const error of [
			// Chrome 152 on a Galaxy S21, then Chrome 159 on a Huawei P30.
			failure('validation', compilerText(S0032)),
			failure('internal', compilerText(S0032, true)),
			failure('internal', compilerText(S0032, true), TEMPLATE_INSTANCED_LIT, 'E1307'),
			failure('internal', 'Program link failed:\nL0005: too many varyings\n'),
		])
			expect([error.message, pathVerdict(error)]).toEqual([error.message, 'refused']);
	});

	it('only raise a suspicion where the browser gives no text of the compiler', () => {
		for (const error of [
			// Files of two builds on one site.
			failure('validation', '[Invalid ShaderModule "mesh lit"] is invalid.'),
			failure('validation', 'Binding type mismatch'),
			// Safari, for a compiler that stopped and for a shader that it refused.
			failure('validation', 'Compiler encountered an internal error'),
			failure('validation', 'Vertex module is not valid'),
			// Chrome 152, where the driver gives no text.
			failure('validation', compilerText('')),
			failure('validation', 'Binding type mismatch', TEMPLATE_INSTANCED_LIT, 'E1307'),
		])
			expect([error.message, pathVerdict(error)]).toEqual([error.message, 'suspect']);
	});

	it('are no lost GPU, no full memory, no shader of the sketch and no other failure', () => {
		for (const error of [
			failure('validation', 'The GPU device was lost'),
			failure('internal', compilerText('')),
			// Chrome 159, where the driver gives no text and Chrome names its own code.
			failure(
				'internal',
				'Program link failed:\n\n    at CreateGLShaderObject (../../third_party/dawn/ShaderModuleGL.cpp:590)\n',
			),
			// The compiler's own text, which says that the memory is full.
			failure('validation', compilerText('0:11: Out of memory')),
			failure('internal', compilerText(`${S0032}\nout of memory`, true)),
			failure('validation', compilerText('GL_OUT_OF_MEMORY')),
			failure('internal', compilerText('error: not enough memory')),
			failure('internal', compilerText('memory exhausted')),
			failure('internal', compilerText('Memory allocation failure')),
			failure('internal', 'CreateGraphicsPipelines failed with VK_ERROR_OUT_OF_DEVICE_MEMORY'),
			failure('internal', 'CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN'),
			failure(undefined, 'The operation was aborted'),
			failure('validation', compilerText(S0032), TEMPLATE_CUSTOM_FIRST),
			failure('internal', compilerText(S0032), TEMPLATE_CUSTOM_FIRST, 'E1307'),
			{ code: 'E1302' as const, message: 'E1302: the GPU device was lost: the GPU process died' },
			{ code: 'E1304' as const, message: 'E1304: out of memory.' },
			{ code: 'E1404' as const, message: 'E1404: the render worker failed: out of memory.' },
		])
			expect([error.message, pathVerdict(error)]).toEqual([error.message, undefined]);
	});

	it("quote the compiler's reason in one short line, without the shader", () => {
		const { message } = failure('internal', compilerText(S0032));
		expect(message).toContain(`Program compilation failed: ${S0032}`);
		expect(message).not.toContain('#version');
		expect(message).not.toContain('\n');
		expect(message.length).toBeLessThan(500);
	});
});
