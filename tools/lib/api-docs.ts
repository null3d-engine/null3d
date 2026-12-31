// The API reference, read from the public exports of the engine and of its other packages, and
// their TSDoc comments, with the TypeScript compiler. Each export goes into the docs page that its
// `@category api/<page>` tag names. The reference therefore always matches the code: `bun run docs`
// rewrites it, and the docs check fails when a committed page differs.
import { existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { sourceLink } from './links';

/** A package whose public exports the API reference shows, by paths from the repository root. */
export interface ApiPackage {
	/** Its public entry point. */
	entry: string;
	/** Its source folder. A public declaration may name a type from here only when it is exported. */
	source: string;
	/** The specifier that a page imports it by. */
	import: string;
}

/**
 * The packages in the API reference: the engine first, then the packages built on it, whose public
 * declarations name the engine's types. One compiler program reads them all with the engine's
 * settings, so a type that two packages name is one symbol.
 */
export const API_PACKAGES: readonly ApiPackage[] = [
	{
		entry: 'packages/engine/src/index.ts',
		source: 'packages/engine/src',
		import: '@null3d/engine',
	},
	{
		entry: 'packages/engine/src/stats.ts',
		source: 'packages/engine/src',
		import: '@null3d/engine/stats',
	},
	{
		entry: 'packages/engine/src/cache.ts',
		source: 'packages/engine/src',
		import: '@null3d/engine/cache',
	},
	{
		entry: 'packages/engine/src/ground/index.ts',
		source: 'packages/engine/src',
		import: '@null3d/engine/ground',
	},
	{
		entry: 'packages/engine/src/lamps/index.ts',
		source: 'packages/engine/src',
		import: '@null3d/engine/lamps',
	},
	{
		entry: 'packages/engine/src/math/index.ts',
		source: 'packages/engine/src',
		import: '@null3d/engine/math',
	},
	{
		entry: 'packages/controls/src/index.ts',
		source: 'packages/controls/src',
		import: '@null3d/controls',
	},
	{
		entry: 'packages/particles/src/index.ts',
		source: 'packages/particles/src',
		import: '@null3d/particles',
	},
	{
		entry: 'packages/splats/src/index.ts',
		source: 'packages/splats/src',
		import: '@null3d/splats',
	},
	{
		entry: 'packages/impostors/src/index.ts',
		source: 'packages/impostors/src',
		import: '@null3d/impostors',
	},
	{
		entry: 'packages/terrain/src/index.ts',
		source: 'packages/terrain/src',
		import: '@null3d/terrain',
	},
	{
		entry: 'packages/geometry/src/index.ts',
		source: 'packages/geometry/src',
		import: '@null3d/geometry',
	},
	{ entry: 'packages/grass/src/index.ts', source: 'packages/grass/src', import: '@null3d/grass' },
	{ entry: 'packages/grass/src/hash.ts', source: 'packages/grass/src', import: '@null3d/grass' },
	{
		entry: 'packages/three-compat/src/index.ts',
		source: 'packages/three-compat/src',
		import: '@null3d/three-compat',
	},
	{ entry: 'packages/cloth/src/index.ts', source: 'packages/cloth/src', import: '@null3d/cloth' },
	{ entry: 'packages/water/src/index.ts', source: 'packages/water/src', import: '@null3d/water' },
	{ entry: 'packages/wind/src/index.ts', source: 'packages/wind/src', import: '@null3d/wind' },
	{ entry: 'packages/sound/src/index.ts', source: 'packages/sound/src', import: '@null3d/sound' },
	{
		entry: 'packages/sound/src/page.ts',
		source: 'packages/sound/src',
		import: '@null3d/sound/page',
	},
];
const API_TSCONFIG = 'packages/engine/tsconfig.json';

/** One `@param` tag of a function or method. */
export interface ApiParam {
	name: string;
	text: string;
}

/** One member of a class or interface in the reference. */
export interface ApiMember {
	name: string;
	/** The member as the source declares it, such as `setPosition(x: number): void`. */
	signature: string;
	summary: string;
	/** Its parameter docs, from their `@param` tags. */
	params?: ApiParam[];
	/** Its `@returns` text. */
	returns?: string;
}

/** One public export in the reference. */
export interface ApiSymbol {
	name: string;
	kind: 'function' | 'class' | 'interface' | 'namespace' | 'type' | 'const';
	/** The docs page the export belongs on, from its `@category` tag. */
	page: string;
	/** The declaration for functions, types and constants; empty for the kinds that have members. */
	signature: string;
	summary: string;
	/** The classes or interfaces it extends, whose members it also has. */
	extends: string[];
	/** The specifier that the page imports it by, such as `@null3d/engine`. */
	import?: string;
	/**
	 * The repository-relative path to link for the export: the file that declares it, or the tracked
	 * source that writes it when only a build produces the declaration.
	 */
	source?: string;
	/** Its own public members, for classes and interfaces, and its functions, for a namespace. */
	members: ApiMember[];
	/** The parameter docs of a function export. */
	params?: ApiParam[];
	/** The `@returns` text of a function export. */
	returns?: string;
}

const FORMAT =
	ts.TypeFormatFlags.NoTruncation |
	ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
	ts.TypeFormatFlags.UseSingleQuotesForStringLiteralType;
/** Declarations longer than this print one union member per line. */
const LINE_LENGTH = 100;
const printer = ts.createPrinter({ removeComments: true });

/** Text with its lines joined, so it fits a table cell. */
const flat = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();

/** The generated source files that git keeps, so a main link reaches them. */
const GENERATED_ON_MAIN = new Set([
	'packages/engine/src/generated/core.ts',
	'packages/engine/src/generated/gpu.ts',
]);

/**
 * The tracked file on main that writes each declaration which only a build produces. The built
 * file has no copy on main, so its link names the source that makes it instead.
 */
const BUILT_SOURCES = new Map([
	['packages/engine/src/generated/shader-features.ts', 'crates/null3d-shaders/src/typescript.rs'],
]);

/** The file to link for a declaration: its own file on main, or the source that builds it. */
function sourceOf(path: string): string | undefined {
	if (!path.startsWith('packages/engine/src/generated/')) return path;
	return GENERATED_ON_MAIN.has(path) ? path : BUILT_SOURCES.get(path);
}

/**
 * A comment's text as Markdown: paragraphs stay apart, and lists, headings and fenced code keep
 * their lines. Lines of one prose paragraph join with a space.
 */
function blockText(text: string): string {
	const out: string[] = [];
	let fence = false;
	for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
		if (/^\s*```/.test(raw)) {
			fence = !fence;
			out.push(raw.trim());
			continue;
		}
		if (fence) {
			out.push(raw.replace(/\s+$/, ''));
			continue;
		}
		const line = raw.trim();
		if (!line) {
			if (out.length > 0 && out[out.length - 1] !== '') out.push('');
			continue;
		}
		const block = /^([-*+]|\d+\.)\s/.test(line) || /^#{1,6}\s/.test(line);
		const previous = out.at(-1);
		const previousBlock =
			previous === undefined ||
			previous === '' ||
			/^([-*+]|\d+\.)\s/.test(previous) ||
			/^#{1,6}\s/.test(previous) ||
			previous.endsWith('```');
		if (block || previousBlock) out.push(line);
		else out[out.length - 1] = `${previous} ${line}`;
	}
	return out.join('\n').trim();
}

/** The `@param` and `@returns` text of a function, a method or a namespace helper. */
function docTags(
	symbol: ts.Symbol,
	checker: ts.TypeChecker,
): { params: ApiParam[]; returns: string } {
	const params: ApiParam[] = [];
	let returns = '';
	for (const found of symbol.getJsDocTags(checker)) {
		const text = ts.displayPartsToString(found.text ?? []).trim();
		if (found.name === 'param') {
			const match = /^(\S+)\s*([\s\S]*)$/.exec(text);
			if (match) params.push({ name: match[1] as string, text: match[2] ?? '' });
		} else if (found.name === 'returns') {
			returns = text;
		}
	}
	return { params, returns };
}

/** Marks the tuple and object types under a node to print on one line, as the source has them. */
function singleLine(node: ts.Node): void {
	if (ts.isTupleTypeNode(node) || ts.isTypeLiteralNode(node))
		ts.setEmitFlags(node, ts.EmitFlags.SingleLine);
	ts.forEachChild(node, singleLine);
}

/** A node as the source declares it, without comments, on one line. */
function line(node: ts.Node): string {
	singleLine(node);
	return flat(printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()));
}

