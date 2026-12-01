// The public API of each published package, and the snapshot of it that git keeps beside the
// package. The API is every name that a package's public entry points export, with its type, as a
// project that installs the package sees it, and the command-line interface of the package's
// command (tools/lib/cli-surface.ts). A change to the API must update the snapshot in the same
// change, so the change shows in the snapshot's diff, where a reviewer reads it.
//
// The declarations come from TypeScript's declaration emit, with the pack's options, held in memory:
// members marked @internal are left out as the pack leaves them out, and a class whose constructor
// is internal gets the protected constructor that the pack gives it. A second program then reads
// those declarations as a project that installs the packages would, through the entry points that
// each manifest's `exports` names, so a name re-exported from several modules is one name. A file
// that the program reads beside them imports and uses each value that an entry point exports, as a
// user's code would, and the compiler's refusals there mark the values exported as types only. The
// repository-only entry points, which only the source condition reaches, are not public.
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { renderCommands } from './cli-surface.ts';
import { exportTargets, type Manifest, publicPackages, shippedDeclarations } from './packages.ts';
import { SOURCE_CONDITION } from './source-condition.ts';

/** The file in each package's folder that holds the snapshot of its API. */
export const SNAPSHOT = 'api-snapshot.txt';

/** The text that stands for the release version, which every release changes. */
export const VERSION_MARK = '<release version>';

/** The command that writes the snapshots, which the check names when they differ. */
export const UPDATE_COMMAND = 'bun run api:update';

/** The command that compares the snapshots with the API. */
export const CHECK_COMMAND = 'bun run api:check';

/** The module files that an entry point can name: source, declarations or JavaScript. */
const MODULE_FILE = /\.(?:d\.ts|ts|js)$/;

/** The longest tuple type that prints on one line; a longer one prints one element a line. */
const SHORT_TUPLE = 60;

/** A declaration file, which a program reads as it is. */
const DECLARATION_FILE = /\.d\.ts$/;

/**
 * The compiler's refusals of a value that an export gives as a type only: one exported with
 * `export type`, one imported with `import type`, and one that `verbatimModuleSyntax` asks to
 * import as a type.
 */
const TYPE_ONLY_CODES = new Set([1361, 1362, 1485]);

/** The most lines of difference that a package prints. */
const MOST_LINES = 200;

/** Text in a fixed order that does not depend on the locale. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** One public entry point of a package. */
export interface ApiEntry {
	/** The specifier that a project imports it by, such as `@null3d/engine/stats`. */
	readonly specifier: string;
	/** The module that the program reads for it, or undefined for an entry point of plain files. */
	readonly module?: string;
	/**
	 * False for a module of plain JavaScript, which ships without declarations: its types are those
	 * that the compiler reads from its JSDoc.
	 */
	readonly declared: boolean;
}

/** A command that a package's manifest installs. */
export interface ApiCommand {
	readonly name: string;
	/** The path of its bin module. */
	readonly bin: string;
}

/** A published package's public entry points and commands. */
export interface ApiPackage {
	/** Its folder in `packages/`. */
	readonly folder: string;
	readonly name: string;
	readonly version: string;
	/** Its entry points: the main entry first, then the others in order of their specifiers. */
	readonly entries: readonly ApiEntry[];
	/** The commands that its manifest's `bin` installs, in order of name. */
	readonly commands: readonly ApiCommand[];
}

/** The module that a manifest's export target reads, by the conditions a program resolves. */
function moduleOf(target: unknown): string | undefined {
	if (typeof target === 'string') return target;
	if (target === null || typeof target !== 'object') return undefined;
	const conditions = target as Record<string, unknown>;
	for (const condition of [SOURCE_CONDITION, 'types', 'import', 'default'])
		if (condition in conditions) {
			const found = moduleOf(conditions[condition]);
			if (found) return found;
		}
	return undefined;
}

/**
 * The public entry points and commands of the package in `packages/<folder>`, from its manifest's
 * `exports` and `bin`. An entry point that only the source condition reaches serves the repository
 * alone, and a project that installs the package never sees it. The manifest itself is no API.
 */
