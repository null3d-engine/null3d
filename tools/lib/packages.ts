// The npm packages: what each one's library build makes, and the checks of a packed tarball. The
// pack, with what a tarball holds besides the library, is in tools/lib/pack.ts.
//
// In the repository, each package's `exports` give its TypeScript source under the `null3d-source`
// condition, which the repository's tsconfig files and Vite configs set. A project that installs
// a package gets the built JavaScript and type declarations in `lib/` instead. TypeScript writes
// `lib/` file for file, so each worker entry point and each file that the engine loads by address
// keeps its place beside the others. The source imports its own modules without an extension or
// with `.ts`, and passes worker scripts as `.ts` addresses; the build rewrites each to the `.js`
// file it wrote, so each address resolves under Node's own module rules. null3D supports one
// bundler, Vite with the null3D plugin (D-54). The plugin builds the workers as ES modules, so that
// they share the shader files instead of each taking in all of them.
import { spawn, spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';
import ts from 'typescript';
import { CompilerPool } from '../../packages/vite-plugin/src/compile-pool.ts';
import { CORE_FILES } from '../../packages/vite-plugin/src/index.ts';
import {
	buildSets,
	importOf,
	loadBuilds,
	ModuleBuilds,
} from '../../packages/vite-plugin/src/material-builds.ts';
import { ShaderPack } from '../../packages/vite-plugin/src/pack.ts';
import {
	compileHere,
	type ShaderCompiler,
} from '../../packages/vite-plugin/src/shader-compiler.ts';
import { compileWgslFile } from '../../packages/vite-plugin/src/wgsl.ts';
import { secondsSince } from './build-cache.ts';
import { walkFiles } from './files.ts';
import { ensureShaderModules, isShaderModule, MODULE_DIR } from './shader-modules.ts';
import { SOURCE_CONDITION } from './source-condition.ts';

/** The folder of a package's built JavaScript and type declarations. */
export const LIB_DIR = 'lib';

/**
 * The record of a release's shader set. The release writes it into the engine's `lib/` before the
 * packages are packed, and the pack keeps it while the build replaces the other built files.
 */
export const SHADER_ARTIFACT = `${LIB_DIR}/shader-artifact.json`;

/** What a package's pack step makes, besides its license copies. */
export interface PackageBuild {
	/** Build `src/` into `lib/` with TypeScript. */
	readonly compile: boolean;
	/** Build the shader modules first, which the engine's source imports. */
	readonly shaders: boolean;
	/** Copy the repository's `docs/` into the package. */
	readonly docs: boolean;
	/**
	 * Files that the packed tarball must hold besides the targets of its `exports` and `bin`: the
	 * files that the code loads by address, which no entry point names.
	 */
	readonly required: readonly string[];
	/**
	 * The WebAssembly files that the package's build writes, as paths within the package folder. An
	 * add-on's task loads them from its own folder, and the pack and the CDN build carry them.
	 */
	readonly wasm?: readonly string[];
	/**
	 * Entry points in `src/` that only the repository imports, through the source condition, such
	 * as the test pages' internal API. The build leaves their built files out of `lib/`, and the
	 * tarball check fails if it holds one.
	 */
	readonly repositoryOnly?: readonly string[];
}

/** The prefix of a workspace package's name, as a manifest gives it. */
const WORKSPACE_PREFIX = '@null3d/';

/** Each package in `packages/` by folder name. */
export const PACKAGES: Readonly<Record<string, PackageBuild>> = {
	engine: {
		compile: true,
		shaders: true,
		docs: true,
		required: [
			...CORE_FILES.map((file) => `dist/wasm/${file}`),
			'lib/workers/sketch-worker.js',
			'lib/workers/render-worker.js',
			'lib/workers/job-worker.js',
			'lib/workers/probe-worker.js',
			'lib/workers/task-worker.js',
			'vendor/basis/basis_transcoder.mjs',
			'vendor/basis/basis_transcoder.wasm',
			'vendor/meshopt/meshopt_decoder.wasm',
			'vendor/draco/draco_wasm_wrapper_gltf.js',
			'vendor/draco/draco_decoder_gltf.wasm',
			'vendor/ltc/area-light-tables.bin',
			'levels/planner.js',
			'levels/planner.d.ts',
			'levels/pieces.js',
			'levels/pieces.d.ts',
			'levels/level-stop.js',
			'levels/level-stop.native.js',
			'baked-light/half-float.js',
			'baked-light/half-float.d.ts',
			'baked-light/payload.js',
			'baked-light/payload.d.ts',
			'baked-light/placement.js',
			'baked-light/placement.d.ts',
			'baked-light/stats.js',
			'baked-light/stats.d.ts',
			'textures/index.js',
			'textures/index.d.ts',
			'textures/ktx2.js',
			'textures/ktx2.d.ts',
			'textures/memory.js',
			'textures/memory.d.ts',
			'quality/settings.js',
			'quality/settings.d.ts',
			'THIRD-PARTY-NOTICES.txt',
			'docs/index.md',
		],
		repositoryOnly: ['internal.ts'],
	},
	// The light-map contract that the engine and the asset tool share. Its modules are plain
	// JavaScript with declarations beside them, so a pack ships them as they stand.
	'baked-light': {
		compile: false,
		shaders: false,
		docs: false,
		required: [],
	},
	'vite-plugin': {
		compile: true,
		shaders: false,
		docs: false,
		required: [
			'dist/shader-compiler.wasm',
			'dist/shader-compiler.stamp.json',
			'lib/client.d.ts',
			'lib/shader-types.d.ts',
			'THIRD-PARTY-NOTICES.txt',
		],
	},
	controls: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['THIRD-PARTY-NOTICES.txt'],
	},
	impostors: {
		compile: true,
		shaders: false,
		docs: false,
		required: [],
	},
	// Its per-frame math runs in a WebAssembly module that its package ships beside `lib`.
	particles: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['dist/particles.wasm', 'THIRD-PARTY-NOTICES.txt'],
		wasm: ['dist/particles.wasm'],
	},
	geometry: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['THIRD-PARTY-NOTICES.txt'],
	},
	// The surface function lives in a .wgsl file, which the pack compiles into a module of its own,
	// and the selection and block build in a WebAssembly module that the pack ships beside `lib`.
	terrain: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['dist/terrain.wasm', 'THIRD-PARTY-NOTICES.txt'],
		repositoryOnly: ['reference-builder.ts', 'quadtree.ts', 'chunk-vertices.ts'],
	},
	// Its tone curves and outline passes compile from .wgsl files into modules of their own.
	'three-compat': {
		compile: true,
		shaders: false,
		docs: false,
		required: ['THIRD-PARTY-NOTICES.txt'],
	},
	// Its task module is built as the JavaScript that the job workers import, its selection as the
	// WebAssembly module that they run, and its two shaders compile into modules of their own.
	splats: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['dist/splats.wasm', 'THIRD-PARTY-NOTICES.txt'],
	},
	// Its blade material and its blade-list pass compile from .wgsl files into modules of their own.
	grass: {
		compile: true,
		shaders: false,
		docs: false,
		required: [],
	},
	// Its surface and underwater WGSL compile into modules of their own, and its per-frame math
	// runs in a WebAssembly module that its package ships beside `lib`.
	water: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['dist/water.wasm', 'THIRD-PARTY-NOTICES.txt'],
		wasm: ['dist/water.wasm'],
	},
	// Its analytic field and grid WGSL compile into modules of their own, the sampling file ships
	// as text, and its field's WebAssembly goes into the package's `dist` for its task to run.
	wind: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['shaders/field.wgsl', 'THIRD-PARTY-NOTICES.txt'],
		wasm: ['dist/wind.wasm'],
	},
	// Its mixer goes beside its page entry: the worklet module that the page loads into the audio
	// thread, and the mixer's WebAssembly in the package's `dist`, which `bun run build` builds.
	sound: {
		compile: true,
		shaders: false,
		docs: false,
		required: ['lib/page.js', 'lib/mixer-worklet.js', 'dist/sound.wasm', 'THIRD-PARTY-NOTICES.txt'],
	},
	cli: {
		compile: false,
		shaders: false,
		docs: false,
		required: [
			'dist/assets.wasm',
			'src/assets/encode-worker.js',
			'templates/empty/AGENTS.md',
			'templates/empty/.agent/agent-hook.mjs',
			'templates/empty/.claude/settings.json',
			'templates/empty/.codex/hooks.json',
			'templates/empty/src/sketch.ts',
			'templates/empty/shader-permutations.txt',
			'templates/game/shader-permutations.txt',
			'templates/product/shader-permutations.txt',
			'android-template/gitignore',
			'android-template/settings.gradle',
			'android-template/app/build.gradle',
			'android-template/app/src/main/AndroidManifest.xml',
			'android-template/app/src/main/res/values/strings.xml',
			'android-template/gradlew',
			'android-template/gradle/wrapper/gradle-wrapper.properties',
			'android-template/app/src/main/java/dev/null3d/app/MainActivity.java',
			'src/android/OKHTTP-NOTICES.txt',
			'android-template/gradle/wrapper/gradle-wrapper.jar',
			'vendor/basis/basis_encoder.js',
			'vendor/basis/basis_encoder.wasm',
			'vendor/basis/package.json',
			'vendor/basis/LICENSE',
			'vendor/basis/NOTICE',
			'vendor/basis/MODIFICATIONS.txt',
			'vendor/ufbx/ufbx.wasm',
			'vendor/ufbx/LICENSE',
			'THIRD-PARTY-NOTICES.txt',
		],
	},
};

