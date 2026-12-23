// The lighting that a page leaves out of its materials' shaders (`createEngine`'s `leaveOut`).
// Every lit shader holds the code of every kind of light, and the frame's constants turn each kind on
// or off. A phone compiles that code whether or not it ever runs, and neither a constant nor a
// pipeline override makes the compile shorter. So the function that computes a kind's light gets a
// body that returns what it returns while the frame has none of that kind, before the shader
// compiles. The picture stays the same as long as the scene never uses that kind of light.

import type { LeftOutPart } from '../../shared/left-out';

/** Each kind's functions in the compiled WGSL, with what each returns while the kind is off. */
const OFF: Readonly<Record<LeftOutPart, Readonly<Record<string, string>>>> = {
	area_lights: { area_light: 'Reflected()' },
	environment: {
		probe_surrounding: 'Surrounding()',
		probe_grid_irradiance: 'vec3<f32>()',
	},
	screen_light: {
		screen_read: 'ScreenRead(NO_SCREEN_VALUES, vec2<f32>(), vec4<f32>())',
		screen_reflection: 'vec4<f32>()',
	},
	shadow_catcher: { shadow_catcher: 'vec4<f32>()' },
};

/** The end of the block that opens at `open`: the index after its closing brace. */
function blockEnd(source: string, open: number): number {
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		const c = source.charCodeAt(i);
		if (c === 123) depth++;
		else if (c === 125 && --depth === 0) return i + 1;
	}
	return source.length;
}

/** `source` without the code of `parts`. A shader that lacks a part's functions stays as it is. */
export function leaveOut(source: string, parts: readonly LeftOutPart[]): string {
	let text = source;
	for (const part of parts) {
		for (const [name, off] of Object.entries(OFF[part])) {
			const start = text.indexOf(`fn ${name}(`);
			if (start < 0) continue;
			const open = text.indexOf('{', start);
			text = `${text.slice(0, open)}{\n    return ${off};\n}${text.slice(blockEnd(text, open))}`;
		}
	}
	return text;
}
