// The temporal upscale, a trial, draws a smaller picture and rebuilds the canvas from it. A shader
// that draws a smaller picture picks its maps' smaller copies, fades its fine detail and widens its
// cut-out edges by the larger pixels, which the rebuilt picture then shows as blur. So the trial
// changes the text of the shaders that draw the scene, before they compile: each measures as if a
// pixel were the canvas's own. No other page runs this.

/** The calls whose answers follow a pixel's size, up to their opening bracket. */
const CALLS = /\b(textureSampleGrad|textureSample|(?:dpdx|dpdy|fwidth)(?:Fine|Coarse)?)\s*\(/g;

/**
 * The scene's depth, as the shaders that read it name it. Such a shader steps from its pixel to the
 * next one of the drawn picture, so its own changes between pixels must stay the drawn picture's.
 */
const STEPS_BETWEEN_PIXELS = /\bvar (?:scene|decal)_depth\w*\s*:/;

/** The places of the commas and the end of the call whose arguments start at `from`. */
function argumentsAt(code: string, from: number): number[] {
	const ends: number[] = [];
	let depth = 0;
	for (let at = from; at < code.length; at++) {
		const c = code[at];
		if (c === '(' || c === '[') depth++;
		else if ((c === ')' || c === ']') && depth > 0) depth--;
		else if (c === ',' && depth === 0) ends.push(at);
		else if (c === ')') return [...ends, at];
	}
	throw new Error('a call in the shader has no end');
}

function changed(code: string, share: number, steps: boolean): string {
	const bias = Math.log2(share).toFixed(4);
	const wide = share.toFixed(5);
	let out = '';
	let done = 0;
	for (const call of code.matchAll(CALLS)) {
		if (call.index < done) continue;
		const name = call[1] as string;
		const first = call.index + call[0].length;
		const ends = argumentsAt(code, first);
		const given = ends.map((end, k) =>
			changed(code.slice(k === 0 ? first : (ends[k - 1] as number) + 1, end), share, steps).trim(),
		);
		out += code.slice(done, call.index);
		if (name === 'textureSample') out += `textureSampleBias(${given.join(', ')}, ${bias})`;
		else if (name !== 'textureSampleGrad')
			out += steps ? `${name}(${given})` : `(${name}(${given}) * ${wide})`;
		else {
			// The changes that reach a map read are the canvas's already, unless the shader steps.
			const [across, down] = given.slice(-2);
			const own = steps ? [`(${across}) * ${wide}`, `(${down}) * ${wide}`] : [across, down];
			out += `textureSampleGrad(${[...given.slice(0, -2), ...own].join(', ')})`;
		}
		done = (ends.at(-1) as number) + 1;
	}
	return out + code.slice(done);
}

/**
 * The WGSL of `code` as it reads its maps and measures its detail on a canvas whose pixels are
 * `share` as wide as the picture's: 0.5 where the canvas has twice the pixels each way.
 */
export function atFullSize(code: string, share: number): string {
	return changed(code, share, STEPS_BETWEEN_PIXELS.test(code));
}
