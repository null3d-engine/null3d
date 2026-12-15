// Finds the browser calls in the source, for the table in .dev/native-port.md that says who supplies
// each call on a native platform. From the repository root:
//   bun tools/browser-calls.ts            prints each group's calls, file count and users
//   bun tools/browser-calls.ts --files    lists each group's files as well
//   bun tools/browser-calls.ts --check    prints problems alone, as `bun run check` runs it
//
// It reads the engine, the add-ons and the examples with the TypeScript compiler. A use is a value
// that the browser's type library or the WebGPU types declare as a global: a name in a type alone
// does not count. A file's own `declare` counts, as the audio worklet declares its globals. `self.x`,
// `window.x` and `globalThis.x` count as `x`, and each member of `navigator` counts by its name.
// A call that no group holds fails the run, and so does a group with no row in the table.
//
// It cannot follow a browser object through a variable or a parameter, or see a new method of an
// object that a group already holds.
import { readFileSync, writeFileSync } from 'node:fs';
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
	Downloads: ['fetch', 'Response', 'Headers', 'AbortController'],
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
		'navigator.userAgent',
		'navigator.deviceMemory',
		'navigator.hardwareConcurrency',
		'screen',
		'matchMedia',
		'devicePixelRatio',
		'location',
		'origin',
		'crossOriginIsolated',
	],
	Streams: ['DecompressionStream', 'CompressionStream', 'WritableStream'],
	Storage: ['crypto', 'indexedDB', 'caches', 'navigator.storage', 'FileSystemFileHandle'],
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
		'AudioWorkletProcessor',
		'registerProcessor',
		'sampleRate',
		'navigator.audioSession',
	],
	'Web tools': [
		'PerformanceObserver',
		'MutationObserver',
		'CSSStyleSheet',
		'localStorage',
		'sessionStorage',
		'navigator.serviceWorker',
	],
};

/** The names whose members are globals themselves. */
const GLOBAL_OBJECTS = new Set(['self', 'window', 'globalThis']);
/** A name that the build replaces with a value, so no platform supplies it. */
const BUILD_CONSTANT = /^__NULL3D_/;
/** The files that declare the browser's globals. */
const BROWSER_TYPES = /\/lib\.dom|@webgpu[^/]*\/types/;

const root = join(import.meta.dir, '..');
/** The WebGPU types, which the engine's package installs. */
const WEBGPU_TYPES = Bun.resolveSync(
	'@webgpu/types/dist/index.d.ts',
	join(root, 'packages/engine'),
);

