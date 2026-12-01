// The public API of each published package, and the snapshot of it that git keeps beside the
// package. The API is every name that a package's public entry points export, with its type, as
// the package's built type declarations give it to a project that installs it. A change to the API
// must update the snapshot in the same change, so the change shows in the snapshot's diff, where
// a reviewer reads it.
//
// The declarations come from TypeScript's declaration emit, with the pack's options, held in memory:
// members marked @internal are left out as the pack leaves them out, and a class whose constructor
// is internal gets the protected constructor that the pack gives it. A second program then reads
// those declarations as a project that installs the packages would, through the entry points that
// each manifest's `exports` names, so a name re-exported from several modules is one name. The
// repository-only entry points, which only the source condition reaches, are not public.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { exportTargets, type Manifest, publicPackages, shippedDeclarations } from './packages.ts';
import { SOURCE_CONDITION } from './source-condition.ts';

/** The file in each package's folder that holds the snapshot of its API. */
export const SNAPSHOT = 'api-snapshot.txt';

/** The text that stands for the release version, which every release changes. */
export const VERSION_MARK = '<release version>';

/** The command that writes the snapshots, which the check names when they differ. */
export const UPDATE_COMMAND = 'bun run api:update';

/** The module files that an entry point can name: source, declarations or JavaScript. */
const MODULE_FILE = /\.(?:d\.ts|ts|js)$/;

/** The longest tuple type that prints on one line; a longer one prints one element a line. */
const SHORT_TUPLE = 60;

/** A declaration file, which a program reads as it is. */
const DECLARATION_FILE = /\.d\.ts$/;

/** Text in a fixed order that does not depend on the locale. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** One public entry point of a package. */
export interface ApiEntry {
	/** The specifier that a project imports it by, such as `@null3d/engine/stats`. */
	readonly specifier: string;
	/** The module that the program reads for it, or undefined for an entry point of plain files. */
	readonly module?: string;
}

/** A published package's public entry points. */
export interface ApiPackage {
	/** Its folder in `packages/`. */
	readonly folder: string;
	readonly name: string;
	readonly version: string;
	/** Its entry points: the main entry first, then the others in order of their specifiers. */
	readonly entries: readonly ApiEntry[];
	/** The commands that its manifest's `bin` installs. */
	readonly commands: readonly string[];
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
 * The public entry points of the package in `packages/<folder>`, from its manifest's `exports`. An
 * entry point that only the source condition reaches serves the repository alone, and a project
 * that installs the package never sees it. The manifest itself is no API.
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
				? { specifier, module: join(dir, module) }
				: { specifier },
		);
	}
	entries.sort((a, b) =>
		a.specifier === manifest.name
			? -1
			: b.specifier === manifest.name
				? 1
				: compareText(a.specifier, b.specifier),
	);
	const commands =
		typeof manifest.bin === 'string' ? [manifest.name] : Object.keys(manifest.bin ?? {}).sort();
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

/**
 * A program that reads the declarations that `declarations` hold, as a project that installs the
 * packages would, from the declaration files in `roots`, with `options`. A declaration file names
 * the modules that its source names, so each address resolves as the source's does, to the
 * declarations of the module that it reaches.
 */
