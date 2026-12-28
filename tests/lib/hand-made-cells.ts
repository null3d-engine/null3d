// Finds a spec that pairs the thread modes with GPU paths by hand. Such a spec runs 10 or 15 cells
// where `modeCells()` of `matrix.ts` gives 7 or 8, and a new GPU path or thread mode never reaches
// it. Three shapes fail: a loop over the modes and a loop over the paths, one inside the other, also
// where a function of the spec holds the inner one; such a function called for two paths; and a list
// that spreads the modes beside the name of a second path. A loop is a `for`, or a call of `map`,
// `flatMap` or `forEach`. A list that names three modes' switches by hand counts as the modes.
import ts from 'typescript';

/** The exports of `engine-checks.ts` that list the thread modes. */
const MODE_LISTS = new Set(['ENGINE_MODES', 'THREADED_MODES']);
/** The calls that run a function for each item of a list. */
const LOOP_CALLS = new Set(['map', 'flatMap', 'forEach']);
/** The switches that ask for a thread mode, as a spec that lists the modes by hand writes them. */
const MODE_SWITCH = /\b(latency=low|threads=off|render=main|sketch-thread=main)\b/;
/** The fewest items with such a switch that make a list one of the thread modes. */
const LEAST_SWITCHED = 3;
/** A GPU path's name at the start of a text, or after `gpu=` in one. */
const PATH_NAME = /(?:^|\bgpu=)(webgpu-compat|webgpu|webgl2|compat)\b/gi;

type Values = ReadonlyMap<string, ts.Expression>;

/** The names that a file gives to its values and its functions, and those of the mode lists. */
function readNames(source: ts.SourceFile) {
	const values = new Map<string, ts.Expression>();
	const functions = new Map<string, ts.Node>();
	const modes = new Set(MODE_LISTS);
	const visit = (node: ts.Node) => {
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
			const { initializer } = node;
			if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
				functions.set(node.name.text, initializer);
			// Of two values with one name, the one at the top of the file wins.
			else if (node.parent.parent.parent === source || !values.has(node.name.text))
				values.set(node.name.text, initializer);
		}
		if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
		if (ts.isImportSpecifier(node) && MODE_LISTS.has((node.propertyName ?? node.name).text))
			modes.add(node.name.text);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return { values, functions, modes };
}

/**
 * Whether an expression gives a list of thread modes: a mode list, a part or a copy of one, such as
 * `ENGINE_MODES.filter(...)`, a list that spreads one or names the modes' switches, or a constant
 * that holds any of these. `ENGINE_MODES[0]` is one mode.
 */
function listsModes(
	node: ts.Node,
	values: Values,
	modes: Set<string>,
	seen = new Set<string>(),
): boolean {
	const lists = (at: ts.Node) => listsModes(at, values, modes, seen);
	if (ts.isIdentifier(node)) {
		if (modes.has(node.text)) return true;
		const value = seen.has(node.text) ? undefined : values.get(node.text);
		seen.add(node.text);
		return value !== undefined && lists(value);
	}
	if (ts.isPropertyAccessExpression(node)) return MODE_LISTS.has(node.name.text);
	if (
		ts.isAsExpression(node) ||
		ts.isSatisfiesExpression(node) ||
		ts.isParenthesizedExpression(node)
	)
		return lists(node.expression);
	if (ts.isCallExpression(node))
		return (
			(ts.isPropertyAccessExpression(node.expression) && lists(node.expression.expression)) ||
			node.arguments.some(lists)
		);
	if (ts.isArrayLiteralExpression(node))
		return (
			node.elements.filter((item) => MODE_SWITCH.test(item.getText())).length >= LEAST_SWITCHED ||
			node.elements.some((item) => ts.isSpreadElement(item) && lists(item.expression))
		);
	return false;
}