export function apiPackage(root: string, folder: string): ApiPackage {
	const dir = join(root, 'packages', folder);
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
	const exports =
		typeof manifest.exports === 'string' ? { '.': manifest.exports } : (manifest.exports ?? {});
	const entries: ApiEntry[] = [];
	for (const [subpath, target] of Object.entries(exports as Record<string, unknown>)) {
		if (subpath === './package.json' || exportTargets(target).length === 0) continue;
		const specifier = subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`;
		const module = moduleOf(target);
		entries.push(
			module && !subpath.includes('*') && MODULE_FILE.test(module)
				? { specifier, module: join(dir, module), declared: !module.endsWith('.js') }
				: { specifier, declared: true },
		);
	}
	entries.sort((a, b) =>
		a.specifier === manifest.name
			? -1
			: b.specifier === manifest.name
				? 1
				: compareText(a.specifier, b.specifier),
	);
	// A single bin takes the package's name without its scope, as npm installs it.
	const bins: Record<string, string> =
		typeof manifest.bin === 'string'
			? { [manifest.name.replace(/^@[^/]+\//, '')]: manifest.bin }
			: { ...manifest.bin };
	const commands = Object.entries(bins)
		.map(([name, bin]) => ({ name, bin: join(dir, bin) }))
		.sort((a, b) => compareText(a.name, b.name));
	return { folder, name: manifest.name, version: manifest.version, entries, commands };
}

/** Diagnostics as text, with each file named from the repository's root. */
function diagnosticText(root: string, diagnostics: readonly ts.Diagnostic[]): string {
	return ts.formatDiagnostics(diagnostics, {
		getCanonicalFileName: (name) => name,
		getCurrentDirectory: () => root,
		getNewLine: () => '\n',
	});
}

/** The compiler options of the package in `packages/<folder>`, from its tsconfig.json. */
function packageOptions(root: string, folder: string): ts.CompilerOptions {
	const path = join(root, 'packages', folder, 'tsconfig.json');
	const config = ts.readConfigFile(path, ts.sys.readFile);
	if (config.error) throw new Error(diagnosticText(root, [config.error]));
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(path));
	if (parsed.errors.length > 0) throw new Error(diagnosticText(root, parsed.errors));
	return parsed.options;
}

/** The options as text in a fixed order, without the fields that only name the config file. */
function optionsKey(options: ts.CompilerOptions): string {
	const { configFilePath: _file, pathsBasePath: _base, ...rest } = options;
	return JSON.stringify(Object.entries(rest).sort(([a], [b]) => compareText(a, b)));
}

/**
 * The options with which a program writes the declarations that the pack writes from `options`.
 * Members marked @internal serve the engine's own modules, and the pack leaves them out.
 */
function emitOptions(options: ts.CompilerOptions): ts.CompilerOptions {
	return {
		...options,
		noEmit: false,
		declaration: true,
		emitDeclarationOnly: true,
		stripInternal: true,
		declarationMap: false,
		sourceMap: false,
		composite: false,
		incremental: false,
	};
}

/**
 * The declarations that the packages ship, written in memory on demand. Each file's declarations
 * sit beside it, as `<name>.d.ts`, so a module address that reaches the source reaches them. The
 * program of the package that holds a file writes them, with that package's options, as its pack
 * does. A declaration file in the source is read as it is.
 */
class Declarations {
	/** The text of each declaration file written, by its path. */
	readonly files = new Map<string, string>();
	/** The source file that each written declaration file comes from. */
	readonly sources = new Map<string, string>();
	private readonly written = new Map<string, string>();
	private readonly packages: string;

	/** `programs` holds the program that reads each package's source, by the package's folder. */
	constructor(
		private readonly root: string,
		private readonly programs: ReadonlyMap<string, ts.Program>,
	) {
		this.packages = join(root, 'packages') + sep;
	}

	/**
	 * A program that reads `path` as source of its own, the program of the package that holds it
	 * first. A program that reached the file through `node_modules` holds it as a library's, whose
	 * declarations it does not write.
	 */
	private programOf(path: string): { program: ts.Program; file: ts.SourceFile } {
		const folder = path.slice(this.packages.length).split(sep)[0] ?? '';
		const own = this.programs.get(folder);
		for (const program of [...(own ? [own] : []), ...this.programs.values()]) {
			const file = program.getSourceFile(path);
			if (file && !program.isSourceFileFromExternalLibrary(file)) return { program, file };
		}
		throw new Error(`no program reads ${relative(this.root, path)} as its own source`);
	}

	/**
	 * The declaration file of `path`: the file itself when it is one, or lies outside the packages,
	 * else the declarations that the pack writes for it.
	 */
	of(path: string): string {
		if (DECLARATION_FILE.test(path) || !path.startsWith(this.packages)) return path;
		const done = this.written.get(path);
		if (done) return done;
		const { program, file } = this.programOf(path);
		let name: string | undefined;
		let text = '';
		const emitted = program.emit(
			file,
			(fileName, data) => {
				if (!DECLARATION_FILE.test(fileName)) return;
				name = fileName;
				text = data;
			},
			undefined,
			true,
		);
		if (emitted.diagnostics.length > 0)
			throw new Error(diagnosticText(this.root, emitted.diagnostics));
		if (!name) throw new Error(`${relative(this.root, path)} writes no declarations`);
		if (existsSync(name))
			throw new Error(
				`${relative(this.root, name)} exists, where the declarations of ${relative(this.root, path)} go`,
			);
		this.files.set(name, shippedDeclarations(file.text, () => text) ?? text);
		this.sources.set(name, path);
		this.written.set(path, name);
		return name;
	}
}

/** A file that imports and uses each value that the entry points export, as a user's code would. */
interface Probe {
	/** Where the program reads it. No file is there. */
	readonly path: string;
	readonly text: string;
	/** The declaration file of each entry point that the probe imports, by its specifier. */
	readonly entries: ReadonlyMap<string, string>;
	/** Each line of the probe, by its span, with the export that it uses (`exportKey`). */
	readonly uses: readonly { readonly start: number; readonly end: number; readonly key: string }[];
}

/** The key of an export of an entry point, or of a member of a namespace that it exports. */
const exportKey = (specifier: string, name: string, member?: string) =>
	`${specifier}\0${name}${member === undefined ? '' : `.${member}`}`;

/**
 * A program that reads the declarations that `declarations` hold, as a project that installs the
 * packages would, from the declaration files in `roots`, with `options`. A declaration file names
 * the modules that its source names, so each address resolves as the source's does, to the
 * declarations of the module that it reaches. A probe, when one is given, imports the entry points
 * by their specifiers.
 */
function declarationProgram(
	root: string,
	declarations: Declarations,
	roots: readonly string[],
	options: ts.CompilerOptions,
	probe?: Probe,
	old?: ts.Program,
): ts.Program {
	const cache = ts.createModuleResolutionCache(root, (name) => name, options);
	const host = ts.createCompilerHost(options, true);
	const readSource = host.getSourceFile.bind(host);
	const text = (name: string) => (probe?.path === name ? probe.text : declarations.files.get(name));
	host.getSourceFile = (name, language, onError, fresh) => {
		const held = text(name);
		return held === undefined
			? readSource(name, language, onError, fresh)
			: ts.createSourceFile(name, held, language, true);
	};
	host.fileExists = (name) => text(name) !== undefined || ts.sys.fileExists(name);
	host.readFile = (name) => text(name) ?? ts.sys.readFile(name);
	host.resolveModuleNameLiterals = (literals, containing) => {
		if (probe?.path === containing)
			return literals.map((literal) => {
				const file = probe.entries.get(literal.text);
				if (!file) throw new Error(`the probe imports ${literal.text}, which is no entry point`);
				return {
					resolvedModule: {
						resolvedFileName: file,
						extension: ts.Extension.Dts,
						isExternalLibraryImport: false,
					},
				};
			});
		const from = declarations.sources.get(containing) ?? containing;
		return literals.map((literal) => {
			const found = ts.resolveModuleName(literal.text, from, options, ts.sys, cache);
			const resolved = found.resolvedModule;
			if (!resolved) return found;
			const file = declarations.of(resolved.resolvedFileName);
			if (file === resolved.resolvedFileName) return found;
			return {
				...found,
				resolvedModule: { ...resolved, resolvedFileName: file, extension: ts.Extension.Dts },
			};
		});
	};
	const rootNames = probe ? [...roots, probe.path] : [...roots];
	return ts.createProgram({
		rootNames,
		options: { ...options, noEmit: true },
		host,
		oldProgram: old,
	});
}

/** One export of an entry point: its name, the symbol that it names, and how it exports it. */
interface Exported {
	readonly name: string;
	readonly symbol: ts.Symbol;
	/** True when the entry point gives the symbol's value too, false when it gives the type only. */
	readonly value: boolean;
}

/** A package's entry points as one program reads them. */
interface ReadPackage {
	readonly pkg: ApiPackage;
	/** The program of the package's declarations. */
	readonly program: ts.Program;
	readonly checker: ts.TypeChecker;
	/** The program of the package's source, which reads its commands too. */
	readonly source: ts.Program;
	/** The declaration file of each entry point that reads a module, by its specifier. */
	readonly entryFiles: ReadonlyMap<string, string>;
	/** The exports of each entry point, by its specifier, in name order. */
	readonly exports: ReadonlyMap<string, readonly Exported[]>;
	/** The keys (`exportKey`) of the exported values that users get as types only. */
	readonly typeOnly: ReadonlySet<string>;
	/** The source file that each declaration file written in memory comes from. */
	readonly sources: ReadonlyMap<string, string>;
}

/** The symbol that an alias names, or the symbol itself. */
function target(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
	return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** True for a symbol that has a value as well as a type, such as a class or a function. */
const hasValue = (symbol: ts.Symbol) => (symbol.flags & ts.SymbolFlags.Value) !== 0;

/** True for the symbol of a whole module, which `export * as name` exports. */
const isModule = (symbol: ts.Symbol) => {
	const [first] = symbol.declarations ?? [];
	return first !== undefined && ts.isSourceFile(first);
};

/** The exports of each entry point that `program` reads, by its specifier, in name order. */
function exportsOf(
	program: ts.Program,
	entryFiles: ReadonlyMap<string, string>,
): Map<string, { name: string; symbol: ts.Symbol }[]> {
	const checker = program.getTypeChecker();
	const exports = new Map<string, { name: string; symbol: ts.Symbol }[]>();
	for (const [specifier, file] of entryFiles) {
		const source = program.getSourceFile(file);
		const module = source && checker.getSymbolAtLocation(source);
		exports.set(
			specifier,
			(module ? checker.getExportsOfModule(module) : [])
				.map((symbol) => ({ name: symbol.name, symbol: target(symbol, checker) }))
				.sort((a, b) => compareText(a.name, b.name)),
		);
	}
	return exports;
}

/**
 * A probe that imports each value that an entry point exports and uses it, and each value of a
 * namespace that it exports, at `path`.
 */
function probeOf(
	path: string,
	checker: ts.TypeChecker,
	entryFiles: ReadonlyMap<string, string>,
	exports: ReadonlyMap<string, readonly { name: string; symbol: ts.Symbol }[]>,
): Probe {
	let text = '';
	const uses: { start: number; end: number; key: string }[] = [];
	const add = (line: string, key: string) => {
		uses.push({ start: text.length, end: text.length + line.length, key });
		text += `${line}\n`;
	};
	let count = 0;
	for (const [specifier, list] of exports)
		for (const { name, symbol } of list) {
			if (!hasValue(symbol)) continue;
			const local = `p${count++}`;
			const key = exportKey(specifier, name);
			add(`import { ${name} as ${local} } from ${JSON.stringify(specifier)};`, key);
			add(`${local};`, key);
			if (!isModule(symbol)) continue;
			for (const member of checker.getExportsOfModule(symbol))
				if (hasValue(target(member, checker)))
					add(`${local}.${member.name};`, exportKey(specifier, name, member.name));
		}
	return { path, text, entries: entryFiles, uses };
}

/**
 * The keys of the exports that the probe's program refuses to use as values. Any other error in
 * the probe stops the check, since it would hide the answer.
 */
function typeOnlyExports(root: string, program: ts.Program, probe: Probe): Set<string> {
	const file = program.getSourceFile(probe.path);
	if (!file) throw new Error('the probe of the exported values is not in the program');
	const typeOnly = new Set<string>();
	const diagnostics = [
		...program.getSyntacticDiagnostics(file),
		...program.getSemanticDiagnostics(file),
	];
	for (const diagnostic of diagnostics) {
		const start = diagnostic.start ?? -1;
		const use = probe.uses.find((u) => start >= u.start && start < u.end);
		if (!use || !TYPE_ONLY_CODES.has(diagnostic.code))
			throw new Error(
				`the probe of the exported values fails for another reason:\n${diagnosticText(root, [diagnostic])}`,
			);
		typeOnly.add(use.key);
	}
	return typeOnly;
}

/**
 * The entry points of each package in `packages`. Packages of the same options share one program
 * of their source, and one program of their declarations. A package's commands join its source
 * program, so the command-line interface reads from it.
 */
function readPackages(root: string, packages: readonly ApiPackage[]): ReadPackage[] {
	const groups = new Map<string, { options: ts.CompilerOptions; packages: ApiPackage[] }>();
	for (const pkg of packages) {
		const options = packageOptions(root, pkg.folder);
		const key = optionsKey(options);
		const group = groups.get(key) ?? { options, packages: [] };
		group.packages.push(pkg);
		groups.set(key, group);
	}
	const modules = (list: readonly ApiPackage[]) =>
		list.flatMap((pkg) => pkg.entries.flatMap((e) => (e.module ? [e] : [])));
	const programs = new Map<string, ts.Program>();
	for (const group of groups.values()) {
		const program = ts.createProgram({
			rootNames: [
				...modules(group.packages).map((e) => e.module as string),
				...group.packages.flatMap((pkg) => pkg.commands.map((command) => command.bin)),
			],
			options: emitOptions(group.options),
		});
		for (const pkg of group.packages) programs.set(pkg.folder, program);
	}
	const declarations = new Declarations(root, programs);
	const read: ReadPackage[] = [];
	[...groups.values()].forEach((group, index) => {
		const entryFiles = new Map(
			modules(group.packages).map(
				(e) => [e.specifier, declarations.of(e.module as string)] as const,
			),
		);
		const roots = [...entryFiles.values()];
		const first = declarationProgram(root, declarations, roots, group.options);
		const path = join(root, 'packages', `.api-probe-${index}.ts`);
		if (existsSync(path)) throw new Error(`${relative(root, path)} exists, where the probe goes`);
		const probe = probeOf(path, first.getTypeChecker(), entryFiles, exportsOf(first, entryFiles));
		const program = declarationProgram(root, declarations, roots, group.options, probe, first);
		const checker = program.getTypeChecker();
		const typeOnly = typeOnlyExports(root, program, probe);
		const exports = exportsOf(program, entryFiles);
		for (const pkg of group.packages) {
			const own = new Map(
				pkg.entries.map((entry) => [
					entry.specifier,
					(exports.get(entry.specifier) ?? []).map((e) => ({
						...e,
						value: hasValue(e.symbol) && !typeOnly.has(exportKey(entry.specifier, e.name)),
					})),
				]),
			);
			read.push({
				pkg,
				program,
				checker,
				source: programs.get(pkg.folder) as ts.Program,
				entryFiles,
				exports: own,
				typeOnly,
				sources: declarations.sources,
			});
		}
	});
	return read;
}

/** A name for a symbol that is the same in every program: its declaring file and its name. */
function symbolKey(root: string, symbol: ts.Symbol): string {
	const declaration = symbol.declarations?.[0];
	if (!declaration) return `#${symbol.name}`;
	const file = relative(root, declaration.getSourceFile().fileName);
	return ts.isSourceFile(declaration) ? file : `${file}#${symbol.name}`;
}

/** The text of a member's name, for the order of members. */
function memberName(member: ts.Node): string {
	const name = (member as { name?: ts.PropertyName }).name;
	if (!name) return '';
	return ts.isIdentifier(name) ||
		ts.isPrivateIdentifier(name) ||
		ts.isStringLiteral(name) ||
		ts.isNumericLiteral(name)
		? name.text
		: name.getText();
}

/**
 * The place of a member in its type: call and index signatures, then the constructor, then static
 * members, then the rest.
 */
function memberRank(member: ts.Node): number {
	if (
		ts.isIndexSignatureDeclaration(member) ||
		ts.isCallSignatureDeclaration(member) ||
		ts.isConstructSignatureDeclaration(member)
	)
		return 0;
	if (ts.isConstructorDeclaration(member)) return 1;
	const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
	return modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) ? 2 : 3;
}