function tag(symbol: ts.Symbol, checker: ts.TypeChecker, name: string): string | undefined {
	const found = symbol.getJsDocTags(checker).find((t) => t.name === name);
	return found ? ts.displayPartsToString(found.text).trim() : undefined;
}

function isInternal(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
	return symbol.getJsDocTags(checker).some((t) => t.name === 'internal');
}

/** The tags that the API's comments use. */
const DOC_TAGS = new Set(['category', 'internal', 'param', 'returns']);

/**
 * The part of a comment that the compiler reads as tags but that is text: from the first `@` word
 * that is no tag of the comments, such as the scope in `bunx @null3d/cli`, up to the first real
 * tag. The compiler ends a comment's summary at any `@` word, even inside a code span.
 */
function misreadTags(node: ts.Node): string {
	const doc = ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc).at(-1);
	const tags = doc?.tags ?? [];
	const first = tags[0];
	if (!doc || !first || DOC_TAGS.has(first.tagName.text)) return '';
	const real = tags.find((t) => DOC_TAGS.has(t.tagName.text));
	const source = doc.getSourceFile().text;
	const start = first.getStart();
	const end = real ? real.getStart() : doc.getEnd() - '*/'.length;
	const text = source.slice(start, end).replace(/\n\s*\*/g, '\n');
	return /\s/.test(source[start - 1] ?? '') ? ` ${text}` : text;
}

