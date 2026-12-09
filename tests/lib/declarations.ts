// A check of hand-written declaration files against the plain JavaScript modules beside them.
import { join } from 'node:path';
import ts from 'typescript';

/**
 * The faults between each module `<name>.js` of `folder` and its declaration file `<name>.d.ts`:
 * a type that does not fit one way or the other, and a value that one exports and the other does
 * not. The check reads each module under another name beside its declaration file, so the
 * module's own annotations still name the declaration files' types, and TypeScript gives the
 * module's types rather than the declaration's. A module's imports of the other modules of
 * `names` read those modules in turn. `planted` replaces the text of files of the folder, by file
 * name, for the check alone.
 */
export function declarationFaults(
	folder: URL,
	names: readonly string[],
	planted: Readonly<Record<string, string>> = {},
): string[] {
	const path = folder.pathname;
	const options: ts.CompilerOptions = {
		allowJs: true,
		strict: true,
		noEmit: true,
		skipLibCheck: true,
		target: ts.ScriptTarget.ES2023,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		lib: ['lib.es2024.d.ts'],
		types: [],
	};
	const written = (name: string) => join(path, `${name}.written.js`);
	const check = (name: string) => join(path, `${name}.check.ts`);
	const files = new Map<string, string>();
	for (const [file, text] of Object.entries(planted)) files.set(join(path, file), text);
	const neighbors = new Set(names);
	for (const name of names) {
		const code =
			files.get(join(path, `${name}.js`)) ?? ts.sys.readFile(join(path, `${name}.js`)) ?? '';
		files.set(
			written(name),
			code.replaceAll(/from '\.\/([\w-]+)\.js'/g, (found, neighbor: string) =>
				neighbors.has(neighbor) ? `from './${neighbor}.written.js'` : found,
			),
		);
		files.set(
			check(name),
			`import * as written from './${name}.written.js';\nimport type * as declared from './${name}';\nexport const forward: typeof declared = written;\nexport const back: typeof written = {} as typeof declared;\n`,
		);
	}
	const host = ts.createCompilerHost(options);
	const { fileExists, getSourceFile, readFile } = host;
	host.fileExists = (name) => files.has(name) || fileExists.call(host, name);
	host.readFile = (name) => files.get(name) ?? readFile.call(host, name);
	host.getSourceFile = (name, version, onError, fresh) => {
		const text = files.get(name);
		if (text === undefined) return getSourceFile.call(host, name, version, onError, fresh);
		return ts.createSourceFile(name, text, version, true);
	};
	const program = ts.createProgram({ rootNames: names.map(check), options, host });
	const checker = program.getTypeChecker();
	const faults = names.flatMap((name) =>
		program
			.getSemanticDiagnostics(program.getSourceFile(check(name)))
			.map((found) => `${name}: ${ts.flattenDiagnosticMessageText(found.messageText, ' ')}`),
	);
	/** The values that a module exports, by name. */
	const values = (file: string) => {
		const source = program.getSourceFile(file);
		const symbol = source && checker.getSymbolAtLocation(source);
		if (!symbol) return [];
		return checker
			.getExportsOfModule(symbol)
			.filter((found) => {
				const target = found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
				return (target.flags & ts.SymbolFlags.Value) !== 0;
			})
			.map((found) => found.name)
			.sort();
	};
	for (const name of names) {
		const module = values(written(name));
		const declared = values(join(path, `${name}.d.ts`));
		for (const value of declared)
			if (!module.includes(value)) faults.push(`${name}: the module does not export ${value}`);
		for (const value of module)
			if (!declared.includes(value)) faults.push(`${name}: the declarations leave out ${value}`);
	}
	return faults;
}