/**
 * Members in order of their rank and name. Members of one name keep their order, as overloads
 * must. The order of members is no part of the API, so moving one in the source changes nothing.
 */
function sortedMembers<T extends ts.Node>(members: readonly T[]): T[] {
	return members
		.map((member, index) => ({ member, index, rank: memberRank(member), name: memberName(member) }))
		.sort((a, b) => a.rank - b.rank || compareText(a.name, b.name) || a.index - b.index)
		.map(({ member }) => member);
}

/**
 * A class member that users cannot reach: a private member, or the mark of private fields. A
 * private constructor is API: it stops users from constructing or extending the class.
 */
function isPrivateMember(member: ts.ClassElement): boolean {
	if (ts.isConstructorDeclaration(member)) return false;
	if (member.name && ts.isPrivateIdentifier(member.name)) return true;
	const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
	return modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword) ?? false;
}

/** What rendering one package needs to share between its declarations. */
interface RenderContext {
	readonly root: string;
	readonly read: ReadPackage;
	readonly printer: ts.Printer;
	/** Every symbol that any public entry point exports, by its key. */
	readonly exported: ReadonlySet<string>;
	/** The types that the API names and no entry point exports, by key, in the order found. */
	readonly named: Map<string, ts.Symbol>;
	/**
	 * The classes whose constructor users can reach, by key: those whose value a declaration of
	 * any package names with `typeof`, as the last rendering found them.
	 */
	readonly constructible: ReadonlySet<string>;
	/** The classes whose value this rendering finds a declaration naming with `typeof`. */
	readonly typeofClasses: Set<string>;
}