/** A package's build, or an error that lists the packages. */
/**
 * Extra build-order edges that a package's manifest cannot express, by folder name. The order
 * itself is derived from the manifests, so an edge belongs here only when no dependency field
 * names it. Keep it empty unless something genuinely cannot be declared.
 */
const NEEDS_OVERRIDES: Readonly<Record<string, readonly string[]>> = {};

/** The package.json of a package in `packages/`, parsed. */
function manifestOf(
	root: string,
	name: string,
): {
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
} {
	return JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));
}

/**
 * The packages that `name`'s build waits for: every workspace package its manifest names in a
 * dependency field that this table compiles, since only those write declarations to wait for,
 * plus any edge in `NEEDS_OVERRIDES`. A package that the table does not compile, such as the
 * command-line tool, writes nothing for another build to read.
 */
export function packageNeeds(root: string, name: string): readonly string[] {
	const manifest = manifestOf(root, name);
	const needs = new Set<string>(NEEDS_OVERRIDES[name] ?? []);
	for (const field of ['dependencies', 'peerDependencies', 'devDependencies'] as const) {
		for (const dependency of Object.keys(manifest[field] ?? {})) {
			if (!dependency.startsWith(WORKSPACE_PREFIX)) continue;
			const other = dependency.slice(WORKSPACE_PREFIX.length);
			if (other !== name && PACKAGES[other]?.compile === true) needs.add(other);
		}
	}
	return [...needs].sort();
}

