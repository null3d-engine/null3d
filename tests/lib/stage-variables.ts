// Counts the variables that a WGSL shader passes from its vertex stage to its fragment stage, as
// WebGPU counts them against maxInterStageShaderVariables: each location, and in the fragment stage
// each built-in value that takes a place of its own.

/** The fragment built-ins that WebGPU counts as variables between the stages. */
const COUNTED_BUILTINS =
	/@builtin\((front_facing|sample_mask|sample_index|primitive_index|subgroup_invocation_id|subgroup_size)\)/g;
/** The places that clip distances take, at their most. */
const CLIP_DISTANCE_PLACES = 2;

/** The text of a type list with the fields of each structure that it names. */
function withFields(source: string, types: string): string {
	const structs = [...new Set(types.match(/\b[A-Za-z_]\w*\b/g) ?? [])].map(
		(name) => new RegExp(`\\bstruct ${name}\\s*\\{([^}]*)\\}`).exec(source)?.[1] ?? '',
	);
	return [types, ...structs].join('\n');
}

/**
 * The places between the stages that each entry point of a shader needs: the number of its
 * variables, or its highest location plus one when that is more.
 */
export function stageVariables(source: string): { entry: string; places: number }[] {
	const found: { entry: string; places: number }[] = [];
	for (const [, stage, entry, inputs, outputs] of source.matchAll(
		/@(vertex|fragment)\s+fn (\w+)\(([\s\S]*?)\)\s*(?:->\s*([^{]*?))?\s*\{/g,
	)) {
		const vertex = stage === 'vertex';
		const text = withFields(source, (vertex ? outputs : inputs) ?? '');
		const locations = [...text.matchAll(/@location\((\d+)/g)].map(([, at]) => Number(at));
		const extra = vertex
			? text.includes('clip_distances')
				? CLIP_DISTANCE_PLACES
				: 0
			: (text.match(COUNTED_BUILTINS)?.length ?? 0);
		const highest = Math.max(-1, ...locations) + 1;
		found.push({ entry: entry as string, places: Math.max(locations.length, highest) + extra });
	}
	return found;
}
