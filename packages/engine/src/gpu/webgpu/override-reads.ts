// The overrides that a WGSL entry point reads. Safari refuses a pipeline whose stage gets a value for
// an override that the stage's entry point never reads, with "Vertex library failed creation" or
// "Fragment library could not be created", so a pipeline gives each stage only the values it reads.
// A stage reads an override when its entry point, or a function that it calls at any depth, names
// it. Left-out lighting can remove a stage's only read, so the text read is the one that compiles.

import { blockEnd } from '../../shared/left-out';

/** A shader stage, as WGSL's entry point attribute names it. */
export type ShaderStage = 'vertex' | 'fragment' | 'compute';

/** The ids of the overrides that the `stage` entry point of `source` reads. */
export function overridesRead(
	source: string,
	stage: ShaderStage,
	entryPoint?: string,
): Set<number> {
	const read = new Set<number>();
	const ids = new Map<string, number>();
	for (const { 1: id, 2: name } of source.matchAll(/@id\((\d+)\)\s*override\s+(\w+)/g))
		ids.set(name as string, Number(id));
	if (ids.size === 0) return read;
	const bodies = new Map<string, string>();
	for (const { 1: name, index } of source.matchAll(/\bfn\s+(\w+)\s*\(/g)) {
		const open = source.indexOf('{', index);
		bodies.set(name as string, source.slice(open, blockEnd(source, open)));
	}
	const entry = entryPoint ?? new RegExp(`@${stage}\\b[^{;]*?\\bfn\\s+(\\w+)`).exec(source)?.[1];
	if (entry === undefined) return read;
	const seen = new Set([entry]);
	const queue = [entry];
	for (let name = queue.pop(); name !== undefined; name = queue.pop())
		for (const [word] of (bodies.get(name) ?? '').matchAll(/\b[A-Za-z_]\w*\b/g)) {
			const id = ids.get(word);
			if (id !== undefined) read.add(id);
			else if (bodies.has(word) && !seen.has(word)) {
				seen.add(word);
				queue.push(word);
			}
		}
	return read;
}

/** The values of `constants` that a stage which reads the overrides `read` takes, or undefined. */
export function readConstants(
	constants: Record<string, number> | undefined,
	read: () => ReadonlySet<number>,
): Record<string, number> | undefined {
	if (!constants) return undefined;
	const ids = read();
	const kept = Object.entries(constants).filter(([id]) => ids.has(Number(id)));
	return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}