/** The engine's, the add-ons', the templates' and the examples' source, without tests and generated files. */
function sourceFiles(): string[] {
	const files: string[] = [];
	for (const pattern of [
		'packages/*/src/**/*.ts',
		'packages/cli/templates/*/src/**/*.ts',
		'examples/**/*.ts',
	])
		for (const file of new Glob(pattern).scanSync({ cwd: root })) {
			const path = file.split(sep).join('/');
			if (/node_modules|\.test\.ts$|\.d\.ts$|vite\.|\/generated\//.test(path)) continue;
			// The command-line tool and Vite plugin run on the developer's computer, never in an app;
			// their project templates are scanned by the pattern above.
			if (/^packages\/(?:cli\/(?!templates\/)|vite-plugin\/)/.test(path)) continue;
			files.push(join(root, file));
		}
	return files;
}

/** An expression without its parentheses, casts and non-null marks. */
function bare(node: ts.Expression): ts.Expression {
	if (
		ts.isParenthesizedExpression(node) ||
		ts.isAsExpression(node) ||
		ts.isNonNullExpression(node) ||
		ts.isSatisfiesExpression(node)
	)
		return bare(node.expression);
	return node;
}

/** The values that the browser's type library and the WebGPU types declare as globals. */
function browserGlobals(program: ts.Program): Set<string> {
	const names = new Set<string>();
	for (const source of program.getSourceFiles()) {
		if (!BROWSER_TYPES.test(source.fileName)) continue;
		for (const statement of source.statements) {
			if (ts.isVariableStatement(statement))
				for (const { name } of statement.declarationList.declarations)
					names.add(name.getText(source));
			else if (
				(ts.isFunctionDeclaration(statement) || ts.isModuleDeclaration(statement)) &&
				statement.name
			)
				names.add(statement.name.text);
		}
	}
	return names;
}

/** The files that use each browser global, by the global's name, with each file's use count. */
function browserCalls(files: readonly string[]): Map<string, Map<string, number>> {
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
	const globals = browserGlobals(program);
	const calls = new Map<string, Map<string, number>>();

	/** True for a name that the browser gives: from its types, or from a file's own `declare`. */
	const fromBrowser = (name: ts.Identifier) => {
		const shorthand = ts.isShorthandPropertyAssignment(name.parent)
			? checker.getShorthandAssignmentValueSymbol(name.parent)
			: undefined;
		const symbol = shorthand ?? checker.getSymbolAtLocation(name);
		return (symbol?.declarations ?? []).some((declaration) => {
			if (
				!ts.isVariableDeclaration(declaration) &&
				!ts.isFunctionDeclaration(declaration) &&
				!ts.isClassDeclaration(declaration) &&
				!ts.isModuleDeclaration(declaration)
			)
				return false;
			const { fileName, isDeclarationFile } = declaration.getSourceFile();
			if (isDeclarationFile) return BROWSER_TYPES.test(fileName);
			if (ts.isModuleDeclaration(declaration) || BUILD_CONSTANT.test(name.text)) return false;
			return (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0;
		});
	};

	/** True for `self`, `window` and `globalThis`, with a cast or without. */
	const isGlobalObject = (node: ts.Expression) => {
		const target = bare(node);
		return (
			ts.isIdentifier(target) &&
			GLOBAL_OBJECTS.has(target.text) &&
			(target.text === 'globalThis' || fromBrowser(target))
		);
	};
	/** True for `navigator`, alone or as a member of a global object. */
	const isNavigator = (node: ts.Expression) => {
		const target = bare(node);
		if (ts.isPropertyAccessExpression(target))
			return target.name.text === 'navigator' && isGlobalObject(target.expression);
		return ts.isIdentifier(target) && target.text === 'navigator' && fromBrowser(target);
	};

	for (const file of files) {
		const source = program.getSourceFile(file);
		if (!source) throw new Error(`the compiler did not read ${file}`);
		const path = relative(root, file).split(sep).join('/');
		const add = (call: string) => {
			let users = calls.get(call);
			if (users === undefined) {
				users = new Map();
				calls.set(call, users);
			}
			users.set(path, (users.get(path) ?? 0) + 1);
		};
		const visit = (node: ts.Node) => {
			// A type names a browser object without using it. A class's base is the exception.
			if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
			if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
			if (ts.isPropertyAccessExpression(node)) {
				const { expression, name } = node;
				if (node.getText() === 'import.meta.url') add('import.meta.url');
				if (isNavigator(expression)) add(`navigator.${name.text}`);
				else if (isGlobalObject(expression)) {
					if (globals.has(name.text)) add(name.text);
				} else visit(expression);
				return;
			}
			if (ts.isIdentifier(node) && fromBrowser(node)) add(node.text);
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

/** The engine host directory, where browser calls belong. */
const HOST_DIR = 'packages/engine/src/host/';
/**
 * The named web-only files that may call browser globals directly, each with its reason. Entries
 * are exact repository paths: no directories or patterns, so a shared source cannot be hidden.
 */
const WEB_ONLY_FILES: ReadonlyMap<string, string> = new Map([
	[
		'packages/sound/src/page.ts',
		'the sound add-on web page entry until the native audio service lands in A3',
	],
	[
		'packages/sound/src/mixer-worklet.ts',
		'the sound add-on web audio worklet until the native mixer lands in A3',
	],
	[
		'packages/cli/templates/empty/src/page.ts',
		'template web page entry: canvas lookup and engine start only',
	],
	[
		'packages/cli/templates/game/src/page.ts',
		'template web page entry: canvas and score DOM binding to the shared message contract',
	],
	[
		'packages/cli/templates/product/src/page.ts',
		'template web page entry: canvas lookup and engine start only',
	],
]);
/** The path of the baseline of direct browser calls that the migration has yet to remove. */
const BASELINE_PATH = join(root, 'tools/browser-calls-baseline.json');

type Baseline = Record<string, Record<string, number>>;

function readBaseline(): Baseline {
	try {
		const parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as unknown;
		return parsed !== null && typeof parsed === 'object' ? (parsed as Baseline) : {};
	} catch {
		return {};
	}
}

function isDirectOutsideHost(file: string): boolean {
	return !file.startsWith(HOST_DIR) && !WEB_ONLY_FILES.has(file);
}

/** Problems with the web-only list: an entry with no remaining direct browser call is stale. */
function webOnlyProblems(calls: Map<string, Map<string, number>>): string[] {
	const problems: string[] = [];
	for (const [file, reason] of WEB_ONLY_FILES) {
		let uses = 0;
		for (const files of calls.values()) uses += files.get(file) ?? 0;
		if (uses === 0)
			problems.push(
				`the web-only allowlist lists ${file} (${reason}), and the file has no direct browser call; remove the entry`,
			);
	}
	return problems;
}

/** The rule-2 problems: new direct browser calls outside the host, or stale baseline entries. */
function ruleTwoProblems(calls: Map<string, Map<string, number>>, baseline: Baseline): string[] {
	const problems: string[] = [];
	for (const [call, files] of calls) {
		for (const [file, count] of files) {
			if (!isDirectOutsideHost(file)) continue;
			const allowed = baseline[file]?.[call] ?? 0;
			if (count > allowed)
				problems.push(
					`${file} calls ${call} directly outside packages/engine/src/host/ (${count}, baseline ${allowed})`,
				);
		}
	}
	for (const [file, entries] of Object.entries(baseline)) {
		for (const [call, allowed] of Object.entries(entries)) {
			const count = calls.get(call)?.get(file) ?? 0;
			if (count < allowed)
				problems.push(
					`the baseline lists ${file}: ${call} ${allowed}, and the file has ${count}; run bun tools/browser-calls.ts --update-baseline`,
				);
		}
	}
	return problems;
}

function baselineOf(calls: Map<string, Map<string, number>>): Baseline {
	const baseline: Baseline = {};
	for (const [call, files] of calls) {
		for (const [file, count] of files) {
			if (!isDirectOutsideHost(file)) continue;
			let entries = baseline[file];
			if (entries === undefined) {
				entries = {};
				baseline[file] = entries;
			}
			entries[call] = count;
		}
	}
	return Object.fromEntries(
		Object.entries(baseline)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([file, entries]) => [
				file,
				Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))),
			]),
	);
}

const calls = browserCalls(sourceFiles());
const problems: string[] = [];

if (process.argv.includes('--update-baseline')) {
	writeFileSync(BASELINE_PATH, `${JSON.stringify(baselineOf(calls), null, '\t')}\n`);
	console.log(`Wrote ${BASELINE_PATH}.`);
	process.exit(0);
}

const grouped = new Set(Object.values(GROUPS).flat());
for (const [name, users] of calls)
	if (!grouped.has(name))
		problems.push(
			`no group in tools/browser-calls.ts holds ${name}: ${[...users.keys()].join(', ')}`,
		);

const plan = readFileSync(join(root, '.dev/native-port.md'), 'utf8');
for (const label of Object.keys(GROUPS))
	if (!plan.includes(`\n| ${label}: `))
		problems.push(`the table of browser calls in .dev/native-port.md has no row "${label}: "`);

if (!process.argv.includes('--check')) {
	const listFiles = process.argv.includes('--files');
	console.log('| Group | Calls | Files | Where |\n| --- | --- | ---: | --- |');
	for (const [label, names] of Object.entries(GROUPS)) {
		const used = names.filter((name) => calls.has(name));
		const users = new Set(used.flatMap((name) => [...(calls.get(name)?.keys() ?? [])]));
		const areas = new Map<string, number>();
		for (const file of users) areas.set(area(file), (areas.get(area(file)) ?? 0) + 1);
		const where = [...areas]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([name, count]) => `${name} ${count}`);
		const list = used.map((name) => `\`${name}\``);
		console.log(`| ${label} | ${list.join(', ')} | ${users.size} | ${where.join(', ')} |`);
		if (listFiles) console.log([...users].sort().join('\n'));
	}
}

problems.push(...ruleTwoProblems(calls, readBaseline()));
problems.push(...webOnlyProblems(calls));

if (problems.length > 0) {
	console.error(
		`A browser call needs a group and a supplier on native platforms (.dev/native-port.md, section 2.3), or a direct use outside the host must be migrated:\n  ${problems.join('\n  ')}`,
	);
	process.exit(1);
}
if (process.argv.includes('--check'))
	console.log('Every browser call has a group and a row in the native port plan.');
