// Counts the source files that use each browser call, for the table in .dev/native-port.md that says
// who supplies each call on a native platform. From the repository root:
//   bun tools/browser-calls.ts            prints the table's calls, file counts and users
//   bun tools/browser-calls.ts --files    lists each call's files as well
//
// It reads the engine, the add-ons and the examples with the TypeScript compiler. A use is a value
// that the browser's type library or the WebGPU types declare as a global: a name in a type alone
// does not count. `self.x`, `window.x` and `globalThis.x` count as `x`. A call that no group holds
// fails the run, so a new one gets a supplier before the table is right again.
import { join, relative, sep } from 'node:path';
import { Glob } from 'bun';
import ts from 'typescript';

/** Each row of the table: its label and the global names that it counts. */
const GROUPS: Readonly<Record<string, readonly string[]>> = {
	'WebGPU objects': [
		'navigator.gpu',
		'GPUBufferUsage',
		'GPUTextureUsage',
		'GPUMapMode',
		'GPUShaderStage',
		'GPUOutOfMemoryError',
	],
	WebAssembly: ['WebAssembly'],
	'Frame clock': ['requestAnimationFrame', 'cancelAnimationFrame'],
	Timers: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'],
	'Log and clock': ['console', 'performance'],
	Downloads: ['fetch', 'Response', 'AbortController'],
	Addresses: ['URL', 'URLSearchParams', 'import.meta.url'],
	'Text and copies': ['TextEncoder', 'TextDecoder', 'atob', 'btoa', 'structuredClone'],
	Blobs: ['Blob'],
	Images: ['createImageBitmap', 'ImageData'],
	'Workers and messages': [
		'Worker',
		'MessageChannel',
		'BroadcastChannel',
		'postMessage',
		'onmessage',
		'ErrorEvent',
	],
	'Device facts': [
		'navigator',
		'screen',
		'matchMedia',
		'devicePixelRatio',
		'location',
		'origin',
		'crossOriginIsolated',
	],
	Streams: ['DecompressionStream', 'CompressionStream', 'WritableStream'],
	Storage: ['crypto', 'indexedDB', 'caches'],
	'2D canvas': ['OffscreenCanvas'],
	'Page and input': [
		'document',
		'window',
		'self',
		'history',
		'addEventListener',
		'removeEventListener',
		'dispatchEvent',
		'CustomEvent',
		'WheelEvent',
		'Element',
		'HTMLElement',
		'HTMLCanvasElement',
		'FileReader',
		'ResizeObserver',
		'getComputedStyle',
		'visualViewport',
		'innerHeight',
		'scrollX',
		'scrollY',
		'navigator.getGamepads',
	],
	'Web Audio': [
		'AudioContext',
		'AudioWorkletNode',
		'AudioBufferSourceNode',
		'BiquadFilterNode',
		'ChannelSplitterNode',
		'DynamicsCompressorNode',
		'GainNode',
		'PannerNode',
	],
	'Web tools': [
		'PerformanceObserver',
		'MutationObserver',
		'CSSStyleSheet',
		'localStorage',
		'sessionStorage',
	],
};

/** The names whose members are globals themselves. */
const GLOBAL_OBJECTS = new Set(['self', 'window', 'globalThis']);
/** The members of `navigator` that a group of their own supplies. */
const NAVIGATOR_MEMBERS = new Set(['gpu', 'getGamepads']);

const root = join(import.meta.dir, '..');
/** The WebGPU types, which the engine's package installs. */
const WEBGPU_TYPES = Bun.resolveSync(
	'@webgpu/types/dist/index.d.ts',
	join(root, 'packages/engine'),
);

