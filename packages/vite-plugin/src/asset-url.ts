// Rewrites calls to the URL host service's `assetUrl` into the literal `new URL(address,
// import.meta.url)` form that Vite and the native build read to ship the named file. The source is
// parsed, so strings, comments, member calls and shadowed names stay as they are.

import { parseAst } from 'vite';

interface AstNode {
	type: string;
	start: number;
	end: number;
	[key: string]: unknown;
}

type Lang = 'js' | 'jsx' | 'ts' | 'tsx';

/** True when a module's code may call the URL service's `assetUrl`. */
export function mayCallAssetUrl(code: string): boolean {
	return /\bassetUrl\b/.test(code);
}

function isNode(value: unknown): value is AstNode {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as { type?: unknown }).type === 'string' &&
		typeof (value as { start?: unknown }).start === 'number' &&
		typeof (value as { end?: unknown }).end === 'number'
	);
}

function languageOf(file: string): Lang {
	if (/\.tsx$/i.test(file)) return 'tsx';
	if (/\.jsx$/i.test(file)) return 'jsx';
	if (/\.(?:[cm]?ts|d\.ts)$/i.test(file)) return 'ts';
	return 'js';
}

function parse(code: string, file: string): AstNode | undefined {
	try {
		return parseAst(code, { lang: languageOf(file) }) as unknown as AstNode;
	} catch {
		for (const lang of ['ts', 'tsx', 'js', 'jsx'] as const) {
			try {
				return parseAst(code, { lang }) as unknown as AstNode;
			} catch {
				// Try the next language.
			}
		}
		return undefined;
	}
}

function walk(root: AstNode, visit: (node: AstNode, ancestors: AstNode[]) => void): void {
	const ancestors: AstNode[] = [];
	const visitNode = (node: AstNode) => {
		visit(node, ancestors);
		ancestors.push(node);
		for (const key of Object.keys(node)) {
			if (key === 'start' || key === 'end' || key === 'type' || key === 'loc') continue;
			const value = node[key];
			if (Array.isArray(value)) {
				for (const item of value) if (isNode(item)) visitNode(item);
			} else if (isNode(value)) visitNode(value);
		}
		ancestors.pop();
	};
	visitNode(root);
}

/** The static text of a string literal or a template literal without expressions. */
function staticString(node: AstNode | undefined): string | undefined {
	if (node === undefined) return undefined;
	if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
	if (node.type === 'TemplateLiteral') {
		const expressions = node.expressions as AstNode[] | undefined;
		const quasis = node.quasis as
			| { value?: { cooked?: string | null; raw?: string } }[]
			| undefined;
		if ((expressions?.length ?? 0) === 0 && quasis?.length === 1) {
			const value = quasis[0]?.value;
			return value?.cooked ?? value?.raw;
		}
	}
	return undefined;
}

/** The local names that the module imports for the URL service's `assetUrl`. */
function assetUrlNames(program: AstNode): Set<string> {
	const names = new Set<string>();
	const body = program.body as AstNode[] | undefined;
	for (const statement of body ?? []) {
		if (statement.type !== 'ImportDeclaration') continue;
		const source = statement.source;
		if (!isNode(source) || typeof source.value !== 'string') continue;
		if (!/(?:^|\/)host\/services\/url(?:\.[cm]?[jt]s)?$/.test(source.value)) continue;
		for (const specifier of (statement.specifiers as AstNode[] | undefined) ?? []) {
			if (specifier.type !== 'ImportSpecifier') continue;
			const imported = specifier.imported;
			const importedName =
				isNode(imported) && typeof imported.name === 'string'
					? imported.name
					: typeof imported === 'string'
						? imported
						: undefined;
			const local = specifier.local;
			if (importedName === 'assetUrl' && isNode(local) && typeof local.name === 'string')
				names.add(local.name);
		}
	}
	return names;
}

function addPatternNames(pattern: unknown, names: Set<string>): void {
	if (!isNode(pattern)) return;
	switch (pattern.type) {
		case 'Identifier':
			if (typeof pattern.name === 'string') names.add(pattern.name);
			break;
		case 'ObjectPattern':
			for (const property of (pattern.properties as unknown[]) ?? []) {
				if (isNode(property) && property.type === 'Property')
					addPatternNames(property.value, names);
				else addPatternNames(property, names);
			}
			break;
		case 'ArrayPattern':
			for (const element of (pattern.elements as unknown[]) ?? []) addPatternNames(element, names);
			break;
		case 'RestElement':
			addPatternNames(pattern.argument, names);
			break;
		case 'AssignmentPattern':
			addPatternNames(pattern.left, names);
			break;
		case 'TSParameterProperty':
			addPatternNames(pattern.parameter, names);
			break;
	}
}

