// Finds engine code that makes or keeps views of the engine's shared memory outside the rules of
// hard rule 20. Chrome counts each old buffer of a shared memory as a full copy of the memory, so a
// view that outlives a growth inflates the page's memory figure. One module makes every view, and
// an object that keeps views across calls says so and drops them when the memory grows. The check
// reads the TypeScript types, so it finds the memory however code names it:
//
// - Only the accessor module reads a WebAssembly memory's `buffer`, so no other code can make a view
//   of it.
// - No code makes a view of the buffer of a view that the accessor made: such a view would escape
//   the accessor too.
// - Only a class that implements the view holder interface, and registers with its memory, stores
//   the accessor's views on itself.
// - Only such a class stores on itself a view made around the buffer of another array, directly or
//   through a function that returns one. The other array may be one of the accessor's views that
//   reached the class through another object, where the types no longer say so. A view around the
//   buffer of an array that the class keeps itself, in a property or a constructor's parameter
//   property, passes: it keeps no buffer that the class's own array does not.
// - Only such a class stores on itself a view made around a buffer that it is given, such as the
//   memory's buffer handed to a method, since that buffer may be the memory's. A view around a
//   buffer that the class makes, or keeps itself, passes.
//
// A class stores a value on itself when it assigns it to a property or gives it as a property's
// initializer. Any view, or call that makes one, in such a value fails. It also stores a value when
// it assigns it to an element or a field of a property, or adds it to an array, a map or a set that
// a property holds. Such a value fails only when it is a view, an array of views or an object with a
// view in a property, since an element of a typed array takes numbers. A stored value of those
// kinds is followed through the locals that it names, to their initializers. A buffer taken from a
// view by destructuring, or through a local, counts as that view's buffer.
//
// The check cannot see these. The browser test finds them at run time, and the unit test that walks
// the scene after a growth finds them in what the scene reaches:
// - views inside an object that another object hands over, such as the scene's set of views, whose
//   types do not show that they view the memory;
// - a view that a closure keeps in a variable, such as one that a factory function makes;
// - a value that a local takes after its initializer, since only the initializer is followed.
import ts from 'typescript';

/** The module that makes every view of the engine's memory, from the engine's source folder. */
export const ACCESSOR_MODULE = 'shared/memory-views.ts';

/** The methods of the accessor and of the sketch's core that return views of the memory. */
const VIEW_METHODS = new Set(['view', 'heap', 'f32', 'f64', 'u32', 'i32']);
/** The classes whose view methods return views of the memory. */
const VIEW_CLASSES = new Set(['MemoryViews', 'CoreMemory']);
/** The interface of an object that keeps views and drops them when the memory grows. */
const HOLDER = 'ViewHolder';
/** The method of the holder interface that drops the views. */
const DROP = 'dropViews';
/** The call that registers a holder with its memory. */
const REGISTER = 'holdViews';
/** The typed array classes and `DataView`: the objects that view a buffer. */
const BUFFER_VIEW =
	/^(?:(?:Int8|Uint8|Uint8Clamped|Int16|Uint16|Float16|Int32|Uint32|Float32|Float64|BigInt64|BigUint64)Array|DataView)$/;
