// The command-line interface of a package's command, for the API snapshot (tools/lib/api-surface.ts):
// each command with the options that it takes, the tools that its agent server offers with their
// input, and the settings of its config file. The compiler reads them from the source, where the
// command-line tool keeps each one in a table:
// - A command table is a top-level `const COMMANDS` object, whose entries load a module with
//   `import('./name.js')`. A command module that holds such a table has subcommands.
// - An option table is the second argument of a call to `readOptions` or `readArguments`, in a
//   command's module or in a module that it imports. `readArguments` with `true` as its third
//   argument takes arguments beside the options. A command reads one option table: subcommands
//   that the code told apart by testing a word would leave those words out of the snapshot.
// - An agent tool is a call with the tool's name and a configuration that holds an `inputSchema`.
// - The config file is the one that a module's `CONFIG_FILE` names, with the `SETTINGS` list of
//   that module.
// A command that holds neither subcommands nor an option table stops the check, and so does one
// that reads more than one table, so a change to these forms shows at once rather than leaving a
// command or a word out.
import { relative, sep } from 'node:path';
import ts from 'typescript';

/** The functions that read a command's options from its option table. */
const PARSERS = new Set(['readOptions', 'readArguments']);

/** Text in a fixed order that does not depend on the locale. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** An expression without the parentheses, casts and JSDoc types around it. */
function unwrapped(node: ts.Expression): ts.Expression {
	let inner = node;
	while (
		ts.isParenthesizedExpression(inner) ||
		ts.isAsExpression(inner) ||
		ts.isSatisfiesExpression(inner) ||
		ts.isTypeAssertionExpression(inner)
	)
		inner = inner.expression;
	return inner;
}

/** The text of a property's name, when it is a plain name or a string. */
function keyOf(property: ts.ObjectLiteralElementLike): string | undefined {
	const name = property.name;
	return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;
}

/** The initializer of a top-level variable of `file` named `name`. */
function topLevel(file: ts.SourceFile, name: string): ts.Expression | undefined {
	for (const statement of file.statements) {
		if (!ts.isVariableStatement(statement)) continue;
		for (const declaration of statement.declarationList.declarations)
			if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
				return declaration.initializer && unwrapped(declaration.initializer);
	}
	return undefined;
}

/** Every node under `node` that `test` accepts, in source order. */
function findAll<T extends ts.Node>(node: ts.Node, test: (n: ts.Node) => n is T): T[] {
	const found: T[] = [];
	const visit = (child: ts.Node): void => {
		if (test(child)) found.push(child);
		ts.forEachChild(child, visit);
	};
	visit(node);
	return found;
}

/** A call of `import('<module>')`. */
const isImportCall = (node: ts.Node): node is ts.CallExpression =>
	ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;

/** What reading one package's command needs: its program and its folder. */
interface Reader {
	readonly root: string;
	readonly program: ts.Program;
	readonly checker: ts.TypeChecker;
	/** The package's folder, ending in a separator. */
	readonly folder: string;
}

/** A file of the package, not one of its dependencies. */
const inPackage = (reader: Reader, file: string) =>
	file.startsWith(reader.folder) && !file.includes(`${sep}node_modules${sep}`);

/** A file's path from the repository's root, for messages. */
const shown = (reader: Reader, file: string) => relative(reader.root, file);

/** The module that `specifier` names from `from`, when the program holds it. */
function moduleAt(
	reader: Reader,
	from: ts.SourceFile,
	specifier: string,
): ts.SourceFile | undefined {
	const options = reader.program.getCompilerOptions();
	const found = ts.resolveModuleName(specifier, from.fileName, options, ts.sys).resolvedModule;
	return found && reader.program.getSourceFile(found.resolvedFileName);
}