export function packageBuild(name: string): PackageBuild {
	const build = PACKAGES[name];
	if (!build)
		throw new Error(
			`unknown package ${name}; the packages are ${Object.keys(PACKAGES).join(', ')}`,
		);
	return build;
}

/** A relative module address, as an import or a script address gives it. */
const RELATIVE = /^\.{1,2}\//;

/** A built file whose imports the build rewrites: JavaScript or a type declaration. */
const BUILT_FILE = /\.(?:js|d\.ts)$/;

/**
 * A file that the build copies from `src/` into `lib/` as it is: JavaScript and type declarations,
 * which have their imports rewritten. A `.wgsl` file is not one: the pack compiles it instead.
 */
const COPIED_FILE = /\.(?:js|d\.ts)$/;

/** A WGSL file, which the pack compiles into a module that holds the compiled shader. */
const WGSL_FILE = /\.wgsl$/;

/** The built files in `lib/` of each repository-only entry point of a package. */
export function repositoryOnlyFiles(build: PackageBuild): string[] {
	return (build.repositoryOnly ?? []).flatMap((entry) => {
		const base = `${LIB_DIR}/${entry.replace(/\.ts$/, '')}`;
		return [`${base}.js`, `${base}.d.ts`];
	});
}

/** A text edit: the range of a module address and the address that replaces it. */
interface Edit {
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

/**
 * The address of the built file that a relative address in the built file `from` means, or null
 * when no built file answers. `exists` reads paths in the same form as `from`. An address with
 * `.ts` means the `.js` file that TypeScript wrote for it, and one without an extension means the
 * module's `.js` file or its folder's `index.js`.
 */
export function builtAddress(
	from: string,
	address: string,
	exists: (path: string) => boolean,
): string | null {
	const base = posix.join(posix.dirname(from), address);
	const candidates: [string, string][] = address.endsWith('.ts')
		? [[`${base.slice(0, -3)}.js`, `${address.slice(0, -3)}.js`]]
		: [
				[base, address],
				[`${base}.js`, `${address}.js`],
				[`${base}/index.js`, `${address}/index.js`],
			];
	// A script becomes the `.js` file that TypeScript wrote, or a folder its `index.js`. A `.wgsl`
	// file becomes the module that holds its compiled shader, whose name adds `.js`.
	for (const [path, rewritten] of candidates)
		if (/\.[cm]?js$/.test(path) && exists(path)) return rewritten;
	return null;
}

/** The module address of an import, an export, an `import()` call or an import type, if any. */
function importedAddress(node: ts.Node): ts.StringLiteralLike | undefined {
	const literal = (node: ts.Node | undefined) =>
		node && ts.isStringLiteralLike(node) ? node : undefined;
	if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
		return literal(node.moduleSpecifier);
	if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
		return literal(node.arguments[0]);
	if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
		return literal(node.argument.literal);
	return undefined;
}

/** The address of a script that `new URL(address, import.meta.url)` passes, if `node` is one. */
function scriptAddress(node: ts.Node): ts.StringLiteralLike | undefined {
	if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
	const [address, base] = node.arguments ?? [];
	if (node.expression.text !== 'URL' || !address || !ts.isStringLiteralLike(address))
		return undefined;
	return base?.getText() === 'import.meta.url' ? address : undefined;
}

/** An import binding of the URL service's `assetUrl` in a module. */
interface AssetUrlImport {
	readonly local: string;
	readonly declaration: ts.ImportDeclaration;
	readonly removable: boolean;
}

/** The import bindings that `source` declares for the URL service's `assetUrl`. */
function assetUrlImports(source: ts.SourceFile): AssetUrlImport[] {
	const imports: AssetUrlImport[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			const clause = node.importClause;
			const bindings = clause?.namedBindings;
			if (
				clause &&
				!clause.isTypeOnly &&
				/(?:^|\/)host\/services\/url(?:\.js)?$/.test(node.moduleSpecifier.text) &&
				bindings &&
				ts.isNamedImports(bindings)
			) {
				for (const element of bindings.elements) {
					if ((element.propertyName ?? element.name).text !== 'assetUrl') continue;
					imports.push({
						local: element.name.text,
						declaration: node,
						removable: clause.name === undefined && bindings.elements.length === 1,
					});
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return imports;
}

/** True when the binding name `binding` declares `name`. */
function bindingDeclares(binding: ts.BindingName, name: string): boolean {
	if (ts.isIdentifier(binding)) return binding.text === name;
	return binding.elements.some((element) =>
		ts.isOmittedExpression(element) ? false : bindingDeclares(element.name, name),
	);
}

/** True when the node's own lexical scope declares `name`. */
function scopeDeclares(node: ts.Node, name: string): boolean {
	const variableStatement = (statement: ts.Statement): boolean => {
		if (!ts.isVariableStatement(statement)) return false;
		if ((statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0) return false;
		return statement.declarationList.declarations.some((decl) => bindingDeclares(decl.name, name));
	};
	if (ts.isBlock(node) || ts.isModuleBlock(node)) {
		return node.statements.some(
			(statement) =>
				variableStatement(statement) ||
				((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
					statement.name?.text === name),
		);
	}
	if (
		ts.isFunctionDeclaration(node) ||
		ts.isFunctionExpression(node) ||
		ts.isArrowFunction(node) ||
		ts.isMethodDeclaration(node)
	) {
		if (node.parameters.some((parameter) => bindingDeclares(parameter.name, name))) return true;
		if (
			(ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
			node.name?.text === name
		)
			return true;
		let found = false;
		const scan = (child: ts.Node): void => {
			if (found || (child !== node && ts.isFunctionLike(child))) return;
			if (ts.isVariableStatement(child)) {
				for (const declaration of child.declarationList.declarations) {
					if (bindingDeclares(declaration.name, name)) {
						found = true;
						return;
					}
				}
			}
			ts.forEachChild(child, scan);
		};
		if (node.body) ts.forEachChild(node.body, scan);
		return found;
	}
	if (ts.isCaseBlock(node)) {
		return node.clauses.some((clause) => clause.statements.some(variableStatement));
	}
	if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
		const initializer = node.initializer;
		if (initializer && ts.isVariableDeclarationList(initializer))
			return initializer.declarations.some((decl) => bindingDeclares(decl.name, name));
	}
	if (ts.isCatchClause(node) && node.variableDeclaration)
		return bindingDeclares(node.variableDeclaration.name, name);
	return false;
}

/** True when `node` sits inside a scope that shadows the top-level import `name`. */
function isShadowed(name: string, node: ts.Node): boolean {
	for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
		if (ts.isSourceFile(parent)) break;
		if (scopeDeclares(parent, name)) return true;
	}
	return false;
}

/**
 * Rewrites the relative module addresses in the built file `path`, with text `text`, to the built
 * files they mean: its imports, exports, `import()` calls and import types, and the scripts it
 * passes as `new URL(address, import.meta.url)`. Returns the new text, and the imports that no
 * built file answers. A script address that answers no built file, such as the core's WebAssembly,
 * stays as it is. TypeScript's parser finds each address, so the same text in a string or a
 * comment, such as a message that quotes an address, stays as it is.
 */
export function rewriteAddresses(
	path: string,
	text: string,
	exists: (path: string) => boolean,
): { text: string; unresolved: string[] } {
	const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
	const assetImports = assetUrlImports(source);
	const assetNames = new Set(assetImports.map(({ local }) => local));
	const replaced = new Set<ts.Node>();
	const edits: Edit[] = [];
	const unresolved: string[] = [];
	const visit = (node: ts.Node): void => {
		if (
			assetNames.size > 0 &&
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			assetNames.has(node.expression.text) &&
			node.arguments.length === 1 &&
			!isShadowed(node.expression.text, node)
		) {
			const argument = node.arguments[0];
			if (argument && ts.isStringLiteralLike(argument)) {
				const [file = '', query = ''] = argument.text.split(/(?=\?)/);
				const rewritten = RELATIVE.test(file) ? builtAddress(path, file, exists) : file;
				const address = (rewritten ?? file) + query;
				replaced.add(node);
				edits.push({
					start: node.getStart(source),
					end: node.end,
					text: `new URL(${JSON.stringify(address)}, import.meta.url)`,
				});
				return;
			}
		}
		const imported = importedAddress(node);
		const script = imported ? undefined : scriptAddress(node);
		const literal = imported ?? script;
		const address = literal?.text ?? '';
		if (literal && RELATIVE.test(address)) {
			const [file = '', query = ''] = address.split(/(?=\?)/);
			const rewritten = builtAddress(path, file, exists);
			if (rewritten === null) {
				if (imported) unresolved.push(address);
			} else if (rewritten !== file) {
				// The literal's text sits between its quotes.
				edits.push({
					start: literal.getStart(source) + 1,
					end: literal.end - 1,
					text: rewritten + query,
				});
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	if (assetImports.length > 0) {
		const remaining = new Set<string>();
		const countUses = (node: ts.Node): void => {
			if (replaced.has(node) || ts.isImportDeclaration(node)) return;
			if (ts.isIdentifier(node) && assetNames.has(node.text)) remaining.add(node.text);
			ts.forEachChild(node, countUses);
		};
		countUses(source);
		for (const { local, declaration, removable } of assetImports) {
			if (!removable || remaining.has(local)) continue;
			let end = declaration.end;
			if (text[end] === '\n') end += 1;
			else if (text[end] === '\r' && text[end + 1] === '\n') end += 2;
			edits.push({ start: declaration.getStart(source), end, text: '' });
		}
	}
	return { text: applyEdits(text, edits), unresolved };
}

/** `text` with each edit made, from the last to the first so that each range still holds. */
function applyEdits(text: string, edits: Edit[]): string {
	edits.sort((a, b) => b.start - a.start);
	let out = text;
	for (const { start, end, text: replacement } of edits)
		out = out.slice(0, start) + replacement + out.slice(end);
	return out;
}

/** The classes of TypeScript `source` whose constructor is marked `@internal`. */
export function internalConstructorClasses(source: string): string[] {
	const file = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
	const names: string[] = [];
	const isInternal = (member: ts.ClassElement) =>
		ts.isConstructorDeclaration(member) &&
		ts.getJSDocTags(member).some((tag) => tag.tagName.text === 'internal');
	const visit = (node: ts.Node): void => {
		if (ts.isClassDeclaration(node) && node.name && node.members.some(isInternal))
			names.push(node.name.text);
		ts.forEachChild(node, visit);
	};
	visit(file);
	return names;
}

/**
 * Type declarations with a protected constructor in each class of `classes` that declares none.
 * TypeScript's `--stripInternal` drops an `@internal` constructor, and a class without one reads
 * as one that anyone may construct with no arguments. A protected one still lets the engine's
 * own classes extend it.
 */
export function protectedConstructors(declarations: string, classes: ReadonlySet<string>): string {
	const file = ts.createSourceFile('lib.d.ts', declarations, ts.ScriptTarget.Latest, true);
	const edits: Edit[] = [];
	const visit = (node: ts.Node): void => {
		if (
			ts.isClassDeclaration(node) &&
			node.name &&
			classes.has(node.name.text) &&
			!node.members.some(ts.isConstructorDeclaration)
		)
			edits.push({
				start: node.members.pos,
				end: node.members.pos,
				text: '\n    protected constructor();',
			});
		ts.forEachChild(node, visit);
	};
	visit(file);
	return applyEdits(declarations, edits);
}

/**
 * The declarations that a package ships for a TypeScript `source` file, from those that TypeScript
 * wrote, which `written` reads: with a protected constructor in each class whose constructor the
 * source marks @internal. Undefined when the source has no such class, and the written
 * declarations ship as they are.
 */
export function shippedDeclarations(source: string, written: () => string): string | undefined {
	const classes = internalConstructorClasses(source);
	return classes.length === 0 ? undefined : protectedConstructors(written(), new Set(classes));
}

/** Runs a command in `cwd`, and fails with its output when it fails. */
export function run(command: string, args: readonly string[], cwd: string): string {
	const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
	if (result.status !== 0)
		throw new Error(
			`${command} ${args.join(' ')} failed with status ${result.status}:\n${result.stdout}${result.stderr}`,
		);
	return result.stdout;
}

/**
 * Runs a command in `cwd` as `run` does, without blocking this process. It works under Node as
 * well as Bun, because a browser test builds the add-ons from inside the test runner.
 */
function runAsync(command: string, args: readonly string[], cwd: string): Promise<string> {
	const child = spawn(command, args, { cwd });
	let stdout = '';
	let stderr = '';
	child.stdout.setEncoding('utf8');
	child.stderr.setEncoding('utf8');
	child.stdout.on('data', (chunk: string) => {
		stdout += chunk;
	});
	child.stderr.on('data', (chunk: string) => {
		stderr += chunk;
	});
	return new Promise((resolve, reject) => {
		child.on('error', reject);
		child.on('close', (status, signal) => {
			if (status !== 0)
				reject(
					new Error(
						`${command} ${args.join(' ')} failed with ${
							status === null ? `signal ${signal}` : `status ${status}`
						}:\n${stdout}${stderr}`,
					),
				);
			else resolve(stdout);
		});
	});
}

/** The WGSL files in a package's `src/`, as paths from its folder. */
export function shaderSources(dir: string): string[] {
	return walkFiles(dir, 'src', (path) => WGSL_FILE.test(path));
}

/**
 * The files that a packed package holds for its WGSL: the compiled module of each of its shader
 * files, which it must hold, and the raw file, which it must not.
 */
export function shaderFiles(
	root: string,
	folder: string,
): { required: string[]; forbidden: string[] } {
	const sources = shaderSources(join(root, 'packages', folder)).map(
		(path) => `${LIB_DIR}/${path.slice('src/'.length)}`,
	);
	return { required: sources.map((path) => `${path}.js`), forbidden: sources };
}

/**
 * Compiles each WGSL file in a package's `src/` into `lib/`: the module that exports the compiled
 * shader, and a module for each set of a custom material's builds. A project that installs the
 * package takes the compiled form as it is, so its build never compiles the shader, and a page
 * that loads the package from a CDN can load it too. The raw file stays out of `lib/`. A shader
 * that does not compile fails the pack with a message that names the file. The files compile at
 * once, through `compiler`, which compiles on this thread unless it is given a worker pool.
 */
export async function compileShaders(
	root: string,
	dir: string,
	compiler: ShaderCompiler = compileHere,
): Promise<void> {
	const results = await Promise.all(
		shaderSources(dir).map(async (path) => {
			const named = posix.join(relative(root, dir), path);
			const text = readFileSync(join(dir, path), 'utf8');
			return { path, compiled: await compileWgslFile(named, named, text, compiler) };
		}),
	);
	for (const { path, compiled } of results) {
		if ('error' in compiled) throw new Error(compiled.error.message);
		for (const warning of compiled.warnings) console.warn(warning);
		const builds = new ModuleBuilds();
		const pack = new ShaderPack();
		pack.carry(compiled.warnings);
		const value = builds.value(pack, compiled.shader);
		const sets = buildSets(builds.sources);
		const name = path.slice('src/'.length);
		const base = posix.basename(name);
		const to = join(dir, LIB_DIR, `${name}.js`);
		const folder = dirname(to);
		mkdirSync(folder, { recursive: true });
		for (const set of sets) writeFileSync(join(folder, `${base}-${set.name}.js`), set.code);
		writeFileSync(
			to,
			`export default ${value};\n${pack.unpacker()}${loadBuilds(sets, (set) => importOf(`./${base}-${set}.js`))}`,
		);
	}
}

/**
 * Builds a package's `src/` into `lib/`: TypeScript writes the JavaScript and the declarations,
 * the build copies the JavaScript and declaration files that `src/` holds as they are, compiles
 * the WGSL files, and then rewrites each relative address to the built file. The shader build's
 * own JavaScript is copied only with `shaderJs`, and never rewritten, since its addresses already
 * name the files. Fails when an import answers no built file.
 */
async function compile(
	root: string,
	dir: string,
	build: PackageBuild,
	compiler: ShaderCompiler,
	shaderJs: boolean,
): Promise<void> {
	const lib = join(dir, LIB_DIR);
	// A release writes the shader set's record into the engine's `lib/` before the pack runs. Any
	// package that needs the engine compiles it again, and the pack order is not the order of the
	// records, so the record is kept across every rebuild of `lib/`.
	const artifact = join(dir, SHADER_ARTIFACT);
	const keptArtifact = existsSync(artifact) ? readFileSync(artifact) : null;
	rmSync(lib, { recursive: true, force: true });
	const tsc = join(root, 'node_modules/typescript/bin/tsc');
	await runAsync(
		process.execPath,
		[
			tsc,
			'-p',
			join(dir, 'tsconfig.json'),
			// Without the source condition, another package that this one imports gives its built
			// declarations, as in a project that installs both, and its source stays out of `lib/`.
			'--customConditions',
			'null',
			'--noEmit',
			'false',
			'--declaration',
			// Members marked @internal serve the engine's own modules. Users must not see or call them.
			'--stripInternal',
			'--rewriteRelativeImportExtensions',
			'--rootDir',
			join(dir, 'src'),
			'--outDir',
			lib,
		],
		root,
	);
	const copied = walkFiles(join(dir, 'src'), '.', (path) => COPIED_FILE.test(path));
	// The shader build writes most of the engine's shader modules as JavaScript, gigabytes of them,
	// whose addresses already name the files. The build never parses them, and copies them only for
	// a build that ships them: the npm package leaves them out, since the Vite plugin supplies them.
	const generated = relative(join(dir, 'src'), join(root, MODULE_DIR));
	const generatedJs = new Set(
		copied.filter(
			(path) => posix.dirname(path) === generated && isUnshippedShaderModule(posix.basename(path)),
		),
	);
	for (const path of copied) {
		if (generatedJs.has(path) && !shaderJs) continue;
		const to = join(lib, path);
		mkdirSync(dirname(to), { recursive: true });
		copyFileSync(join(dir, 'src', path), to);
	}
	await compileShaders(root, dir, compiler);
	for (const path of walkFiles(dir, 'src', (path) => /(?<!\.test|\.d)\.ts$/.test(path))) {
		const declarations = join(lib, path.slice('src/'.length).replace(/\.ts$/, '.d.ts'));
		const shipped = shippedDeclarations(readFileSync(join(dir, path), 'utf8'), () =>
			readFileSync(declarations, 'utf8'),
		);
		if (shipped !== undefined) writeFileSync(declarations, shipped);
	}
	// A packaged module that imports a repository-only entry point then answers no built file, and
	// the rewrite below fails on it.
	for (const file of repositoryOnlyFiles(build)) rmSync(join(dir, file), { force: true });
	const exists = (path: string) => generatedJs.has(path) || existsSync(join(lib, path));
	const problems: string[] = [];
	for (const path of walkFiles(lib, '.', (path) => BUILT_FILE.test(path))) {
		if (generatedJs.has(path)) continue;
		const file = join(lib, path);
		const before = readFileSync(file, 'utf8');
		const { text, unresolved } = rewriteAddresses(posix.normalize(path), before, exists);
		for (const address of unresolved)
			problems.push(`${path} imports ${address}, which no built file answers`);
		if (path.endsWith('.d.ts') && text.includes('@internal'))
			problems.push(`${path} declares a member marked @internal, which users must not see`);
		if (text !== before) writeFileSync(file, text);
	}
	if (problems.length > 0)
		throw new Error(`${relative(root, lib)} has problems:\n  ${problems.join('\n  ')}`);
	if (keptArtifact !== null) writeFileSync(artifact, keptArtifact);
}

/** Builds one package's own library: the shader modules when its source imports them, then `lib/`. */
async function buildLibrary(
	root: string,
	name: string,
	compiler: ShaderCompiler,
	shaderJs: boolean,
): Promise<void> {
	const build = packageBuild(name);
	if (build.shaders) ensureShaderModules(root);
	if (build.compile) await compile(root, join(root, 'packages', name), build, compiler, shaderJs);
}

/**
 * Builds the libraries of the packages named, each one once, and prints each package's time. A
 * package builds as soon as the packages that it needs have built, so the add-ons build at the
 * same time once the engine and, for those whose WGSL declares the plugin's types, the Vite plugin
 * have. Their WGSL shares one pool of compiler threads. Writes
 * nothing else that a tarball holds, so a tool that only needs files a browser runs, such as the
 * CDN build, calls this. With `shaderJs`, the engine's library also holds the shader modules that
 * the shader build wrote as JavaScript, which a page with no bundler loads and the npm package
 * leaves out.
 */
export async function buildPackageLibraries(
	root: string,
	names: readonly string[],
	{ shaderJs = false }: { shaderJs?: boolean } = {},
): Promise<void> {
	const pool = new CompilerPool();
	const builds = new Map<string, Promise<void>>();
	const library = (name: string): Promise<void> => {
		let built = builds.get(name);
		if (!built) {
			built = (async () => {
				// Every build that this one needs settles before this one starts or fails, so a failed
				// need never leaves another still writing into its `lib/`.
				const needs = await Promise.allSettled(packageNeeds(root, name).map(library));
				const failed = needs.find((need) => need.status === 'rejected');
				if (failed) throw failed.reason;
				const started = performance.now();
				await buildLibrary(root, name, pool, shaderJs);
				console.log(`  built ${name} in ${secondsSince(started)} s`);
			})();
			builds.set(name, built);
		}
		return built;
	};
	try {
		// Every build ends before a failure is thrown, so no build still writes into a `lib/` that the
		// caller removes. Each failure of every build started, the needs among them, is named once:
		// a failed need fails each package that needs it with the same error.
		await Promise.allSettled(names.map(library));
		const outcomes = await Promise.allSettled(builds.values());
		const reasons = [
			...new Set(
				outcomes.flatMap((outcome) => (outcome.status === 'rejected' ? [outcome.reason] : [])),
			),
		];
		if (reasons.length === 1) throw reasons[0];
		if (reasons.length > 1)
			throw new Error(reasons.map((reason) => (reason as Error).message).join('\n\n'));
	} finally {
		await pool.close();
	}
}

/** The fields of a package manifest that the checks read. */
export interface Manifest {
	readonly name: string;
	readonly version: string;
	readonly private?: boolean;
	readonly exports?: unknown;
	readonly bin?: string | Readonly<Record<string, string>>;
	readonly publishConfig?: { readonly access?: string; readonly provenance?: boolean };
	readonly dependencies?: Readonly<Record<string, string>>;
	readonly peerDependencies?: Readonly<Record<string, string>>;
	readonly optionalDependencies?: Readonly<Record<string, string>>;
}

/**
 * The files that a project gets from an `exports` value: each target outside the source
 * condition. A target with `*` gives its folder, which must hold at least one file.
 */
export function exportTargets(exports: unknown): string[] {
	if (typeof exports === 'string') return [exports];
	if (exports === null || typeof exports !== 'object') return [];
	return Object.entries(exports).flatMap(([key, value]) =>
		key === SOURCE_CONDITION ? [] : exportTargets(value),
	);
}

/** What a packed package must and must not hold, besides what its manifest names. */
export interface PackageRules {
	/** Files that the tarball must hold. */
	readonly required?: readonly string[];
	/** Files that only the repository uses. */
	readonly forbidden?: readonly string[];
	/** Raw WGSL files whose compiled modules take their place. */
	readonly rawShaders?: readonly string[];
	/** The version being released, which the package must carry. */
	readonly release?: string;
}

/**
 * What is wrong with a packed package, from its manifest and the paths of the files it holds
 * (without the tarball's `package/` folder). The rules: public with provenance, the release's
 * version when one is given, no `workspace:` versions, every sibling `@null3d/` package pinned at
 * the package's own version, every export and command present, every required file present, no
 * forbidden file, and no raw WGSL file.
 */
export function packageProblems(
	manifest: Manifest,
	files: ReadonlySet<string>,
	{ required = [], forbidden = [], rawShaders = [], release }: PackageRules = {},
): string[] {
	const problems: string[] = [];
	const { publishConfig } = manifest;
	if (publishConfig?.access !== 'public' || publishConfig.provenance !== true)
		problems.push('publishConfig must set "access": "public" and "provenance": true');
	if (release !== undefined && manifest.version !== release)
		problems.push(`it has the version ${manifest.version}, and the release is ${release}`);
	for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const)
		for (const [dep, pin] of Object.entries(manifest[field] ?? {})) {
			if (pin.startsWith('workspace:'))
				problems.push(`${field} gives ${dep} the version ${pin}, which npm cannot install`);
			// The packages release together, so each one pins its siblings at its own version.
			else if (dep.startsWith(WORKSPACE_PREFIX) && pin !== manifest.version)
				problems.push(
					`${field} gives ${dep} the version ${pin}, and the package is ${manifest.version}`,
				);
		}
	const bins =
		typeof manifest.bin === 'string' ? [manifest.bin] : Object.values(manifest.bin ?? {});
	const holds = (target: string) => {
		const path = posix.normalize(target);
		if (!path.includes('*')) return files.has(path);
		const folder = path.slice(0, path.indexOf('*'));
		return [...files].some((file) => file.startsWith(folder));
	};
	for (const target of [...exportTargets(manifest.exports), ...bins])
		if (!holds(target)) problems.push(`it lacks ${target}, which its manifest names`);
	for (const file of required) if (!files.has(file)) problems.push(`it lacks ${file}`);
	for (const file of forbidden)
		if (files.has(file)) problems.push(`it holds ${file}, which only the repository uses`);
	for (const file of rawShaders)
		if (files.has(file))
			problems.push(`it holds ${file}, whose compiled module must take its place`);
	return problems;
}

/** A packed package. */
export interface PackedPackage {
	/** The package's folder name in `packages/`. */
	readonly folder: string;
	readonly name: string;
	readonly version: string;
	/** The tarball's path. */
	readonly tarball: string;
}

/** The folder names of the packages that are not private, in a fixed order. */
export function publicPackages(root: string): string[] {
	return readdirSync(join(root, 'packages'))
		.filter((folder) => existsSync(join(root, 'packages', folder, 'package.json')))
		.filter((folder) => {
			const manifest = JSON.parse(
				readFileSync(join(root, 'packages', folder, 'package.json'), 'utf8'),
			) as Manifest;
			return manifest.private !== true;
		})
		.sort();
}

/**
 * The generated declarations that the engine's types need, as the packed package holds them. The
 * shader build's JavaScript leaves the tarball, so the check asks for a declaration for each
 * generated TypeScript module: `shaders.d.ts` and the rest, and the engine's own constants modules.
 * It never asks for a generated JavaScript file, which the package does not carry.
 */
export function shaderDeclarationFiles(root: string): string[] {
	const folder = MODULE_DIR.replace(/^packages\/engine\/src\//, `${LIB_DIR}/`);
	return readdirSync(join(root, MODULE_DIR))
		.filter((name) => name.endsWith('.ts'))
		.map((name) => `${folder}/${name.replace(/\.ts$/, '.d.ts')}`)
		.sort();
}

/**
 * The generated modules that a published package carries even though the shader build writes them.
 * The permutation list is one: the engine imports it at run time to name a word that a narrowed set
 * lacks, so a project that installs the package runs code that reads it. It is engine code, as the
 * generated constants are, and not shader JavaScript.
 */
const SHIPPED_MODULES: ReadonlySet<string> = new Set(['shader-permutations.ts']);

/**
 * True for a generated module whose built JavaScript the package does not ship: the plugin
 * downloads the shader set or builds it locally. The engine's generated constants (`core.js` and
 * `gpu.js`) are code of the engine itself, not shader modules, and they stay in the tarball, and so
 * does the permutation list, which the engine reads.
 */
const isUnshippedShaderModule = (name: string) =>
	isShaderModule(name) && !SHIPPED_MODULES.has(name);

export function shaderModuleJsFiles(root: string): string[] {
	const folder = MODULE_DIR.replace(/^packages\/engine\/src\//, `${LIB_DIR}/`);
	return readdirSync(join(root, MODULE_DIR))
		.filter(isUnshippedShaderModule)
		.map((name) => `${folder}/${name.replace(/\.ts$/, '.js')}`)
		.sort();
}
