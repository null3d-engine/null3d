// What a check of a GLSL program reads: the names that a source declares, and the marks of Safari's
// random Metal fault and of the second link that answers it. The engine's programs and the shaders
// test page both read them. The file imports nothing, so the page that compiles every shader
// depends on these few lines of the engine and not on the rest of it, and CI's pass of that page
// holds until something it reads changes (tools/lib/shader-browser-passes.ts).

/** The head of a uniform declaration, with the text between it and the declaration's end. */
const DECLARATION = /^\s*(?:layout\([^)]*\)\s*)?uniform\b([^;{]*)/gm;

/** A word of a declaration, which is a name that the source declares. */
const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;

/**
 * The names that a GLSL source declares as uniforms or uniform blocks. One walk of the source
 * answers every name, so a check over a program's whole reflection costs a scan beside a scan
 * rather than a scan for each name it asks about.
 */
export function declaredUniforms(source: string): Set<string> {
	const names = new Set<string>();
	DECLARATION.lastIndex = 0;
	for (let match = DECLARATION.exec(source); match !== null; match = DECLARATION.exec(source))
		for (const word of (match[1] ?? '').match(WORD) ?? []) names.add(word);
	return names;
}

/**
 * Whether a GLSL stage declares a uniform or a uniform block of this name. A driver may remove a
 * declared uniform that the program never reads, as GLSL allows, so a linked program can lack a
 * name that its source declares. A check over many names reads [`declaredUniforms`] once instead.
 */
export function declaresUniform(source: string, name: string): boolean {
	return declaredUniforms(source).has(name);
}

/**
 * The part of a link log that tells of Safari's random Metal fault: its translator now and then
 * writes Metal that does not compile from GLSL that links at the next try (see "Browser faults" in
 * the maintainer notes).
 */
export const METAL_FAULT = 'MSL compilation error';

/**
 * The comment that the second link adds to the end of each source. A browser that keeps translated
 * shaders by their source then translates them afresh.
 */
export const RELINK_TAIL = '\n// null3d: second link\n';
