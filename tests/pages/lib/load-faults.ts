// The words that tell how a module reached a page broken, shared by the test pages, which note
// them in their trails, and the runner, which reads them. The module has no side effects, so the
// runner can import it.

/** The trail's words for a worker whose script, or a module that it imports, did not load. */
export const WORKER_NOT_LOADED = 'failed: its script or a file it imports did not load';

/**
 * A browser's message for a module that a thread read without an export that its importer names,
 * with the module and the export. Firefox writes "The requested module '<address>' doesn't provide
 * an export named: '<name>'", and Chrome "does not provide an export named '<name>'" with the
 * module as its importer wrote it.
 */
export const MISSING_EXPORT =
	/The requested module '([^']+)' (?:doesn't|does not) provide an export named:? '([\w$]+)'/;

/** A module that a thread read without an export that its importer names, by its address. */
export interface MissingExport {
	url: string;
	name: string;
}

/** The module and the export that a message names as missing, when it names a full address. */
export function missingExport(message: string): MissingExport | undefined {
	const match = MISSING_EXPORT.exec(message);
	if (!match || !/^https?:\/\//.test(match[1] as string)) return undefined;
	return { url: match[1] as string, name: match[2] as string };
}

/**
 * Whether a module's text, as the dev server sends it, exports `name`: as a declaration, or as an
 * entry of an export list, where the name after `as` is the one exported.
 */
export function exportsName(text: string, name: string): boolean {
	const id = `(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`;
	return new RegExp(
		`\\bexport\\s+(?:async\\s+)?(?:function\\s*\\*?|class|const|let|var)\\s+${id}|\\bexport\\s*\\{(?:[^}]*?(?:,|\\bas))?\\s*${id}\\s*[,}]`,
	).test(text);
}

/**
 * A note of the copy that the browser keeps of a module that a thread read without an export: its
 * size, and whether its text holds the export. A copy without the export shows that the thread
 * read the browser's kept copy, not the server's answer. Read from the browser's cache alone, so
 * the lookup itself downloads nothing.
 */
export async function keptCopyNote({ url, name }: MissingExport): Promise<string> {
	try {
		const response = await fetch(url, { cache: 'only-if-cached', mode: 'same-origin' });
		const bytes = new Uint8Array(await response.arrayBuffer());
		const holds = exportsName(new TextDecoder().decode(bytes), name) ? 'holds' : 'lacks';
		return `the browser keeps ${bytes.length} bytes of ${url} (status ${response.status}), and the copy ${holds} the export ${name}`;
	} catch (e) {
		return `the browser keeps no copy of ${url} (${(e as Error).message})`;
	}
}