/** The declaration files that the packages ship, which the API's named types are looked up in. */
function isPackageDeclaration(root: string, file: string): boolean {
	return (
		file.startsWith(join(root, 'packages') + sep) && !file.includes(`${sep}node_modules${sep}`)
	);
}

/**
 * Notes a type that a declaration names, when no entry point exports it, and a class whose value
 * the declaration names with `typeof`, whether an entry point exports it or not.
 */
function noteNamed(context: RenderContext, symbol: ts.Symbol | undefined, value: boolean): void {
	if (!symbol) return;
	const named = target(symbol, context.read.checker);
	if (named.flags & ts.SymbolFlags.TypeParameter) return;
	const file = named.declarations?.[0]?.getSourceFile().fileName;
	if (!file || !isPackageDeclaration(context.root, file)) return;
	const key = symbolKey(context.root, named);
	if (value && named.flags & ts.SymbolFlags.Class) context.typeofClasses.add(key);
	if (!context.exported.has(key) && !context.named.has(key)) context.named.set(key, named);
}

/** The symbol of a type that a node names, if the node names one. */
function namedSymbol(node: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
	if (ts.isTypeReferenceNode(node)) return checker.getSymbolAtLocation(node.typeName);
	if (ts.isExpressionWithTypeArguments(node)) return checker.getSymbolAtLocation(node.expression);
	if (ts.isTypeQueryNode(node)) return checker.getSymbolAtLocation(node.exprName);
	if (ts.isExportSpecifier(node)) return checker.getExportSpecifierLocalTargetSymbol(node);
	if (ts.isImportTypeNode(node)) {
		const type = checker.getTypeFromTypeNode(node);
		return type.aliasSymbol ?? type.getSymbol();
	}
	return undefined;
}