/** A symbol's summary: its comment up to its first tag, with its blocks kept. */
function summaryOf(symbol: ts.Symbol, checker: ts.TypeChecker): string {
	const declaration = symbol.declarations?.[0];
	const text = ts.displayPartsToString(symbol.getDocumentationComment(checker));
	return blockText(text + (declaration ? misreadTags(declaration) : ''));
}

/**
 * The class or interface that declares a member. A constructor's parameter properties belong to its
 * class.
 */
function ownerOf(declaration: ts.Declaration): ts.Node {
	return ts.isParameter(declaration) ? declaration.parent.parent : declaration.parent;
}

function isHidden(declaration: ts.Declaration): boolean {
	const flags = ts.getCombinedModifierFlags(declaration);
	if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return true;
	const name = ts.getNameOfDeclaration(declaration);
	return name !== undefined && ts.isPrivateIdentifier(name);
}

type Callable =
	| ts.FunctionDeclaration
	| ts.MethodDeclaration
	| ts.MethodSignature
	| ts.FunctionTypeNode;

/** The declarations a caller sees: the overloads when there are some, else the one declaration. */
function callables(declarations: readonly ts.Declaration[]): Callable[] {
	const all = declarations.filter(
		(d): d is Callable =>
			ts.isFunctionDeclaration(d) ||
			ts.isMethodDeclaration(d) ||
			ts.isMethodSignature(d) ||
			ts.isFunctionTypeNode(d),
	);
	const overloads = all.filter((d) => !('body' in d && d.body));
	return overloads.length > 0 && overloads.length < all.length ? overloads : all;
}

/**
 * A function or method as the source declares it: its type parameters, its parameters and its
 * result. The type nodes it prints go into `used`, for the check of the types they name.
 */
