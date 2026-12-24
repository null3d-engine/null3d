import { describe, expect, test } from 'bun:test';
import ts from 'typescript';
import { ACCESSOR_MODULE, memoryViewProblems } from './memory-views.ts';

/** The folder of the fake engine sources. */
const ROOT = '/engine/src';

/** A small accessor module, as the engine's own declares its classes. */
const ACCESSOR = `
export interface ViewHolder { dropViews(): void; }
export class MemoryViews {
	constructor(readonly memory: WebAssembly.Memory) {}
	f32(address: number, length: number): Float32Array { return new Float32Array(this.memory.buffer, address, length); }
	holdViews(holder: ViewHolder): void {}
}
`;

/** The problems of the fake engine with the module `code` beside the accessor, by line. */
function problemsOf(code: string): string[] {
	const files = new Map([
		[`${ROOT}/${ACCESSOR_MODULE}`, ACCESSOR],
		[`${ROOT}/scene/code.ts`, code],
		[
			`${ROOT}/scene/code.test.ts`,
			'export const memory = new WebAssembly.Memory({ initial: 1 }).buffer;',
		],
	]);
	const options: ts.CompilerOptions = {
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
		strict: true,
		noEmit: true,
	};
	const host = ts.createCompilerHost(options);
	const read = host.getSourceFile.bind(host);
	host.getSourceFile = (name, language) => {
		const text = files.get(name);
		return text === undefined ? read(name, language) : ts.createSourceFile(name, text, language);
	};
	host.fileExists = (name) => files.has(name) || ts.sys.fileExists(name);
	host.readFile = (name) => files.get(name) ?? ts.sys.readFile(name);
	host.directoryExists = (folder) =>
		[...files.keys()].some((name) => name.startsWith(`${folder}/`)) ||
		ts.sys.directoryExists(folder);
	const program = ts.createProgram([...files.keys()], options, host);
	return memoryViewProblems(program, ROOT).map(
		({ file, line, problem }) => `${file.slice(ROOT.length + 1)}:${line} ${problem.split(' ')[0]}`,
	);
}