/** The GPU paths that the texts and the property names of an expression give. */
function pathsIn(node: ts.Node, values: Values, seen = new Set<string>()): Set<string> {
	const found = new Set<string>();
	const visit = (at: ts.Node) => {
		const text =
			ts.isStringLiteralLike(at) || ts.isTemplateHead(at)
				? at.text
				: ts.isPropertyAssignment(at) && ts.isIdentifier(at.name)
					? at.name.text
					: '';
		for (const [, name] of text.matchAll(PATH_NAME))
			found.add((name as string).toLowerCase().replace('webgpu-compat', 'compat'));
		if (ts.isIdentifier(at) && !seen.has(at.text)) {
			const value = values.get(at.text);
			seen.add(at.text);
			if (value) for (const name of pathsIn(value, values, seen)) found.add(name);
		}
		// A member's name, such as the `query` of `run.query`, is no value of the file.
		if (ts.isPropertyAccessExpression(at)) visit(at.expression);
		else ts.forEachChild(at, visit);
	};
	visit(node);
	return found;
}

/** The list that a node loops over, or undefined for a node that is no loop. */
function loopedList(node: ts.Node): ts.Expression | undefined {
	if (ts.isForOfStatement(node)) return node.expression;
	// A loop by index names the list in its end, `k < LIST.length`.
	if (ts.isForStatement(node) && node.condition && ts.isBinaryExpression(node.condition)) {
		const { right } = node.condition;
		return ts.isPropertyAccessExpression(right) && right.name.text === 'length'
			? right.expression
			: undefined;
	}
	if (
		ts.isCallExpression(node) &&
		ts.isPropertyAccessExpression(node.expression) &&
		LOOP_CALLS.has(node.expression.name.text)
	)
		return node.expression.expression;
	return undefined;
}

/** What a node loops over: the modes, two GPU paths or more, or both in one list. */
interface Loops {
	modes: boolean;
	paths: boolean;
}

/** The lines of a spec that pair the thread modes with two GPU paths or more by hand. */
export function handMadeCellLines(file: string, text: string): number[] {
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const { values, functions, modes } = readNames(source);
	const lines = new Set<number>();
	const flag = (node: ts.Node) =>
		lines.add(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);

	const loopsOf = (node: ts.Node): Loops => {
		const list = loopedList(node);
		return {
			modes: list !== undefined && listsModes(list, values, modes),
			paths: list !== undefined && pathsIn(list, values).size > 1,
		};
	};
	/** What the loops inside a named function run over, and those of the functions that it uses. */
	const insideOf = (name: string, seen = new Set<string>()): Loops => {
		const inside: Loops = { modes: false, paths: false };
		const add = (loops: Loops) => {
			inside.modes ||= loops.modes;
			inside.paths ||= loops.paths;
		};
		const visit = (node: ts.Node) => {
			add(loopsOf(node));
			if (ts.isIdentifier(node) && functions.has(node.text) && !seen.has(node.text))
				add(insideOf(node.text, seen));
			ts.forEachChild(node, visit);
		};
		seen.add(name);
		visit(functions.get(name) as ts.Node);
		return inside;
	};
	/** The paths that the calls of each function name so far. */
	const called = new Map<string, Set<string>>();

	const visit = (node: ts.Node, around: Loops) => {
		if (
			ts.isArrayLiteralExpression(node) &&
			node.elements.some((item) => ts.isSpreadElement(item)) &&
			listsModes(node, values, modes) &&
			pathsIn(node, values).size > 1
		)
			flag(node);
		if (ts.isIdentifier(node) && functions.has(node.text)) {
			const inside = insideOf(node.text);
			if ((inside.modes && around.paths) || (inside.paths && around.modes)) flag(node);
			if (inside.modes && ts.isCallExpression(node.parent) && node.parent.expression === node) {
				const paths = node.parent.arguments.flatMap((item) => [...pathsIn(item, values)]);
				const all = new Set([...(called.get(node.text) ?? []), ...paths]);
				called.set(node.text, all);
				if (paths.length > 0 && all.size > 1) flag(node);
			}
		}
		const own = loopsOf(node);
		if ((own.modes && own.paths) || (own.modes && around.paths) || (own.paths && around.modes))
			flag(node);
		ts.forEachChild(node, (child) =>
			visit(child, { modes: around.modes || own.modes, paths: around.paths || own.paths }),
		);
	};
	visit(source, { modes: false, paths: false });
	return [...lines].sort((a, b) => a - b);
}