function callableOf(
	declaration: Callable,
	name: string,
	checker: ts.TypeChecker,
	used: ts.Node[],
	optional = false,
): string {
	const typeParameters = declaration.typeParameters ?? [];
	used.push(...typeParameters, ...declaration.parameters);
	const generic = typeParameters.length > 0 ? `<${typeParameters.map(line).join(', ')}>` : '';
	let result = 'void';
	if (declaration.type) {
		used.push(declaration.type);
		result = line(declaration.type);
	} else {
		const signature = checker.getSignatureFromDeclaration(declaration);
		if (signature)
			result = checker.typeToString(
				checker.getReturnTypeOfSignature(signature),
				declaration,
				FORMAT,
			);
	}
	const mark = optional ? '?' : '';
	return `${name}${mark}${generic}(${declaration.parameters.map(line).join(', ')}): ${result}`;
}

/** A property as the source declares it: whether it is read-only or optional, and its type. */
function propertyOf(
	member: ts.Symbol,
	declaration: ts.Declaration,
	checker: ts.TypeChecker,
	used: ts.Node[],
): string {
	const getterOnly =
		ts.isGetAccessorDeclaration(declaration) &&
		!member.declarations?.some((d) => ts.isSetAccessorDeclaration(d));
	const readonly =
		getterOnly || ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly
			? 'readonly '
			: '';
	const optional = member.flags & ts.SymbolFlags.Optional ? '?' : '';
	const typeNode = (declaration as { type?: ts.TypeNode }).type;
	if (typeNode) used.push(typeNode);
	const type = typeNode
		? line(typeNode)
		: checker.typeToString(
				checker.getTypeOfSymbolAtLocation(member, declaration),
				declaration,
				FORMAT,
			);
	return `${readonly}${member.name}${optional}: ${type}`;
}

/**
 * The interfaces whose members only the engine's own modules call. An object that keeps views of
 * the engine's memory drops them through one when the memory grows. The members stay public,
 * because the built declarations keep the `implements` clause, so the reference leaves them out.
 */
const ENGINE_CONTRACTS = new Set(['ViewHolder']);

/** The names of the members that a class implements for the engine's own contracts. */
function contractMembers(
	at: ts.ClassDeclaration | ts.InterfaceDeclaration,
	checker: ts.TypeChecker,
): Set<string> {
	const names = new Set<string>();
	if (!ts.isClassDeclaration(at)) return names;
	for (const clause of at.heritageClauses ?? []) {
		if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
		for (const type of clause.types) {
			let symbol = checker.getSymbolAtLocation(type.expression);
			if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
			if (!symbol || !ENGINE_CONTRACTS.has(symbol.name)) continue;
			for (const member of checker.getDeclaredTypeOfSymbol(symbol).getProperties())
				names.add(member.name);
		}
	}
	return names;
}

/**
 * The public members that a class or interface declares itself, with their signatures and
 * summaries. Members it inherits belong to the type that declares them, and members of the
 * engine's own contracts belong to no page.
 */
function membersOf(
	type: ts.Type,
	checker: ts.TypeChecker,
	at: ts.ClassDeclaration | ts.InterfaceDeclaration,
	used: ts.Node[],
): ApiMember[] {
	const members: ApiMember[] = [];
	const contracts = contractMembers(at, checker);
	for (const member of type.getProperties()) {
		const declarations = member.declarations ?? [];
		const declaration = declarations[0];
		if (!declaration || ownerOf(declaration) !== at) continue;
		if (isHidden(declaration) || isInternal(member, checker)) continue;
		if (contracts.has(member.name)) continue;
		// Symbol-keyed members are markers for the engine's own checks, not API.
		if (member.name.startsWith('__@')) continue;
		const summary = summaryOf(member, checker);
		const tags = docTags(member, checker);
		const optional = Boolean(member.flags & ts.SymbolFlags.Optional);
		const methods = callables(declarations);
		if (methods.length === 0)
			members.push({
				name: member.name,
				signature: propertyOf(member, declaration, checker, used),
				summary,
				...tags,
			});
		for (const method of methods)
			members.push({
				name: member.name,
				signature: callableOf(method, member.name, checker, used, optional),
				summary,
				...tags,
			});
	}
	return members;
}

