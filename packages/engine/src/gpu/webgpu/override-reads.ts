// The overrides that a WGSL entry point reads. Safari refuses a pipeline whose stage gets a value for
// an override that the stage's entry point never reads, with "Vertex library failed creation" or
// "Fragment library could not be created", so a pipeline gives each stage only the values it reads.
// A stage reads the overrides that its part of the shader holds (`entry-part.ts`). Left-out lighting
// can remove a stage's only read, so the text read is the one that compiles.

/** The ids of the overrides that `part` reads, the text of what one entry point uses. */
export function overridesOf(part: string): Set<number> {
	return new Set(Array.from(part.matchAll(/@id\((\d+)\)\s*override\b/g), ([, id]) => Number(id)));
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