/** The names that `node` declares directly in its own lexical scope. */
function directDeclarations(node: AstNode): Set<string> {
	const names = new Set<string>();
	const addDeclarator = (declaration: unknown) => {
		if (!isNode(declaration) || declaration.type !== 'VariableDeclaration') return;
		for (const declarator of (declaration.declarations as unknown[]) ?? []) {
			if (isNode(declarator)) addPatternNames(declarator.id, names);
		}
	};
	const statements = (value: unknown): unknown[] =>
		Array.isArray(value) ? (value as unknown[]) : [];
	if (node.type === 'BlockStatement' || node.type === 'Program') {
		for (const statement of statements(node.body)) {
			if (!isNode(statement)) continue;
			if (statement.type === 'VariableDeclaration') {
				if (statement.kind !== 'var') addDeclarator(statement);
			} else if (
				(statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') &&
				isNode(statement.id)
			) {
				addPatternNames(statement.id, names);
			}
		}
	}
	if (node.type === 'SwitchCase') {
		for (const statement of statements(node.consequent)) {
			if (!isNode(statement)) continue;
			if (statement.type === 'VariableDeclaration') addDeclarator(statement);
			else if (
				(statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') &&
				isNode(statement.id)
			)
				addPatternNames(statement.id, names);
		}
	}
	if (
		node.type === 'FunctionDeclaration' ||
		node.type === 'FunctionExpression' ||
		node.type === 'ArrowFunctionExpression'
	) {
		for (const param of (node.params as unknown[]) ?? []) addPatternNames(param, names);
		if (isNode(node.id)) addPatternNames(node.id, names);
		// Hoisted var declarations in the function body belong to the function's scope.
		const collectVars = (child: unknown): void => {
			if (!isNode(child)) return;
			if (
				child.type === 'FunctionDeclaration' ||
				child.type === 'FunctionExpression' ||
				child.type === 'ArrowFunctionExpression'
			)
				return;
			if (child.type === 'VariableDeclaration' && child.kind === 'var') addDeclarator(child);
			for (const key of Object.keys(child)) {
				if (key === 'start' || key === 'end' || key === 'type' || key === 'loc') continue;
				const value = child[key];
				if (Array.isArray(value)) for (const item of value) collectVars(item);
				else collectVars(value);
			}
		};
		collectVars(node.body);
	}
	if (node.type === 'CatchClause') addPatternNames(node.param, names);
	if (
		node.type === 'ForStatement' ||
		node.type === 'ForInStatement' ||
		node.type === 'ForOfStatement'
	) {
		const init =
			node.type === 'ForStatement'
				? node.init
				: (node.left as AstNode | undefined)?.type === 'VariableDeclaration'
					? node.left
					: undefined;
		addDeclarator(init);
	}
	return names;
}

function isShadowed(name: string, ancestors: readonly AstNode[]): boolean {
	for (let i = ancestors.length - 1; i >= 0; i--) {
		const ancestor = ancestors[i] as AstNode;
		if (ancestor.type === 'Program') break;
		if (directDeclarations(ancestor).has(name)) return true;
	}
	return false;
}

/**
 * Replaces each `assetUrl('literal')` call with `new URL('literal', import.meta.url)`. Returns
 * undefined when the module has no such call.
 */
export function rewriteAssetUrlCalls(code: string, file = 'index.js'): string | undefined {
	const program = parse(code, file);
	if (program === undefined) return undefined;
	const names = assetUrlNames(program);
	if (names.size === 0) return undefined;
	const edits: { start: number; end: number; text: string }[] = [];
	walk(program, (node, ancestors) => {
		if (node.type !== 'CallExpression') return;
		const callee = node.callee;
		if (!isNode(callee) || callee.type !== 'Identifier' || typeof callee.name !== 'string') return;
		if (!names.has(callee.name) || isShadowed(callee.name, ancestors)) return;
		const args = node.arguments as AstNode[] | undefined;
		if (args?.length !== 1) return;
		const address = staticString(args[0]);
		if (address === undefined) return;
		edits.push({
			start: node.start,
			end: node.end,
			text: `new URL(${JSON.stringify(address)}, import.meta.url)`,
		});
	});
	if (edits.length === 0) return undefined;
	edits.sort((a, b) => b.start - a.start);
	let text = code;
	for (const { start, end, text: replacement } of edits)
		text = text.slice(0, start) + replacement + text.slice(end);
	return text;
}