/**
 * The packages' own types that the nodes name but no entry point exports. A reader of the
 * reference could not look them up.
 */
function unexportedTypes(
	nodes: readonly ts.Node[],
	checker: ts.TypeChecker,
	sources: readonly string[],
	exported: ReadonlySet<ts.Symbol>,
): string[] {
	const found = new Set<string>();
	const visit = (node: ts.Node): void => {
		const name = ts.isTypeReferenceNode(node)
			? node.typeName
			: ts.isExpressionWithTypeArguments(node)
				? node.expression
				: ts.isTypeQueryNode(node)
					? node.exprName
					: undefined;
		let symbol = name && checker.getSymbolAtLocation(name);
		if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
		const file = symbol?.declarations?.[0]?.getSourceFile().fileName;
		// A type parameter is declared with the signature that names it, which shows it.
		const shown = symbol && symbol.flags & ts.SymbolFlags.TypeParameter;
		const own = file !== undefined && sources.some((source) => file.startsWith(source));
		if (symbol && !shown && own && !exported.has(symbol)) found.add(symbol.name);
		ts.forEachChild(node, visit);
	};
	for (const node of nodes) visit(node);
	return [...found].sort();
}

/**
 * A type alias as the source declares it or, when its declaration names private parts of the
 * engine, as the type it resolves to. A long union prints one member per line.
 */
function aliasOf(
	declaration: ts.TypeAliasDeclaration,
	symbol: ts.Symbol,
	checker: ts.TypeChecker,
	expand: boolean,
): string {
	const type = checker.getDeclaredTypeOfSymbol(symbol);
	const parts = !expand
		? ts.isUnionTypeNode(declaration.type)
			? declaration.type.types.map(line)
			: [line(declaration.type)]
		: type.isUnion()
			? type.types.map((t) => checker.typeToString(t, undefined, FORMAT))
			: [checker.typeToString(type, undefined, FORMAT | ts.TypeFormatFlags.InTypeAlias)];
	const parameters = declaration.typeParameters
		? `<${declaration.typeParameters.map(line).join(', ')}>`
		: '';
	const head = `type ${symbol.name}${parameters} =`;
	const oneLine = `${head} ${parts.join(' | ')};`;
	return oneLine.length <= LINE_LENGTH || parts.length === 1
		? oneLine
		: `${head}\n${parts.map((part) => `\t| ${part}`).join('\n')};`;
}

/**
 * The summary and the `@category` page of a namespace export, such as `export * as vec3 from ...`,
 * from the comment on its export statement. The compiler gives the namespace itself no comment.
 */
function namespaceDocs(alias: ts.Symbol): { summary: string; page: string | undefined } {
	const statement = alias.declarations?.[0]?.parent;
	const doc = statement
		? ts.getJSDocCommentsAndTags(statement).filter(ts.isJSDoc).at(-1)
		: undefined;
	const category = doc?.tags?.find((t) => t.tagName.text === 'category');
	return {
		summary: statement
			? blockText((ts.getTextOfJSDocComment(doc?.comment) ?? '') + misreadTags(statement))
			: '',
		page: category ? ts.getTextOfJSDocComment(category.comment)?.trim() : undefined,
	};
}

/**
 * The call signatures of a constant whose value is a function, such as a namespace's helper that a
 * maker builds, as the declarations that its type's signatures come from: the function type that
 * annotates it. A constant of any other type has none.
 */