/** The engine's, the add-ons' and the examples' source, without tests and generated files. */
function sourceFiles(): string[] {
	const files: string[] = [];
	for (const pattern of ['packages/*/src/**/*.ts', 'examples/**/*.ts'])
		for (const file of new Glob(pattern).scanSync({ cwd: root })) {
			const path = file.split(sep).join('/');
			if (/node_modules|\.test\.ts$|\.d\.ts$|vite\.|\/generated\//.test(path)) continue;
			// These two run on the developer's computer, never in an app.
			if (/^packages\/(cli|vite-plugin)\//.test(path)) continue;
			files.push(join(root, file));
		}
	return files;
}

/** The files that use each browser global, by the global's name. */
function browserCalls(files: readonly string[]): Map<string, Set<string>> {
	const program = ts.createProgram([...files, WEBGPU_TYPES], {
		target: ts.ScriptTarget.ESNext,
		lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		types: [],
		allowImportingTsExtensions: true,
		skipLibCheck: true,
		noEmit: true,
	});
	const checker = program.getTypeChecker();
	const calls = new Map<string, Set<string>>();

	const declaredByBrowser = (name: ts.Node) => {
		const shorthand = ts.isShorthandPropertyAssignment(name.parent)
			? checker.getShorthandAssignmentValueSymbol(name.parent)
			: undefined;
		const symbol = shorthand ?? checker.getSymbolAtLocation(name);
		return (symbol?.declarations ?? []).some(
			(declaration) =>
				/\/lib\.dom|@webgpu[^/]*\/types/.test(declaration.getSourceFile().fileName) &&
				(ts.isVariableDeclaration(declaration) ||
					ts.isFunctionDeclaration(declaration) ||
					ts.isModuleDeclaration(declaration)),
		);
	};

	for (const file of files) {
		const source = program.getSourceFile(file);
		if (!source) throw new Error(`the compiler did not read ${file}`);
		const add = (call: string) => {
			const users = calls.get(call) ?? new Set();
			calls.set(call, users.add(relative(root, file).split(sep).join('/')));
		};
		const visit = (node: ts.Node) => {
			// A type names a browser object without using it. A class's base is the exception.
			if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
			if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
			if (ts.isPropertyAccessExpression(node)) {
				const { expression, name } = node;
				if (node.getText() === 'import.meta.url') add('import.meta.url');
				if (ts.isIdentifier(expression)) {
					const member = name.text;
					if (expression.text === 'globalThis' || declaredByBrowser(expression)) {
						if (GLOBAL_OBJECTS.has(expression.text)) {
							if (declaredByBrowser(name)) add(member);
							return;
						}
						if (expression.text === 'navigator' && NAVIGATOR_MEMBERS.has(member))
							add(`navigator.${member}`);
					}
				}
				visit(expression);
				return;
			}
			if (ts.isIdentifier(node) && declaredByBrowser(node)) add(node.text);
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return calls;
}

/** The part of the repository that a file belongs to: the engine, an add-on or the examples. */
function area(file: string): string {
	const [top, name] = file.split('/');
	return top === 'packages' && name ? name : 'examples';
}

const calls = browserCalls(sourceFiles());
const listFiles = process.argv.includes('--files');
console.log('| Group | Calls | Files | Where |\n| --- | --- | ---: | --- |');
for (const [label, names] of Object.entries(GROUPS)) {
	const used = names.filter((name) => calls.has(name));
	const users = new Set(used.flatMap((name) => [...(calls.get(name) ?? [])]));
	const areas = new Map<string, number>();
	for (const file of users) areas.set(area(file), (areas.get(area(file)) ?? 0) + 1);
	const where = [...areas].sort(([a], [b]) => a.localeCompare(b));
	console.log(
		`| ${label} | ${used.map((name) => `\`${name}\``).join(', ')} | ${users.size} | ${where
			.map(([name, count]) => `${name} ${count}`)
			.join(', ')} |`,
	);
	if (listFiles) console.log([...users].sort().join('\n'));
}

const grouped = new Set(Object.values(GROUPS).flat());
const missing = [...calls.keys()].filter((name) => !grouped.has(name));
if (missing.length > 0) {
	console.error(
		`No group holds these browser calls. Add each to a group in tools/browser-calls.ts, and give it a supplier in .dev/native-port.md:\n  ${missing
			.map((name) => `${name}: ${[...(calls.get(name) ?? [])].join(', ')}`)
			.join('\n  ')}`,
	);
	process.exit(1);
}