/**
 * A declaration in the snapshot's form. Private members and the order of members go, since neither
 * is API, and so does a constructor that no user can call. A union's members go in a fixed order,
 * because an inferred union's order follows the compiler's work and not the source. A type that a
 * declaration imports inline goes by its name, since a moved file is no change of the API. The
 * release version reads as a mark. Each type that the declaration names is noted.
 */
function normalized(
	node: ts.Node,
	source: ts.SourceFile,
	context: RenderContext,
	constructible: boolean,
): ts.Node {
	const { checker } = context.read;
	const { version } = context.read.pkg;
	const kept = (member: ts.ClassElement) =>
		!isPrivateMember(member) && (constructible || !ts.isConstructorDeclaration(member));
	const result = ts.transform(node, [
		(transform) => {
			const { factory } = transform;
			const visit = (child: ts.Node): ts.Node => {
				noteNamed(context, namedSymbol(child, checker), ts.isTypeQueryNode(child));
				if (ts.isClassDeclaration(child)) {
					const members = sortedMembers(child.members.filter(kept));
					return factory.updateClassDeclaration(
						child,
						child.modifiers,
						child.name,
						ts.visitNodes(child.typeParameters, visit, ts.isTypeParameterDeclaration),
						ts.visitNodes(child.heritageClauses, visit, ts.isHeritageClause),
						members.map((m) => ts.visitNode(m, visit, ts.isClassElement) as ts.ClassElement),
					);
				}
				if (ts.isInterfaceDeclaration(child))
					return factory.updateInterfaceDeclaration(
						child,
						child.modifiers,
						child.name,
						ts.visitNodes(child.typeParameters, visit, ts.isTypeParameterDeclaration),
						ts.visitNodes(child.heritageClauses, visit, ts.isHeritageClause),
						sortedMembers(child.members).map(
							(m) => ts.visitNode(m, visit, ts.isTypeElement) as ts.TypeElement,
						),
					);
				if (ts.isTypeLiteralNode(child))
					return factory.updateTypeLiteralNode(
						child,
						factory.createNodeArray(
							sortedMembers(child.members).map(
								(m) => ts.visitNode(m, visit, ts.isTypeElement) as ts.TypeElement,
							),
						),
					);
				if (ts.isUnionTypeNode(child)) {
					const types = child.types.map(
						(t) => ts.visitNode(t, visit, ts.isTypeNode) as ts.TypeNode,
					);
					const text = (t: ts.TypeNode) =>
						context.printer.printNode(ts.EmitHint.Unspecified, t, source);
					return factory.updateUnionTypeNode(
						child,
						factory.createNodeArray(
							types
								.map((t) => ({ t, key: text(t) }))
								.sort((a, b) => compareText(a.key, b.key))
								.map(({ t }) => t),
						),
					);
				}
				if (ts.isTupleTypeNode(child)) {
					const tuple = factory.updateTupleTypeNode(
						child,
						ts.visitNodes(child.elements, visit, ts.isTypeNode),
					);
					ts.setEmitFlags(tuple, ts.EmitFlags.SingleLine);
					const line = context.printer.printNode(ts.EmitHint.Unspecified, tuple, source);
					if (line.length > SHORT_TUPLE) ts.setEmitFlags(tuple, ts.EmitFlags.None);
					return tuple;
				}
				if (ts.isImportTypeNode(child) && !child.isTypeOf && child.qualifier)
					return factory.createTypeReferenceNode(
						child.qualifier,
						ts.visitNodes(child.typeArguments, visit, ts.isTypeNode),
					);
				if (ts.isStringLiteral(child) && child.text === version)
					return factory.createStringLiteral(VERSION_MARK);
				return ts.visitEachChild(child, visit, transform);
			};
			return (top) => ts.visitNode(top, visit) as ts.Node;
		},
	]);
	const [transformed] = result.transformed;
	if (!transformed) throw new Error('the transform returned no node');
	return transformed;
}