function constantCalls(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Declaration[] {
	const declaration = symbol.declarations?.[0];
	if (!declaration || !ts.isVariableDeclaration(declaration)) return [];
	return checker
		.getTypeOfSymbolAtLocation(symbol, declaration)
		.getCallSignatures()
		.flatMap((signature) => (signature.declaration ? [signature.declaration] : []));
}

/**
 * The functions of a namespace export, in the order its module declares them, and the names of its
 * exports that are not functions, which the reference cannot show. A constant whose value is a
 * function counts as one, with the signature of its type and the summary of its own comment.
 */
function namespaceMembers(
	module: ts.Symbol,
	checker: ts.TypeChecker,
	used: ts.Node[],
): { members: ApiMember[]; others: string[] } {
	const members: ApiMember[] = [];
	const others: string[] = [];
	for (const exported of checker.getExportsOfModule(module)) {
		const member =
			exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
		const functions = callables([
			...(member.declarations ?? []),
			...constantCalls(member, checker),
		]);
		if (functions.length === 0) others.push(exported.name);
		const summary = summaryOf(member, checker);
		for (const declaration of functions)
			members.push({
				name: exported.name,
				signature: callableOf(declaration, exported.name, checker, used),
				summary,
			});
	}
	return { members, others };
}

/** The packages' public exports, and the problems that keep some of them out of the reference. */
export interface ApiReference {
	symbols: ApiSymbol[];
	problems: string[];
}

/**
 * Reads every public export of the packages. The engine must exist; a package without its entry
 * point, as in a test's fixture, is left out. The problems are an export with no summary or no
 * `@category` tag, a member with no summary, and a public declaration that names a type that no
 * package exports.
 */
export function readApi(root: string): ApiReference {
	const tsconfig = join(root, API_TSCONFIG);
	const config = ts.readConfigFile(tsconfig, ts.sys.readFile);
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(tsconfig));
	const packages = API_PACKAGES.filter(
		(pkg, index) => index === 0 || existsSync(join(root, pkg.entry)),
	);
	const entries = packages.map((pkg) => join(root, pkg.entry));
	const program = ts.createProgram({ rootNames: entries, options: parsed.options });
	const checker = program.getTypeChecker();
	const sources = packages.map((pkg) => join(root, pkg.source));

	const exports = packages.flatMap((pkg, index) => {
		const file = program.getSourceFile(entries[index] as string);
		const module = file && checker.getSymbolAtLocation(file);
		if (!module) throw new Error(`${pkg.entry} is not a module the compiler can read`);
		return checker.getExportsOfModule(module).map((exported) => ({
			name: exported.name,
			alias: exported,
			symbol: exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported,
			specifier: pkg.import,
		}));
	});
	const exported = new Set(exports.map((e) => e.symbol));
	const symbols: ApiSymbol[] = [];
	const problems: string[] = [];
	// An export that two entry points share, such as a type of the engine's stats module, goes
	// into the reference once.
	const listed = new Map<ts.Symbol, string[]>();
	for (const { name, alias, symbol, specifier } of exports) {
		const names = listed.get(symbol) ?? [];
		if (names.includes(name)) continue;
		listed.set(symbol, [...names, name]);
		const declaration = symbol.declarations?.[0];
		if (!declaration) continue;
		const declaredIn = relative(root, declaration.getSourceFile().fileName).split(sep).join('/');
		const where = `${name} (${declaredIn})`;
		const isNamespace = ts.isSourceFile(declaration);
		const { summary, page } = isNamespace
			? namespaceDocs(alias)
			: {
					summary: summaryOf(symbol, checker),
					page: tag(symbol, checker, 'category'),
				};
		if (!summary) problems.push(`${where} has no TSDoc summary`);
		if (!page?.startsWith('api/')) problems.push(`${where} has no @category api/<page> tag`);

		const used: ts.Node[] = [];
		let kind: ApiSymbol['kind'];
		let signature = '';
		let bases: string[] = [];
		let members: ApiMember[] = [];
		if (isNamespace) {
			kind = 'namespace';
			const functions = namespaceMembers(symbol, checker, used);
			members = functions.members;
			for (const other of functions.others)
				problems.push(`${where}: member ${other} is not a function, which a namespace must hold`);
		} else if (ts.isFunctionDeclaration(declaration)) {
			kind = 'function';
			signature = callables(symbol.declarations ?? [])
				.map((d) => `function ${callableOf(d, name, checker, used)}`)
				.join('\n');
		} else if (ts.isClassDeclaration(declaration) || ts.isInterfaceDeclaration(declaration)) {
			kind = ts.isClassDeclaration(declaration) ? 'class' : 'interface';
			const extended = (declaration.heritageClauses ?? [])
				.filter((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
				.flatMap((clause) => clause.types);
			used.push(...extended);
			bases = extended.map((t) => line(t));
			members = membersOf(checker.getDeclaredTypeOfSymbol(symbol), checker, declaration, used);
		} else if (ts.isTypeAliasDeclaration(declaration)) {
			kind = 'type';
			const expand = unexportedTypes([declaration.type], checker, sources, exported).length > 0;
			signature = aliasOf(declaration, symbol, checker, expand);
		} else {
			kind = 'const';
			const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
			signature = `const ${name}: ${checker.typeToString(type, declaration, FORMAT)}`;
		}
		for (const member of members)
			if (!member.summary) problems.push(`${where}: member ${member.name} has no TSDoc summary`);
		for (const hidden of unexportedTypes(used, checker, sources, exported))
			problems.push(`${where} names ${hidden}, which its package does not export`);
		const docs = docTags(symbol, checker);
		symbols.push({
			name,
			kind,
			page: page ?? '',
			signature,
			summary,
			extends: bases,
			import: specifier,
			source: sourceOf(declaredIn),
			members,
			...docs,
		});
	}
	symbols.sort((a, b) => a.name.localeCompare(b.name));
	return { symbols, problems };
}

/** Text for a Markdown table cell, with its pipes escaped. */
export const tableCell = (text: string | undefined) => (text ?? '').replace(/\|/g, '\\|');

/** The word that names each kind of export that the reference shows by its members. */
const MEMBER_KINDS: Partial<Record<ApiSymbol['kind'], string>> = {
	class: 'Class',
	interface: 'Interface',
	namespace: 'Namespace',
};

/** A member's table cell: its summary, then its parameter and return docs as inline text. */
function memberDescription(member: ApiMember): string {
	const extra = (member.params ?? []).map((param) => `\`${param.name}\`: ${flat(param.text)}`);
	if (member.returns) extra.push(`Returns ${flat(member.returns)}`);
	return tableCell([flat(member.summary), ...extra].filter(Boolean).join('; '));
}

/** One export as Markdown under a heading of the given level: its declaration or members, and its summary. */
export function renderSymbol(symbol: ApiSymbol, heading = '###'): string {
	const lines = [`${heading} \`${symbol.name}\``, ''];
	if (symbol.source) lines.push(`Source: ${sourceLink(symbol.source)}.`, '');
	if (symbol.signature) lines.push('```ts', symbol.signature, '```', '');
	else {
		const base = symbol.extends.map((name) => `\`${name}\``).join(', ');
		const what = MEMBER_KINDS[symbol.kind];
		lines.push(`${what} \`${symbol.name}\`${base ? `, which extends ${base}` : ''}.`, '');
	}
	if (symbol.import && symbol.import !== '@null3d/engine')
		lines.push(`Import from \`${symbol.import}\`.`, '');
	if (symbol.summary) lines.push(symbol.summary, '');
	if (symbol.params?.length) {
		lines.push('| Parameter | Description |', '| --- | --- |');
		for (const param of symbol.params)
			lines.push(`| \`${tableCell(param.name)}\` | ${tableCell(flat(param.text))} |`);
		lines.push('');
	}
	if (symbol.returns) lines.push(`Returns: ${flat(symbol.returns)}`, '');
	if (symbol.members.length > 0) {
		lines.push('| Member | Description |', '| --- | --- |');
		for (const member of symbol.members)
			lines.push(`| \`${tableCell(member.signature)}\` | ${memberDescription(member)} |`);
		lines.push('');
	}
	return lines.join('\n').trimEnd();
}

/** A page's reference: its exports in name order, each under a heading of the given level. */
export function renderReference(symbols: readonly ApiSymbol[], heading = '###'): string {
	return symbols.map((symbol) => renderSymbol(symbol, heading)).join('\n\n');
}