describe('the check of views of the shared memory', () => {
	test("finds code that reads a memory's buffer outside the accessor, however it names it", () => {
		const problems = problemsOf(`
const memory = new WebAssembly.Memory({ initial: 1 });
export const a = new Uint8Array(memory.buffer);
const kept = { memory };
export const b = new Uint8Array(kept.memory['buffer']);
const { buffer } = memory;
export const c = buffer;
let maybe: WebAssembly.Memory | undefined;
export const d = maybe?.buffer.byteLength;
`);
		expect(problems).toEqual([
			'scene/code.ts:3 reads',
			'scene/code.ts:5 reads',
			'scene/code.ts:6 takes',
			'scene/code.ts:9 reads',
		]);
	});

	test("finds a view made around the buffer of the accessor's view", () => {
		const problems = problemsOf(`
import { MemoryViews } from '../shared/memory-views';
export function copy(views: MemoryViews, bytes: Uint8Array): void {
	new Uint8Array(views.f32(0, 4).buffer, 0, 16).set(bytes);
}
`);
		expect(problems).toEqual(['scene/code.ts:4 reads']);
	});

	test('finds a class that keeps views without dropping them when the memory grows', () => {
		const problems = problemsOf(`
import { MemoryViews, type ViewHolder } from '../shared/memory-views';
export class Keeps {
	private rows = this.views.f32(0, 4);
	private more = new Float32Array(0);
	constructor(private readonly views: MemoryViews) {}
	refresh(): void {
		this.more = this.views.f32(16, 4);
		this.more ??= this.views.f32(32, 4);
	}
}
export class Holds implements ViewHolder {
	private rows = new Float32Array(0);
	constructor(private readonly views: MemoryViews) {
		views.holdViews(this);
	}
	dropViews(): void {}
	refresh(): void {
		this.rows = this.views.f32(0, 4);
	}
}
export function transient(views: MemoryViews): number {
	return views.f32(0, 4)[0] ?? 0;
}
`);
		expect(problems).toEqual([
			'scene/code.ts:4 keeps',
			'scene/code.ts:8 keeps',
			'scene/code.ts:9 keeps',
		]);
	});

	test("finds a class that keeps a view around another array's buffer without dropping it", () => {
		const problems = problemsOf(`
import { type ViewHolder } from '../shared/memory-views';
const wordsOf = (f: Float32Array) => new Int32Array(f.buffer, f.byteOffset, f.length);
function bytesOf(f: Float32Array): Uint8Array {
	return new Uint8Array(f.buffer);
}
interface Rows { readonly positions: Float32Array }
export class Keeps {
	private words = new Int32Array(0);
	private bytes = new Uint8Array(0);
	private readonly float = new Float32Array(1);
	private readonly bits = new Uint32Array(this.float.buffer);
	constructor(private readonly rows: { readonly views: Rows }) {}
	refresh(): void {
		const views = this.rows.views;
		this.words = new Int32Array(views.positions.buffer, 0, 4);
		this.words = wordsOf(views.positions);
		this.bytes = bytesOf(views.positions);
	}
}
export class Holds implements ViewHolder {
	private words = new Int32Array(0);
	constructor(private readonly rows: { readonly views: Rows; holdViews(holder: ViewHolder): void }) {
		rows.holdViews(this);
	}
	dropViews(): void {}
	refresh(): void {
		this.words = wordsOf(this.rows.views.positions);
	}
}
export class Reads {
	private readonly view: DataView;
	constructor(private readonly bytes: Uint8Array) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}
}
export function transient(rows: Rows): number {
	return wordsOf(rows.positions)[0] ?? 0;
}
`);
		expect(problems).toEqual([
			'scene/code.ts:16 keeps',
			'scene/code.ts:17 keeps',
			'scene/code.ts:18 keeps',
		]);
	});

	test('finds a class that keeps a view around a buffer that a method is given', () => {
		const problems = problemsOf(`
import { type ViewHolder } from '../shared/memory-views';
const bytesOf = (buffer: ArrayBufferLike) => new Uint8Array(buffer);
export class Keeps {
	private view: Uint8Array | undefined;
	private readonly fixed: Uint8Array;
	private readonly own = new ArrayBuffer(8);
	constructor(block: ArrayBufferLike) {
		this.fixed = new Uint8Array(block);
	}
	add(memory: ArrayBufferLike, from: number): number {
		if (this.view?.buffer !== memory) this.view = new Uint8Array(memory);
		const shared: SharedArrayBuffer = memory as SharedArrayBuffer;
		this.view = new Uint8Array(shared, from, 4);
		this.view = bytesOf(memory);
		this.view = new Uint8Array(this.own);
		this.view = new Uint8Array(new ArrayBuffer(4));
		return new Uint8Array(memory, from, 4)[0] ?? 0;
	}
}
export class Holds implements ViewHolder {
	private view = new Uint8Array(0);
	constructor(memory: { holdViews(holder: ViewHolder): void }) {
		memory.holdViews(this);
	}
	dropViews(): void {}
	add(memory: ArrayBufferLike): void {
		this.view = new Uint8Array(memory);
	}
}
`);
		expect(problems).toEqual(['scene/code.ts:12 keeps', 'scene/code.ts:14 keeps']);
	});

	test("follows a stored view's locals, and a buffer taken by destructuring or a local", () => {
		const problems = problemsOf(`
import { MemoryViews } from '../shared/memory-views';
const wordsOf = (f: Float32Array) => new Int32Array(f.buffer, f.byteOffset, f.length);
interface Rows { readonly positions: Float32Array }
export class Keeps {
	private view = new Float32Array(0);
	private words = new Int32Array(0);
	private count = 0;
	constructor(private readonly views: MemoryViews, private readonly rows: Rows) {}
	refresh(): void {
		const view = this.views.f32(0, 4);
		this.view = view;
		const words = wordsOf(this.rows.positions);
		this.words = words;
		const { buffer } = this.rows.positions;
		this.words = new Int32Array(buffer);
		const taken = this.rows.positions.buffer;
		this.words = new Int32Array(taken, 0, 4);
		this.count = view.length;
	}
}
`);
		expect(problems).toEqual([
			'scene/code.ts:12 keeps',
			'scene/code.ts:14 keeps',
			'scene/code.ts:16 keeps',
			'scene/code.ts:18 keeps',
		]);
	});

	test('finds a view kept in an element, a field, an array, a map or a set of the class', () => {
		const problems = problemsOf(`
import { MemoryViews, type ViewHolder } from '../shared/memory-views';
const wordsOf = (f: Float32Array) => new Int32Array(f.buffer, f.byteOffset, f.length);
interface Rows { readonly positions: Float32Array }
export class Keeps {
	private readonly list: Int32Array[] = [];
	private readonly named = new Map<string, Float32Array>();
	private readonly kept = new Set<Float32Array>();
	private readonly state = { view: new Float32Array(0) };
	private readonly copy = new Float32Array(4);
	private readonly counts = new Int32Array(2);
	constructor(private readonly views: MemoryViews, private readonly rows: Rows) {}
	refresh(): void {
		this.list.push(wordsOf(this.rows.positions));
		this.named.set('rows', this.views.f32(0, 4));
		this.kept.add(this.views.f32(0, 4));
		this.list[1] = wordsOf(this.rows.positions);
		this.state.view = this.views.f32(0, 4);
		this.copy.set(this.views.f32(0, 4));
		this.counts[0] = this.views.f32(0, 4).length;
	}
}
export class Holds implements ViewHolder {
	private readonly list: Int32Array[] = [];
	constructor(private readonly views: MemoryViews, private readonly rows: Rows) {
		views.holdViews(this);
	}
	dropViews(): void {}
	refresh(): void {
		this.list.push(wordsOf(this.rows.positions));
	}
}
`);
		expect(problems).toEqual([
			'scene/code.ts:14 keeps',
			'scene/code.ts:15 keeps',
			'scene/code.ts:16 keeps',
			'scene/code.ts:17 keeps',
			'scene/code.ts:18 keeps',
		]);
	});

	test('finds a class that marks a needed dropViews as internal', () => {
		const problems = problemsOf(`
import { MemoryViews, type ViewHolder } from '../shared/memory-views';
export class Holds implements ViewHolder {
	private rows = new Float32Array(0);
	constructor(private readonly views: MemoryViews) {
		views.holdViews(this);
	}
	/** @internal Forgets the rows. */
	dropViews(): void {}
}
`);
		expect(problems).toEqual(['scene/code.ts:9 ViewHolder']);
	});

	test('leaves the accessor module and test files alone', () => {
		expect(problemsOf('export const nothing = 0;')).toEqual([]);
	});
});