/** The modifiers that a declaration takes in the snapshot. */
function withModifiers(
	statement: ts.Statement,
	{ exported, ambient }: { exported: boolean; ambient: boolean },
): ts.Statement {
	if (!ts.canHaveModifiers(statement)) return statement;
	const kept = (ts.getModifiers(statement) ?? []).filter(
		(m) =>
			m.kind !== ts.SyntaxKind.ExportKeyword &&
			m.kind !== ts.SyntaxKind.DefaultKeyword &&
			(ambient || m.kind !== ts.SyntaxKind.DeclareKeyword),
	);
	const modifiers = exported
		? [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword), ...kept]
		: kept;
	return ts.factory.replaceModifiers(statement, modifiers);
}

/** The statement that holds a declaration: the declaration itself, or one variable of a list. */
function statementOf(declaration: ts.Declaration): ts.Statement | undefined {
	if (ts.isVariableDeclaration(declaration)) {
		const list = declaration.parent;
		const statement = list.parent;
		if (!ts.isVariableDeclarationList(list) || !ts.isVariableStatement(statement)) return undefined;
		return ts.factory.createVariableStatement(
			statement.modifiers,
			ts.factory.createVariableDeclarationList([declaration], list.flags),
		);
	}
	return ts.isStatement(declaration) ? declaration : undefined;
}

/** Text indented by `depth` tabs, line by line. */
function indented(text: string, depth: number): string {
	const tabs = '\t'.repeat(depth);
	return text
		.split('\n')
		.map((line) => (line ? `${tabs}${line}` : line))
		.join('\n');
}

/** The printer's text, with its four-space indents as tabs. */
function printed(context: RenderContext, node: ts.Node, source: ts.SourceFile): string {
	return context.printer
		.printNode(ts.EmitHint.Unspecified, node, source)
		.replace(/^(?: {4})+/gm, (spaces) => '\t'.repeat(spaces.length / 4));
}

/** How the snapshot shows a symbol's declarations. */
interface Showing {
	/** True when an entry point or a namespace exports the symbol by the name shown. */
	readonly exported: boolean;
	/** True when users get its value too, false when they get its type only. */
	readonly value: boolean;
	/** True outside a namespace, where a declaration keeps `declare`. */
	readonly ambient: boolean;
	/** The entry point that exports it, or the entry point and the namespace, for messages and keys. */
	readonly at: string;
	/** True when users can reach a class's constructor. */
	readonly constructible: boolean;
}

/**
 * A symbol's declarations under the name `name`. Each one takes `export` when the name is its own
 * and users get its value; otherwise an export statement follows them, with `export type` for a
 * value that users get as a type only. A namespace of a module that is an entry point names that
 * entry point; any other namespace lists its module's exports.
 */
function renderDeclarations(
	context: RenderContext,
	name: string,
	symbol: ts.Symbol,
	showing: Showing,
): string {
	const { exported, ambient, at } = showing;
	const declarations = symbol.declarations ?? [];
	const [first] = declarations;
	if (!first)
		throw new Error(
			`${at} exports ${name}, which its shipped declarations do not declare: a declaration marked @internal leaves them, while its export stays. Remove the export, or the @internal tag.`,
		);
	const typeOnly = exported && hasValue(symbol) && !showing.value;
	if (ts.isSourceFile(first)) {
		const entry = [...context.read.entryFiles].find(([, file]) => file === first.fileName);
		if (entry) return `export${typeOnly ? ' type' : ''} * as ${name} from '${entry[0]}';`;
		const members = context.read.checker
			.getExportsOfModule(symbol)
			.map((member) => ({ name: member.name, symbol: target(member, context.read.checker) }))
			.sort((a, b) => compareText(a.name, b.name))
			.map((member) => {
				const value =
					hasValue(member.symbol) && !context.read.typeOnly.has(exportKey(at, name, member.name));
				const shown = renderDeclarations(context, member.name, member.symbol, {
					exported: true,
					value,
					ambient: false,
					at: `${at}, namespace ${name},`,
					constructible: value,
				});
				return indented(shown, 1);
			});
		const head = exported && !typeOnly ? 'export declare' : 'declare';
		const body = `${head} namespace ${name} {\n${members.join('\n')}\n}`;
		return typeOnly ? `${body}\nexport type { ${name} };` : body;
	}
	const own = declarations.every((d) => ts.getNameOfDeclaration(d)?.getText() === name);
	const parts: string[] = [];
	for (const declaration of declarations) {
		const statement = statementOf(declaration);
		if (!statement) throw new Error(`${name} has a declaration that the snapshot cannot show`);
		const shown = withModifiers(statement, { exported: exported && own && !typeOnly, ambient });
		const source = declaration.getSourceFile();
		parts.push(printed(context, normalized(shown, source, context, showing.constructible), source));
	}
	if (exported && (!own || typeOnly)) {
		const local = ts.getNameOfDeclaration(first)?.getText();
		if (!local) throw new Error(`${name} has a declaration with no name`);
		const as = local === name ? name : `${local} as ${name}`;
		parts.push(
			typeOnly
				? `export type { ${as} };`
				: name === 'default'
					? `export default ${local};`
					: `export { ${as} };`,
		);
	}
	return parts.join('\n');
}