/** The modules of the package that `file` imports by name, not on demand. */
function staticImports(reader: Reader, file: ts.SourceFile): ts.SourceFile[] {
	const modules: ts.SourceFile[] = [];
	for (const statement of file.statements) {
		const specifier =
			(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
			statement.moduleSpecifier;
		if (!specifier || !ts.isStringLiteral(specifier)) continue;
		const module = moduleAt(reader, file, specifier.text);
		if (module && inPackage(reader, module.fileName)) modules.push(module);
	}
	return modules;
}

/** The commands that `file`'s command table names, each with the module that it loads. */
function commandTable(reader: Reader, file: ts.SourceFile): Map<string, ts.SourceFile> | undefined {
	const table = topLevel(file, 'COMMANDS');
	if (!table) return undefined;
	if (!ts.isObjectLiteralExpression(table))
		throw new Error(`COMMANDS in ${shown(reader, file.fileName)} is not an object of commands`);
	const commands = new Map<string, ts.SourceFile>();
	for (const property of table.properties) {
		const name = keyOf(property);
		const [load] = findAll(property, isImportCall);
		const specifier = load?.arguments[0];
		const module =
			specifier && ts.isStringLiteral(specifier)
				? moduleAt(reader, file, specifier.text)
				: undefined;
		if (!name || !module)
			throw new Error(
				`a command in ${shown(reader, file.fileName)} has no name, or loads no module with import('./name.js')`,
			);
		commands.set(name, module);
	}
	return commands;
}

/** The first command table that `bin` or a module that it imports holds. */
function rootTable(reader: Reader, bin: ts.SourceFile): Map<string, ts.SourceFile> {
	const seen = new Set<string>();
	const queue = [bin];
	for (let file = queue.shift(); file; file = queue.shift()) {
		if (seen.has(file.fileName)) continue;
		seen.add(file.fileName);
		const table = commandTable(reader, file);
		if (table) return table;
		queue.push(...staticImports(reader, file));
	}
	throw new Error(
		`${shown(reader, bin.fileName)} and the modules that it imports hold no COMMANDS table`,
	);
}

/** A command that takes options: its words after the command's name, and its module. */
interface Command {
	readonly words: string;
	readonly module: ts.SourceFile;
}

/** The commands under `table`, with the subcommands of each command that has a table of its own. */
function commandsOf(
	reader: Reader,
	table: ReadonlyMap<string, ts.SourceFile>,
	words: string,
	modules: Set<string>,
): Command[] {
	const commands: Command[] = [];
	for (const [name, module] of table) {
		modules.add(module.fileName);
		const path = `${words} ${name}`;
		const sub = commandTable(reader, module);
		if (sub) commands.push(...commandsOf(reader, sub, path, modules));
		else commands.push({ words: path, module });
	}
	return commands;
}

/** A type's text, in full. */
const typeText = (reader: Reader, type: ts.Type) =>
	reader.checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);

/** True for the type of one fixed value, such as `"3"`, `false` or `2`. */
const isLiteral = (type: ts.Type) =>
	type.isLiteral() || (type.flags & ts.TypeFlags.BooleanLiteral) !== 0;

/**
 * One option of a table, as `--name, -n: string, repeatable = "x"`. A default shows only when the
 * table fixes its value; one that the code works out has no single value to show.
 */
