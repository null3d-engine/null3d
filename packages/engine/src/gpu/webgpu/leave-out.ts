// The lighting that a page leaves out of its materials' shaders (`createEngine`'s `leaveOut`), in
// WGSL. Every lit shader holds the code of every kind of light, and the frame's constants turn each
// kind on or off. A phone compiles that code whether or not it ever runs, and neither a constant nor
// a pipeline override makes the compile shorter. So each function that computes a left-out kind's
// light gets a body that returns what it returns while the frame has none of that kind, before the
// shader compiles. The picture stays the same as long as the scene never uses that kind of light.

import { blockEnd, type LeftOutPart, leftOutFunctions } from '../../shared/left-out';

/** The answers that are not the zero value of the function's type. */
const ANSWERS: Readonly<Record<string, string>> = {
	screen_read: 'ScreenRead(NO_SCREEN_VALUES, vec2<f32>(), vec4<f32>())',
};

/** `source` without the code of `parts`. A shader that lacks a part's functions stays as it is. */
export function leaveOut(source: string, parts: readonly LeftOutPart[]): string {
	let text = source;
	for (const name of leftOutFunctions(parts)) {
		const start = text.indexOf(`fn ${name}(`);
		if (start < 0) continue;
		const open = text.indexOf('{', start);
		const type = /->\s*([^{]+?)\s*$/.exec(text.slice(start, open))?.[1];
		if (type === undefined) continue;
		text = `${text.slice(0, open)}{\n    return ${ANSWERS[name] ?? `${type}()`};\n}${text.slice(blockEnd(text, open))}`;
	}
	return text;
}