/** An entry point that holds no module: its ambient declarations, such as `declare module '*.x'`. */
function renderScript(context: RenderContext, source: ts.SourceFile): string {
	return source.statements
		.map((statement) => printed(context, normalized(statement, source, context, true), source))
		.join('\n');
}

/** The plugin interface version that the engine exports, which freezes with the API. */
function pluginInterface(context: RenderContext): string | undefined {
	const found = context.read.exports
		.get(context.read.pkg.name)
		?.find(({ name }) => name === 'PLUGIN_INTERFACE_VERSION');
	if (!found) return undefined;
	const type = context.read.checker.getTypeOfSymbol(found.symbol);
	if (!type.isNumberLiteral())
		throw new Error('PLUGIN_INTERFACE_VERSION is not a whole number that the declarations fix');
	return String(type.value);
}

/**
 * Blocks of text joined so that a block of several lines stands apart, and one-line blocks, such
 * as the names that an entry point exports again, stay together.
 */
function joinBlocks(blocks: readonly string[]): string {
	let text = '';
	blocks.forEach((block, index) => {
		const previous = blocks[index - 1];
		if (previous !== undefined)
			text += previous.includes('\n') || block.includes('\n') ? '\n\n' : '\n';
		text += block;
	});
	return text;
}

/**
 * The types that the API names and no entry point exports. A declaration shows its file only when
 * another such type has its name, since the file that declares a type is no API. A class shows a
 * constructor only when a declaration names its value with `typeof`, the one way users reach it.
 */
function renderNamed(context: RenderContext): string[] {
	// Rendering a named type can name another, so the list grows while it is read.
	const named: { name: string; where: string; text: string }[] = [];
	for (const [key, symbol] of context.named) {
		const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? '';
		const text = renderDeclarations(context, symbol.name, symbol, {
			exported: false,
			value: false,
			ambient: true,
			at: context.read.pkg.name,
			constructible: context.constructible.has(key),
		});
		named.push({
			name: symbol.name,
			where: relative(context.root, context.read.sources.get(file) ?? file),
			text,
		});
	}
	named.sort((a, b) => compareText(a.name, b.name) || compareText(a.where, b.where));
	const shared = (name: string) => named.filter((n) => n.name === name).length > 1;
	return named.map((n) => (shared(n.name) ? `// ${n.name}, from ${n.where}\n${n.text}` : n.text));
}

/**
 * The snapshot of one package's API. A class shows its constructor when users get its value, or
 * when `constructible` holds it.
 */
function renderPackage(
	root: string,
	read: ReadPackage,
	exported: ReadonlySet<string>,
	constructible: ReadonlySet<string>,
	typeofClasses: Set<string>,
): string {
	const context: RenderContext = {
		root,
		read,
		printer: ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }),
		exported,
		named: new Map(),
		constructible,
		typeofClasses,
	};
	const { pkg } = read;
	const sections: string[] = [];
	// The entry point that first exports a symbol shows its declaration, and a later entry point
	// that exports it again, in the same way, names that one.
	const shown = new Map<string, { specifier: string; name: string }>();
	for (const entry of pkg.entries) {
		const file = read.entryFiles.get(entry.specifier);
		const source = file ? read.program.getSourceFile(file) : undefined;
		const exports = read.exports.get(entry.specifier) ?? [];
		const blocks: string[] = [];
		if (!source) blocks.push('// Files only, with no module.');
		else if (!read.checker.getSymbolAtLocation(source)) blocks.push(renderScript(context, source));
		else if (exports.length === 0) blocks.push('// A module with no exports.');
		for (const { name, symbol, value } of exports) {
			const typeOnly = hasValue(symbol) && !value;
			const key = `${symbolKey(root, symbol)}${typeOnly ? ' type' : ''}`;
			const earlier = shown.get(key);
			if (earlier) {
				const as = earlier.name === name ? name : `${earlier.name} as ${name}`;
				blocks.push(`export${typeOnly ? ' type' : ''} { ${as} } from '${earlier.specifier}';`);
				continue;
			}
			shown.set(key, { specifier: entry.specifier, name });
			blocks.push(
				renderDeclarations(context, name, symbol, {
					exported: true,
					value,
					ambient: true,
					at: entry.specifier,
					constructible: value || constructible.has(symbolKey(root, symbol)),
				}),
			);
		}
		sections.push(`// Entry point ${entry.specifier}\n\n${joinBlocks(blocks)}`);
	}
	const commands = pkg.commands.map((command) =>
		renderCommands(
			root,
			read.source,
			join(root, 'packages', pkg.folder),
			command.name,
			command.bin,
		),
	);
	const named = renderNamed(context);
	const header = [
		`// The public API of ${pkg.name}.`,
		"// Each name that the package's entry points export, with its type, as a project that",
		'// installs the package sees it. `export type` marks a value that users get as a type only.',
		'// Such a class shows no constructor, since no user code can call it, unless a declaration',
		'// names its value with `typeof`. Members marked @internal, and private members other than a',
		'// constructor, are not API.',
		`// \`${UPDATE_COMMAND}\` writes this file, and \`${CHECK_COMMAND}\` fails when the API`,
		`// differs from it. The release version reads as ${VERSION_MARK}.`,
		'//',
		'// Entry points:',
		...pkg.entries.map(
			(e) =>
				`//   ${e.specifier}${e.declared ? '' : ' (JavaScript with no declarations: its types come from its JSDoc)'}`,
		),
	];
	const plugin = pluginInterface(context);
	if (plugin !== undefined) header.push(`// Plugin interface version: ${plugin}`);
	const parts = [header.join('\n'), ...sections, ...commands];
	if (named.length > 0)
		parts.push(`// Types that the API names and no entry point exports\n\n${joinBlocks(named)}`);
	return `${parts.join('\n\n')}\n`;
}