function declarationProgram(
	root: string,
	declarations: Declarations,
	roots: readonly string[],
	options: ts.CompilerOptions,
): ts.Program {
	const cache = ts.createModuleResolutionCache(root, (name) => name, options);
	const host = ts.createCompilerHost(options, true);
	const readSource = host.getSourceFile.bind(host);
	host.getSourceFile = (name, language, onError, fresh) => {
		const text = declarations.files.get(name);
		return text === undefined
			? readSource(name, language, onError, fresh)
			: ts.createSourceFile(name, text, language, true);
	};
	host.fileExists = (name) => declarations.files.has(name) || ts.sys.fileExists(name);
	host.readFile = (name) => declarations.files.get(name) ?? ts.sys.readFile(name);
	host.resolveModuleNameLiterals = (literals, containing) => {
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
	return ts.createProgram({ rootNames: roots, options: { ...options, noEmit: true }, host });
}

/** One export of an entry point: its name and the symbol that it names. */
interface Exported {
	readonly name: string;
	readonly symbol: ts.Symbol;
}

/** A package's entry points as one program reads them. */
interface ReadPackage {
	readonly pkg: ApiPackage;
	readonly program: ts.Program;
	readonly checker: ts.TypeChecker;
	/** The declaration file of each entry point that reads a module, by its specifier. */
	readonly entryFiles: ReadonlyMap<string, string>;
	/** The exports of each entry point, by its specifier, in name order. */
	readonly exports: ReadonlyMap<string, readonly Exported[]>;
	/** The source file that each declaration file written in memory comes from. */
	readonly sources: ReadonlyMap<string, string>;
}

/** The symbol that an alias names, or the symbol itself. */
function target(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
	return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/**
 * The entry points of each package in `packages`. Packages of the same options share one program
 * of their source, and one program of their declarations.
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
			rootNames: modules(group.packages).map((e) => e.module as string),
			options: emitOptions(group.options),
		});
		for (const pkg of group.packages) programs.set(pkg.folder, program);
	}
	const declarations = new Declarations(root, programs);
	const read: ReadPackage[] = [];
	for (const group of groups.values()) {
		const entryFiles = new Map(
			modules(group.packages).map(
				(e) => [e.specifier, declarations.of(e.module as string)] as const,
			),
		);
		const program = declarationProgram(root, declarations, [...entryFiles.values()], group.options);
		const checker = program.getTypeChecker();
		for (const pkg of group.packages) {
			const exports = new Map<string, Exported[]>();
			for (const entry of pkg.entries) {
				const file = entryFiles.get(entry.specifier);
				const source = file ? program.getSourceFile(file) : undefined;
				const module = source && checker.getSymbolAtLocation(source);
				exports.set(
					entry.specifier,
					(module ? checker.getExportsOfModule(module) : [])
						.map((symbol) => ({ name: symbol.name, symbol: target(symbol, checker) }))
						.sort((a, b) => compareText(a.name, b.name)),
				);
			}
			read.push({ pkg, program, checker, entryFiles, exports, sources: declarations.sources });
		}
	}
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

/** A class member that a project cannot reach: a private member, or the mark of private fields. */
function isPrivateMember(member: ts.ClassElement): boolean {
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
}

/** The declaration files that the packages ship, which the API's named types are looked up in. */
function isPackageDeclaration(root: string, file: string): boolean {
	return (
		file.startsWith(join(root, 'packages') + sep) && !file.includes(`${sep}node_modules${sep}`)
	);
}

/** Notes a type that a declaration names, when no entry point exports it. */
function noteNamed(context: RenderContext, symbol: ts.Symbol | undefined): void {
	if (!symbol) return;
	const named = target(symbol, context.read.checker);
	if (named.flags & ts.SymbolFlags.TypeParameter) return;
	const file = named.declarations?.[0]?.getSourceFile().fileName;
	if (!file || !isPackageDeclaration(context.root, file)) return;
	const key = symbolKey(context.root, named);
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
 * is API. A union's members go in a fixed order, because an inferred union's order follows the
 * compiler's work and not the source. A type that a declaration imports inline goes by its name,
 * since a moved file is no change of the API. The release version reads as a mark. Each type that
 * the declaration names is noted.
 */
function normalized(node: ts.Node, source: ts.SourceFile, context: RenderContext): ts.Node {
	const { checker } = context.read;
	const { version } = context.read.pkg;
	const result = ts.transform(node, [
		(transform) => {
			const { factory } = transform;
			const visit = (child: ts.Node): ts.Node => {
				noteNamed(context, namedSymbol(child, checker));
				if (ts.isClassDeclaration(child)) {
					const members = sortedMembers(child.members.filter((m) => !isPrivateMember(m)));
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

/**
 * A symbol's declarations under the name `name`: each one with `export` when the name is its own,
 * else without, then an export of it by the name. A namespace of a module that is an entry point
 * names that entry point; any other namespace lists its module's exports.
 */
function renderDeclarations(
	context: RenderContext,
	name: string,
	symbol: ts.Symbol,
	{ exported, ambient }: { exported: boolean; ambient: boolean },
): string {
	const declarations = symbol.declarations ?? [];
	const [first] = declarations;
	if (!first) throw new Error(`${name} has no declaration that the snapshot can show`);
	if (ts.isSourceFile(first)) {
		const entry = [...context.read.entryFiles].find(([, file]) => file === first.fileName);
		if (entry) return `export * as ${name} from '${entry[0]}';`;
		const module = context.read.checker.getExportsOfModule(symbol);
		const members = module
			.map((member) => ({ name: member.name, symbol: target(member, context.read.checker) }))
			.sort((a, b) => compareText(a.name, b.name))
			.map((member) =>
				indented(
					renderDeclarations(context, member.name, member.symbol, {
						exported: true,
						ambient: false,
					}),
					1,
				),
			);
		const head = exported ? 'export declare' : 'declare';
		return `${head} namespace ${name} {\n${members.join('\n')}\n}`;
	}
	const own = declarations.every((d) => ts.getNameOfDeclaration(d)?.getText() === name);
	const parts: string[] = [];
	for (const declaration of declarations) {
		const statement = statementOf(declaration);
		if (!statement) throw new Error(`${name} has a declaration that the snapshot cannot show`);
		const shown = withModifiers(statement, { exported: exported && own, ambient });
		const source = declaration.getSourceFile();
		parts.push(printed(context, normalized(shown, source, context), source));
	}
	if (exported && !own) {
		const local = ts.getNameOfDeclaration(first)?.getText();
		if (!local) throw new Error(`${name} has a declaration with no name`);
		parts.push(name === 'default' ? `export default ${local};` : `export { ${local} as ${name} };`);
	}
	return parts.join('\n');
}

/** An entry point that holds no module: its ambient declarations, such as `declare module '*.x'`. */
function renderScript(context: RenderContext, source: ts.SourceFile): string {
	return source.statements
		.map((statement) => printed(context, normalized(statement, source, context), source))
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

/** The snapshot of one package's API. */
function renderPackage(root: string, read: ReadPackage, exported: ReadonlySet<string>): string {
	const context: RenderContext = {
		root,
		read,
		printer: ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }),
		exported,
		named: new Map(),
	};
	const { pkg } = read;
	const sections: string[] = [];
	// The entry point that first exports a symbol shows its declaration, and a later entry point
	// that exports it again names that one.
	const shown = new Map<string, { specifier: string; name: string }>();
	for (const entry of pkg.entries) {
		const file = read.entryFiles.get(entry.specifier);
		const source = file ? read.program.getSourceFile(file) : undefined;
		const exports = read.exports.get(entry.specifier) ?? [];
		const blocks: string[] = [];
		if (!source) blocks.push('// Files only, with no module.');
		else if (!read.checker.getSymbolAtLocation(source)) blocks.push(renderScript(context, source));
		else if (exports.length === 0) blocks.push('// A module with no exports.');
		for (const { name, symbol } of exports) {
			const key = symbolKey(root, symbol);
			const earlier = shown.get(key);
			if (earlier) {
				const as = earlier.name === name ? name : `${earlier.name} as ${name}`;
				blocks.push(`export { ${as} } from '${earlier.specifier}';`);
				continue;
			}
			shown.set(key, { specifier: entry.specifier, name });
			blocks.push(renderDeclarations(context, name, symbol, { exported: true, ambient: true }));
		}
		sections.push(`// Entry point ${entry.specifier}\n\n${joinBlocks(blocks)}`);
	}
	// Rendering a named type can name another, so the list grows while it is read. It is shown in
	// order of name, so a type named first by another export keeps its place.
	const named: { name: string; where: string; text: string }[] = [];
	for (const symbol of context.named.values()) {
		const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? '';
		const where = relative(root, read.sources.get(file) ?? file);
		const text = renderDeclarations(context, symbol.name, symbol, {
			exported: false,
			ambient: true,
		});
		named.push({ name: symbol.name, where, text: `// ${symbol.name}, from ${where}\n${text}` });
	}
	named.sort((a, b) => compareText(a.name, b.name) || compareText(a.where, b.where));
	const header = [
		`// The public API of ${pkg.name}.`,
		"// Each name that the package's entry points export, with its type, as its built type",
		'// declarations give it. Members marked @internal and private members are not API.',
		`// \`${UPDATE_COMMAND}\` writes this file, and \`bun run api:check\` fails when the API`,
		`// differs from it. The release version reads as ${VERSION_MARK}.`,
		'//',
		'// Entry points:',
		...pkg.entries.map((e) => `//   ${e.specifier}`),
	];
	if (pkg.commands.length > 0) header.push(`// Commands: ${pkg.commands.join(', ')}`);
	const plugin = pluginInterface(context);
	if (plugin !== undefined) header.push(`// Plugin interface version: ${plugin}`);
	const parts = [header.join('\n'), ...sections];
	if (named.length > 0)
		parts.push(
			`// Types that the API names and no entry point exports\n\n${joinBlocks(named.map((n) => n.text))}`,
		);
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
	return new Map(read.map((r) => [r.pkg.folder, renderPackage(root, r, exported)]));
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