/** The operators that store a value on a property. */
const ASSIGNMENTS = new Set([
	ts.SyntaxKind.EqualsToken,
	ts.SyntaxKind.QuestionQuestionEqualsToken,
	ts.SyntaxKind.BarBarEqualsToken,
	ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

/** One place that breaks a rule: the file, its line, and what is wrong. */
export interface MemoryViewProblem {
	file: string;
	line: number;
	problem: string;
}

/** True when `type`, less null and undefined, is a WebAssembly memory. */
function isMemory(type: ts.Type, checker: ts.TypeChecker): boolean {
	const memory = checker.getNonNullableType(type);
	const symbol = memory.getSymbol() ?? memory.aliasSymbol;
	if (symbol?.getName() !== 'Memory') return false;
	return (symbol.getDeclarations() ?? []).some((declaration) => {
		const parent = declaration.parent;
		return ts.isModuleBlock(parent) && parent.parent.name.getText() === 'WebAssembly';
	});
}

/** True when `node` calls a method of the accessor or of the sketch's core that returns a view. */
function isViewCall(node: ts.Node, checker: ts.TypeChecker): node is ts.CallExpression {
	if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
	if (!VIEW_METHODS.has(node.expression.name.text)) return false;
	const method = checker.getSymbolAtLocation(node.expression.name);
	return (method?.getDeclarations() ?? []).some((declaration) => {
		const owner = declaration.parent;
		return ts.isClassDeclaration(owner) && VIEW_CLASSES.has(owner.name?.text ?? '');
	});
}

/**
 * True when `node`, outside nested functions, holds a call that returns a view. With `followed`,
 * each local that it names stands for its initializer, and `followed` holds the locals already read.
 */
function holdsViewCall(node: ts.Node, checker: ts.TypeChecker, followed?: Set<ts.Node>): boolean {
	if (isViewCall(node, checker)) return true;
	if (ts.isFunctionLike(node)) return false;
	const initializer = followed && localInitializer(node, checker, followed);
	if (initializer) return holdsViewCall(initializer, checker, followed);
	return (
		ts.forEachChild(node, (child) => holdsViewCall(child, checker, followed) || undefined) ?? false
	);
}

/**
 * The initializer of the local variable that `node` names, or undefined. `followed` holds the
 * variables already read, so each is read once.
 */
function localInitializer(
	node: ts.Node,
	checker: ts.TypeChecker,
	followed: Set<ts.Node>,
): ts.Expression | undefined {
	if (!ts.isIdentifier(node)) return undefined;
	const symbol =
		ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
			? checker.getShorthandAssignmentValueSymbol(node.parent)
			: checker.getSymbolAtLocation(node);
	const declaration = symbol?.valueDeclaration;
	if (
		declaration === undefined ||
		!ts.isVariableDeclaration(declaration) ||
		declaration.initializer === undefined ||
		followed.has(declaration)
	)
		return undefined;
	followed.add(declaration);
	return declaration.initializer;
}

/** True when `type`, less null and undefined, is a typed array or a `DataView`. */
function isBufferView(type: ts.Type, checker: ts.TypeChecker): boolean {
	const view = checker.getNonNullableType(type);
	return BUFFER_VIEW.test((view.getSymbol() ?? view.aliasSymbol)?.getName() ?? '');
}

/**
 * True when `node` makes a view around the buffer of an array that the class does not keep itself,
 * such as `new Int32Array(floats.buffer, floats.byteOffset, floats.length)`.
 */
function isViewAroundBuffer(node: ts.Node, checker: ts.TypeChecker): boolean {
	if (!ts.isNewExpression(node) || !isBufferView(checker.getTypeAtLocation(node), checker))
		return false;
	const buffer = node.arguments?.[0];
	if (buffer === undefined) return false;
	const source = viewOfBuffer(buffer, checker, new Set());
	if (source !== undefined) return !isOwnArray(source, checker);
	return isGivenBuffer(buffer, checker, new Set());
}

/** True when `type`, less null and undefined, is an `ArrayBuffer`, a `SharedArrayBuffer` or either. */
function isBuffer(type: ts.Type, checker: ts.TypeChecker): boolean {
	const buffer = checker.getNonNullableType(type);
	if (buffer.isUnion()) return buffer.types.every((member) => isBuffer(member, checker));
	const name = (buffer.getSymbol() ?? buffer.aliasSymbol)?.getName();
	return name === 'ArrayBuffer' || name === 'SharedArrayBuffer';
}

/**
 * True when `node` is a buffer that a method's parameter gives, such as the engine's memory handed
 * to each frame's replay: a later call may hand the buffer of a grown memory. A buffer that a local
 * holds stands for its initializer, and `followed` holds the locals already read. A constructor's
 * buffer, such as a shared block of figures, and one that a helper function turns into views, pass.
 */
function isGivenBuffer(
	node: ts.Expression,
	checker: ts.TypeChecker,
	followed: Set<ts.Node>,
): boolean {
	if (!isBuffer(checker.getTypeAtLocation(node), checker)) return false;
	if (
		ts.isAsExpression(node) ||
		ts.isSatisfiesExpression(node) ||
		ts.isNonNullExpression(node) ||
		ts.isParenthesizedExpression(node)
	)
		return isGivenBuffer(node.expression, checker, followed);
	const initializer = localInitializer(node, checker, followed);
	if (initializer) return isGivenBuffer(initializer, checker, followed);
	if (!ts.isIdentifier(node)) return false;
	const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
	return (
		declaration !== undefined &&
		ts.isParameter(declaration) &&
		ts.isMethodDeclaration(declaration.parent)
	);
}

/**
 * The view whose buffer `node` is, or undefined: `view` in `view.buffer`, in a local that holds
 * `view.buffer`, or in a local destructured as `const { buffer } = view`. `followed` holds the
 * locals already read.
 */
function viewOfBuffer(
	node: ts.Expression,
	checker: ts.TypeChecker,
	followed: Set<ts.Node>,
): ts.Expression | undefined {
	if (ts.isPropertyAccessExpression(node) && node.name.text === 'buffer')
		return isBufferView(checker.getTypeAtLocation(node.expression), checker)
			? node.expression
			: undefined;
	const initializer = localInitializer(node, checker, followed);
	if (initializer) return viewOfBuffer(initializer, checker, followed);
	const declaration = ts.isIdentifier(node)
		? checker.getSymbolAtLocation(node)?.valueDeclaration
		: undefined;
	if (
		declaration === undefined ||
		!ts.isBindingElement(declaration) ||
		!ts.isObjectBindingPattern(declaration.parent) ||
		(declaration.propertyName ?? declaration.name).getText() !== 'buffer'
	)
		return undefined;
	const holder = declaration.parent.parent;
	return ts.isVariableDeclaration(holder) &&
		holder.initializer !== undefined &&
		isBufferView(checker.getTypeAtLocation(holder.initializer), checker)
		? holder.initializer
		: undefined;
}

/**
 * True when `type`, less null and undefined, is a view, an array of views, or an object with a view
 * in a property: a value that keeps a view when stored.
 */
function holdsBufferView(type: ts.Type, checker: ts.TypeChecker): boolean {
	const value = checker.getNonNullableType(type);
	if (value.isUnion()) return value.types.some((member) => holdsBufferView(member, checker));
	if (isBufferView(value, checker)) return true;
	if (checker.isArrayType(value) || checker.isTupleType(value))
		return checker
			.getTypeArguments(value as ts.TypeReference)
			.some((element) => isBufferView(element, checker));
	if (value.getCallSignatures().length > 0) return false;
	return value.getProperties().some((property) => {
		const declaration = property.valueDeclaration;
		return (
			declaration !== undefined &&
			isBufferView(checker.getTypeOfSymbolAtLocation(property, declaration), checker)
		);
	});
}

/** True when `node` is an array that the class keeps: a property of `this`, or a parameter property. */
function isOwnArray(node: ts.Expression, checker: ts.TypeChecker): boolean {
	if (isOwnProperty(node)) return true;
	if (!ts.isIdentifier(node)) return false;
	const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
	return (
		declaration !== undefined &&
		ts.isParameter(declaration) &&
		ts.isParameterPropertyDeclaration(declaration, declaration.parent)
	);
}

/**
 * True when `node`, outside nested functions, makes a view around another array's buffer, or calls
 * a function whose returned value holds one. With `follow`, each local that it names stands for its
 * initializer. `seen` holds the functions and locals already followed.
 */
function holdsViewAroundBuffer(
	node: ts.Node,
	checker: ts.TypeChecker,
	follow = false,
	seen = new Set<ts.Node>(),
): boolean {
	if (isViewAroundBuffer(node, checker)) return true;
	if (ts.isFunctionLike(node)) return false;
	const initializer = follow && localInitializer(node, checker, seen);
	if (initializer) return holdsViewAroundBuffer(initializer, checker, follow, seen);
	if (ts.isCallExpression(node)) {
		const callee = checker.getResolvedSignature(node)?.declaration;
		if (callee !== undefined && !ts.isJSDocSignature(callee) && !seen.has(callee)) {
			seen.add(callee);
			if (
				returnedValues(callee).some((value) => holdsViewAroundBuffer(value, checker, follow, seen))
			)
				return true;
		}
	}
	return (
		ts.forEachChild(
			node,
			(child) => holdsViewAroundBuffer(child, checker, follow, seen) || undefined,
		) ?? false
	);
}

/** The values that a function returns: its expression body, or each of its return statements. */
function returnedValues(callee: ts.SignatureDeclaration): ts.Expression[] {
	const body = 'body' in callee ? callee.body : undefined;
	if (body === undefined) return [];
	if (!ts.isBlock(body)) return [body as ts.Expression];
	const values: ts.Expression[] = [];
	const find = (child: ts.Node): void => {
		if (ts.isFunctionLike(child)) return;
		if (ts.isReturnStatement(child) && child.expression) values.push(child.expression);
		ts.forEachChild(child, find);
	};
	ts.forEachChild(body, find);
	return values;
}

/** True when `node` is a property of `this`, such as `this.rows`. */
function isOwnProperty(node: ts.Node): boolean {
	return (
		(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
		node.expression.kind === ts.SyntaxKind.ThisKeyword
	);
}

/** True when `node` is a place that the class keeps: a property, or an element or field of one. */
function isOwnStore(node: ts.Node): boolean {
	return (
		isOwnProperty(node) ||
		((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
			isOwnProperty(node.expression))
	);
}

/** The methods of an array that keep their arguments, and the index of the first one kept. */
const ARRAY_ADDS = new Map([
	['push', 0],
	['unshift', 0],
	['splice', 2],
]);

/** A value that the class stores, and whether it goes into a property itself. */
interface Stored {
	readonly value: ts.Expression;
	/** True for an assignment to a property, or a property's initializer. */
	readonly property: boolean;
}

/**
 * The values that `node` stores on the class: the value of an assignment to a place that it keeps,
 * a property's initializer, or what a call adds to an array, a map or a set that a property holds.
 */
function storedValues(node: ts.Node, checker: ts.TypeChecker): readonly Stored[] {
	if (
		ts.isBinaryExpression(node) &&
		ASSIGNMENTS.has(node.operatorToken.kind) &&
		isOwnStore(node.left)
	)
		return [{ value: node.right, property: isOwnProperty(node.left) }];
	if (ts.isPropertyDeclaration(node))
		return node.initializer ? [{ value: node.initializer, property: true }] : [];
	if (
		!ts.isCallExpression(node) ||
		!ts.isPropertyAccessExpression(node.expression) ||
		!isOwnStore(node.expression.expression)
	)
		return [];
	const kept = checker.getNonNullableType(checker.getTypeAtLocation(node.expression.expression));
	const method = node.expression.name.text;
	const first = ARRAY_ADDS.get(method);
	const collection = kept.getSymbol()?.getName();
	const added =
		first !== undefined && checker.isArrayType(kept)
			? node.arguments.slice(first)
			: method === 'set' && (collection === 'Map' || collection === 'WeakMap')
				? node.arguments.slice(1, 2)
				: method === 'add' && (collection === 'Set' || collection === 'WeakSet')
					? node.arguments.slice(0, 1)
					: [];
	return added.map((value) => ({ value, property: false }));
}

/** True when `node` is a class that implements the holder interface and registers itself. */
function isHolder(node: ts.ClassLikeDeclaration): boolean {
	const implementsHolder = (node.heritageClauses ?? []).some(
		(clause) =>
			clause.token === ts.SyntaxKind.ImplementsKeyword &&
			clause.types.some((type) => type.expression.getText() === HOLDER),
	);
	let registers = false;
	const find = (child: ts.Node): void => {
		if (
			ts.isCallExpression(child) &&
			ts.isPropertyAccessExpression(child.expression) &&
			child.expression.name.text === REGISTER &&
			child.arguments[0]?.kind === ts.SyntaxKind.ThisKeyword
		)
			registers = true;
		else ts.forEachChild(child, find);
	};
	ts.forEachChild(node, find);
	return implementsHolder && registers;
}

/** True when the member's own doc comment holds the `@internal` tag. */
function isInternal(member: ts.Node): boolean {
	const file = member.getSourceFile();
	const ranges = ts.getLeadingCommentRanges(file.text, member.getFullStart()) ?? [];
	return ranges.some((range) => /@internal\b/.test(file.text.slice(range.pos, range.end)));
}

/**
 * The `dropViews` method of a class that marks it `@internal`, or undefined. The package build
 * strips such members, so the built declarations would keep the `implements` clause without the
 * method, and a consumer's type check would fail.
 */
function dropViewsMarkedInternal(node: ts.ClassLikeDeclaration): ts.MethodDeclaration | undefined {
	const drop = node.members.find(
		(member): member is ts.MethodDeclaration =>
			ts.isMethodDeclaration(member) && member.name.getText() === DROP,
	);
	return drop !== undefined && isInternal(drop) ? drop : undefined;
}

/** The problems of one source file. */
function problemsOf(file: ts.SourceFile, checker: ts.TypeChecker, accessor: boolean) {
	const problems: MemoryViewProblem[] = [];
	const add = (node: ts.Node, problem: string) =>
		problems.push({
			file: file.fileName,
			line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
			problem,
		});
	const holders: boolean[] = [];
	const visit = (node: ts.Node): void => {
		const isClass = ts.isClassLike(node);
		if (isClass) {
			const holder = isHolder(node);
			holders.push(holder);
			if (holder) {
				const drop = dropViewsMarkedInternal(node);
				if (drop !== undefined)
					add(
						drop,
						`${HOLDER} needs a public ${DROP}: remove its @internal tag, or the built declarations break a consumer's type check`,
					);
			}
		}
		if (!accessor) {
			const named =
				(ts.isPropertyAccessExpression(node) && node.name.text === 'buffer') ||
				(ts.isElementAccessExpression(node) &&
					ts.isStringLiteralLike(node.argumentExpression) &&
					node.argumentExpression.text === 'buffer');
			if (named && isMemory(checker.getTypeAtLocation(node.expression), checker))
				add(node, `reads a WebAssembly memory's buffer outside ${ACCESSOR_MODULE}`);
			if (
				ts.isBindingElement(node) &&
				ts.isObjectBindingPattern(node.parent) &&
				(node.propertyName ?? node.name).getText() === 'buffer' &&
				isMemory(checker.getTypeAtLocation(node.parent), checker)
			)
				add(node, `takes a WebAssembly memory's buffer outside ${ACCESSOR_MODULE}`);
			if (
				ts.isPropertyAccessExpression(node) &&
				node.name.text === 'buffer' &&
				isViewCall(node.expression, checker)
			)
				add(node, "reads the buffer of the accessor's view, which makes views around it");
			for (const { value, property } of holders.at(-1) ? [] : storedValues(node, checker)) {
				// A value that keeps a view is followed through the locals that it names. Other values
				// are judged only where they go into a property itself.
				const follow = holdsBufferView(checker.getTypeAtLocation(value), checker);
				if (!follow && !property) continue;
				if (holdsViewCall(value, checker, follow ? new Set() : undefined))
					add(
						node,
						`keeps a view of the memory in a class that does not implement ${HOLDER} and call ${REGISTER}(this)`,
					);
				else if (holdsViewAroundBuffer(value, checker, follow))
					add(
						node,
						`keeps a view around another array's buffer, which may be the memory's, in a class that does not implement ${HOLDER} and call ${REGISTER}(this)`,
					);
			}
		}
		ts.forEachChild(node, visit);
		if (isClass) holders.pop();
	};
	visit(file);
	return problems;
}

/**
 * The places in `program`'s files under `sourceRoot` that break the rules, test files left out. The
 * accessor module at `sourceRoot`'s `ACCESSOR_MODULE` may read the memory's buffer.
 */
export function memoryViewProblems(program: ts.Program, sourceRoot: string): MemoryViewProblem[] {
	const checker = program.getTypeChecker();
	const root = sourceRoot.endsWith('/') ? sourceRoot : `${sourceRoot}/`;
	return program
		.getSourceFiles()
		.filter((file) => file.fileName.startsWith(root) && !/\.test\.ts$/.test(file.fileName))
		.flatMap((file) => problemsOf(file, checker, file.fileName === `${root}${ACCESSOR_MODULE}`));
}