/**
 * The snapshot text of each published package's API, by the package's folder. The engine's shader
 * modules must exist, since its declarations name the shader features that they list.
 */
export function readSurfaces(at: string, folders = publicPackages(at)): Map<string, string> {
	// The compiler names each file by its real path, so the root must be one to compare with it.
	const root = realpathSync(at);
	const packages = folders.map((folder) => apiPackage(root, folder));
	const read = readPackages(root, packages);
	const exported = new Set<string>();
	for (const { exports } of read)
		for (const list of exports.values())
			for (const { symbol } of list) exported.add(symbolKey(root, symbol));
	// A declaration in one package can name with `typeof` a class that another package exports as a
	// type only, so the packages render again with those constructors until no new one turns up.
	let constructible = new Set<string>();
	for (;;) {
		const typeofClasses = new Set<string>();
		const surfaces = new Map(
			read.map((r) => [
				r.pkg.folder,
				renderPackage(root, r, exported, constructible, typeofClasses),
			]),
		);
		if ([...typeofClasses].every((key) => constructible.has(key))) return surfaces;
		constructible = new Set([...constructible, ...typeofClasses]);
	}
}

/** The path of the snapshot of the package in `packages/<folder>`. */
export const snapshotPath = (root: string, folder: string) =>
	join(root, 'packages', folder, SNAPSHOT);

/** A package whose snapshot does not hold its API. */
export interface SurfaceDifference {
	readonly folder: string;
	/** The snapshot that git keeps, or undefined when there is none. */
	readonly snapshot?: string;
	/** The API as the code gives it, or undefined for a snapshot of a package that is not published. */
	readonly surface?: string;
}

/**
 * The packages whose snapshot differs from their API, from `surfaces` as `readSurfaces` gives them.
 * A snapshot in a folder of no published package differs too, since no API holds it.
 */
export function surfaceDifferences(
	root: string,
	surfaces: ReadonlyMap<string, string>,
): SurfaceDifference[] {
	const differences: SurfaceDifference[] = [];
	for (const [folder, surface] of surfaces) {
		const path = snapshotPath(root, folder);
		const snapshot = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
		if (snapshot !== surface) differences.push({ folder, snapshot, surface });
	}
	for (const folder of readdirSync(join(root, 'packages')).sort())
		if (!surfaces.has(folder) && existsSync(snapshotPath(root, folder)))
			differences.push({ folder, snapshot: readFileSync(snapshotPath(root, folder), 'utf8') });
	return differences;
}

/**
 * Writes each snapshot that differs from its package's API, and removes each snapshot of a package
 * that is not published. Returns what it did to each, as `wrote <path>` or `removed <path>`.
 */
export function writeSnapshots(root: string, differences: readonly SurfaceDifference[]): string[] {
	return differences.map(({ folder, surface }) => {
		const path = snapshotPath(root, folder);
		if (surface === undefined) rmSync(path);
		else writeFileSync(path, surface);
		return `${surface === undefined ? 'removed' : 'wrote'} ${relative(root, path)}`;
	});
}

/**
 * The difference between a snapshot and the API as git prints it, without git's own header lines,
 * cut to its first lines.
 */
export function snapshotDiff(snapshot: string | undefined, surface: string | undefined): string {
	const dir = mkdtempSync(join(tmpdir(), 'null3d-api-'));
	try {
		writeFileSync(join(dir, 'snapshot'), snapshot ?? '');
		writeFileSync(join(dir, 'api'), surface ?? '');
		let text = '';
		try {
			execFileSync('git', ['diff', '--no-index', '--no-color', 'snapshot', 'api'], {
				cwd: dir,
				encoding: 'utf8',
			});
		} catch (error) {
			// git exits with 1 when the files differ, and prints the difference. Any other exit is a
			// fault of its own.
			const { status, stdout } = error as { status?: number; stdout?: string };
			if (status !== 1) throw error;
			text = `${stdout ?? ''}`;
		}
		const lines = text.split('\n').filter((line) => !/^(diff |index |--- |\+\+\+ )/.test(line));
		const cut = lines.length > MOST_LINES;
		return [
			...lines.slice(0, MOST_LINES),
			...(cut ? [`... and ${lines.length - MOST_LINES} more lines`] : []),
		]
			.join('\n')
			.trimEnd();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** How the API's limit stands, for `bun run limits`. */
export interface ApiLimit {
	readonly state: 'within' | 'past' | 'unmeasured';
	readonly detail: string;
}

/**
 * Whether each package's API matches its snapshot. The engine's declarations name the shader
 * features, so the answer needs shader modules that match their sources, which `fresh` says.
 */
export function apiLimit(root: string, fresh: boolean): ApiLimit {
	if (!fresh)
		return {
			state: 'unmeasured',
			detail: `the shader modules are out of date; ${CHECK_COMMAND} builds them, then compares`,
		};
	try {
		const surfaces = readSurfaces(root);
		const differences = surfaceDifferences(root, surfaces);
		const [first] = differences;
		return first
			? {
					state: 'past',
					detail: `${differences.length} packages differ from their ${SNAPSHOT}, the first is packages/${first.folder}; ${CHECK_COMMAND} shows each difference`,
				}
			: { state: 'within', detail: `each of ${surfaces.size} packages matches its ${SNAPSHOT}` };
	} catch (error) {
		const [line] = `${(error as Error).message}`.trim().split('\n');
		return { state: 'past', detail: `the API cannot be read: ${line}` };
	}
}