function optionLine(reader: Reader, option: ts.Symbol, at: ts.Node): string {
	const settings = reader.checker.getTypeOfSymbolAtLocation(option, at);
	const setting = (key: string) => {
		const found = settings.getProperty(key);
		return found && reader.checker.getTypeOfSymbolAtLocation(found, at);
	};
	const text = (key: string) => {
		const type = setting(key);
		return type && typeText(reader, type).replace(/"/g, '');
	};
	const short = text('short');
	const fallback = setting('default');
	return [
		`\t--${option.name}`,
		short ? `, -${short}` : '',
		`: ${text('type') ?? 'unknown'}`,
		text('multiple') === 'true' ? ', repeatable' : '',
		fallback && isLiteral(fallback) ? ` = ${typeText(reader, fallback)}` : '',
	].join('');
}

/**
 * The option table of `command`: the call to a parser in its module, or in a module of the package
 * that it imports which is no command's own. The parser's own module reads a table that its caller
 * gives, so its calls are not tables. A command that reads no table, or more than one, stops the
 * check.
 */
function optionTable(reader: Reader, command: Command, commands: ReadonlySet<string>): string {
	const calls: ts.CallExpression[] = [];
	const seen = new Set<string>();
	const queue = [command.module];
	for (let file = queue.shift(); file; file = queue.shift()) {
		if (seen.has(file.fileName)) continue;
		seen.add(file.fileName);
		for (const call of findAll(file, ts.isCallExpression)) {
			let callee = ts.isIdentifier(call.expression)
				? reader.checker.getSymbolAtLocation(call.expression)
				: undefined;
			if (callee && callee.flags & ts.SymbolFlags.Alias)
				callee = reader.checker.getAliasedSymbol(callee);
			const declared = callee?.declarations?.[0]?.getSourceFile().fileName;
			if (callee && PARSERS.has(callee.name) && declared !== file.fileName && call.arguments[1])
				calls.push(call);
		}
		for (const module of staticImports(reader, file))
			if (!commands.has(module.fileName)) queue.push(module);
	}
	const words = command.words.trim();
	// A table that two calls read, such as one module's OPTIONS, is one table.
	const tables = new Set(
		calls.map((call) => {
			const table = call.arguments[1] as ts.Expression;
			return (ts.isIdentifier(table) && reader.checker.getSymbolAtLocation(table)) || table;
		}),
	);
	const [call] = calls;
	if (!call)
		throw new Error(
			`${words} has neither subcommands nor an option table that the snapshot can read`,
		);
	if (tables.size > 1)
		throw new Error(
			`${words} reads ${tables.size} option tables. Name its subcommands in a COMMANDS table, as the assets command does, so that the snapshot records the words that users type.`,
		);
	const [, table, positionals] = call.arguments as unknown as ts.Expression[];
	const takes =
		positionals !== undefined &&
		typeText(reader, reader.checker.getTypeAtLocation(positionals)) === 'true';
	const options = reader.checker
		.getTypeAtLocation(table as ts.Expression)
		.getProperties()
		.sort((a, b) => compareText(a.name, b.name))
		.map((option) => optionLine(reader, option, call));
	return [`${words}${takes ? ' <arguments>' : ''}`, ...options].join('\n');
}

/** The tools of the package's agent server, each with the input that it takes. */
function agentTools(reader: Reader): string[] {
	const tools: string[] = [];
	for (const file of reader.program.getSourceFiles()) {
		if (!inPackage(reader, file.fileName) || file.isDeclarationFile) continue;
		for (const call of findAll(file, ts.isCallExpression)) {
			const [name, config] = call.arguments;
			if (!name || !ts.isStringLiteral(name) || !config || !ts.isObjectLiteralExpression(config))
				continue;
			const input = config.properties.find((p) => keyOf(p) === 'inputSchema');
			if (!input || !ts.isPropertyAssignment(input)) continue;
			const fields = reader.checker
				.getTypeAtLocation(input.initializer)
				.getProperties()
				.sort((a, b) => compareText(a.name, b.name))
				.map(
					(field) =>
						`\t${field.name}: ${typeText(reader, reader.checker.getTypeOfSymbolAtLocation(field, input))}`,
				);
			tools.push([name.text, ...fields].join('\n'));
		}
	}
	return tools.sort(compareText);
}

/** The config file that the package reads, with the settings of each test that it lists. */
function configSettings(reader: Reader): { file: string; settings: string[] } | undefined {
	for (const file of reader.program.getSourceFiles()) {
		if (!inPackage(reader, file.fileName) || file.isDeclarationFile) continue;
		const name = topLevel(file, 'CONFIG_FILE');
		if (!name || !ts.isStringLiteral(name)) continue;
		const list = topLevel(file, 'SETTINGS');
		if (
			!list ||
			!ts.isArrayLiteralExpression(list) ||
			!list.elements.every((element) => ts.isStringLiteral(element))
		)
			throw new Error(
				`${shown(reader, file.fileName)} names the config file ${name.text}, and holds no SETTINGS list of names`,
			);
		const settings = list.elements.map((element) => (element as ts.StringLiteral).text);
		return { file: name.text, settings: settings.sort(compareText) };
	}
	return undefined;
}

/**
 * The command-line interface of the command `name`, whose bin module is `bin`, in the package at
 * `folder`, as the snapshot shows it. `program` reads the package's source from `bin`.
 */
export function renderCommands(
	root: string,
	program: ts.Program,
	folder: string,
	name: string,
	bin: string,
): string {
	const reader: Reader = {
		root,
		program,
		checker: program.getTypeChecker(),
		folder: folder.endsWith(sep) ? folder : `${folder}${sep}`,
	};
	const start = program.getSourceFile(bin);
	if (!start) throw new Error(`${shown(reader, bin)} is not in the compiler's program`);
	const modules = new Set<string>();
	const commands = commandsOf(reader, rootTable(reader, start), name, modules);
	const tables = commands.map((command) => optionTable(reader, command, modules)).sort(compareText);
	const parts = [
		`// The ${name} command: each command, with the options that it takes\n\n${tables.join('\n')}`,
	];
	const tools = agentTools(reader);
	if (tools.length > 0)
		parts.push(
			`// The tools of its agent server, each with the input that it takes\n\n${tools.join('\n')}`,
		);
	const config = configSettings(reader);
	if (config)
		parts.push(
			`// The settings of a test in the "tests" list of ${config.file}\n\n${config.settings.join('\n')}`,
		);
	return parts.join('\n\n');
}
