// The part of a WGSL module that one entry point uses. A browser compiles each stage of a pipeline
// apart, and Safari keeps what it compiled by the stage's own code, but numbers that code through
// the whole module. A line that only the vertex stage reads then makes a pixel stage new that is
// the same as before, and a large one takes a phone about a second. A module that holds one entry
// point's code alone keeps the stage equal wherever its own code is equal (D-526).

/** The name that a module-scope item declares, in the line that declares it. */
const DECLARED =
	/^(?:@\w+(?:\([^)]*\))?\s+)*(?:fn|struct|alias|const|override|var(?:<[^>]*>)?)\s+(\w+)/;
/** A line that sets up the whole module, which every part keeps. */
const DIRECTIVE = /^(?:enable|requires|diagnostic)\b/;

/**
 * The items of `source` at module scope, each with its attributes and its name, in order, or
 * undefined where a text is not laid out as naga writes it: each item starts at the margin, names
 * itself in its first line after its attributes, and ends its last line with a bracket or a
 * semicolon.
 */
function itemsOf(source: string): { name: string | undefined; text: string }[] | undefined {
	const items = [];
	let attributes = '';
	// Only a closing bracket stands at the margin otherwise.
	for (const piece of source.split(/\n(?=[^\s})])/)) {
		const text = attributes + piece;
		const name = DECLARED.exec(piece)?.[1];
		if (name === undefined && /^@[^{};]*$/.test(piece)) {
			attributes = `${text}\n`;
			continue;
		}
		if (!/[;}]\s*$/.test(piece) || (name === undefined && !DIRECTIVE.test(piece))) return undefined;
		attributes = '';
		items.push({ name, text });
	}
	return attributes ? undefined : items;
}

/**
 * The part of `source`, a module that naga wrote, that its entry point `entry` uses, in the
 * module's order: the entry point, and each item that it or an item it uses names. The numbers
 * that naga adds to repeated names count through a whole module, so the part's names are numbered
 * again. The text then depends on the part alone. A module that is laid out in another way, that
 * repeats a name or that lacks the entry point stays whole.
 */
export function entryPart(source: string, entry: string): string {
	const items = itemsOf(source);
	const waiting = new Map<string, string>();
	let named = 0;
	for (const { name, text } of items ?? [])
		if (name !== undefined) {
			named++;
			waiting.set(name, text);
		}
	if (!items || !waiting.has(entry) || waiting.size < named) return source;
	const queue = [entry];
	for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
		const text = waiting.get(name);
		if (text === undefined) continue;
		waiting.delete(name);
		for (const [word] of text.matchAll(/[A-Za-z_]\w*/g)) if (waiting.has(word)) queue.push(word);
	}
	const numbered = new Map<string, string>();
	return items
		.filter(({ name }) => name === undefined || !waiting.has(name))
		.map(({ text }) => text)
		.join('\n')
		.replace(/\b([A-Za-z]\w*_)\d+\b/g, (word, base: string) => {
			let name = numbered.get(word);
			if (name === undefined) {
				name = `${base}${numbered.size}`;
				numbered.set(word, name);
			}
			return name;
		});
}
