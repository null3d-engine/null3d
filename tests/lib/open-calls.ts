// Two calls whose limits come in the wrong order have no one answer. This makes any GPU give
// another answer than its own for them, so a test on one computer can show that a picture holds
// under both.
//
// - A float `clamp` whose low limit passes its high one: WGSL lets a GPU give either the high limit
//   or the middle one of the three values, and GLSL leaves the case open. Most GPUs give the high
//   limit, and some phones give the middle value.
// - A `smoothstep` whose edges are equal divides by zero, and GLSL leaves falling edges open too.
//   Many GPUs give 1 past an equal edge, and another may give 0.
import { expect, type Page } from '@playwright/test';
import { holdResult } from '../../packages/cli/src/page.js';

/** A call whose limits have an order. */
type Ordered = 'clamp' | 'smoothstep';

/**
 * The init script: in every shader that the page's thread builds, each call of `name` gives its
 * other answer where its limits come in the wrong order, and its own answer elsewhere.
 */
function giveOtherAnswer(name: Ordered): void {
	// The page's globals, which this file's types do not describe.
	const shared = globalThis as unknown as {
		__rewrittenCalls: number;
		GPUDevice?: { prototype: { createShaderModule(descriptor: { code: string }): unknown } };
		WebGL2RenderingContext: {
			prototype: { shaderSource(shader: object, source: string): void };
		};
	};
	shared.__rewrittenCalls = 0;
	/** The arguments of the call whose open bracket ends at `from`, and where the call closes. */
	const argumentsAt = (source: string, from: number): { list: string[]; close: number } => {
		const list: string[] = [];
		let depth = 0;
		let start = from;
		for (let at = from; at < source.length; at++) {
			const c = source[at] as string;
			if ('([{'.includes(c)) depth++;
			else if (')]}'.includes(c)) {
				if (depth-- > 0) continue;
				// A comma may follow the last argument.
				if (source.slice(start, at).trim()) list.push(source.slice(start, at));
				return { list, close: at };
			} else if (c === ',' && depth === 0) {
				list.push(source.slice(start, at));
				start = at + 1;
			}
		}
		throw new Error(`a ${name} in a shader has no closing bracket`);
	};
	/**
	 * The call with the middle value of a clamp, or with 0 for a step whose edges do not rise. That
	 * step first moves its high edge up, since the GPU's own answer at equal edges may not be a
	 * number, and no factor turns that into 0. Edges that rise keep their values.
	 */
	const other = ([first, second, third]: string[]): string =>
		name === 'clamp'
			? `clamp(${first}, min(${second}, ${third}), max(${second}, ${third}))`
			: `(smoothstep(${first}, (${second}) + step(${second}, ${first}) * ((${first}) - (${second}) + 1.0), ${third}) * (1.0 - step(${second}, ${first})))`;
	const rewrite = (source: string): string => {
		const call = new RegExp(`(?<![\\w.])${name}\\s*\\(`, 'g');
		let text = '';
		let at = 0;
		for (let found = call.exec(source); found; found = call.exec(source)) {
			const { list, close } = argumentsAt(source, call.lastIndex);
			shared.__rewrittenCalls++;
			text += source.slice(at, found.index) + other(list.map(rewrite));
			at = close + 1;
			call.lastIndex = at;
		}
		return text + source.slice(at);
	};
	const device = shared.GPUDevice?.prototype;
	if (device) {
		const { createShaderModule } = device;
		device.createShaderModule = function (descriptor) {
			return createShaderModule.call(this, { ...descriptor, code: rewrite(descriptor.code) });
		};
	}
	const gl = shared.WebGL2RenderingContext.prototype;
	const { shaderSource } = gl;
	gl.shaderSource = function (shader, source) {
		shaderSource.call(this, shader, rewrite(source));
	};
}

/** How long a page may take to hold its picture. */
export const DRAW_MS = 120_000;

/** The size that the pictures draw at. */
const SIZE = { width: 160, height: 90 };

/** A drawn picture: its RGBA bytes and its size. */
export interface Picture {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8Array;
}

/** The picture of a sketch at a time in seconds, whose page draws on its own thread. */
async function picture(page: Page, sketch: string, gpu: string, hold: number): Promise<Picture> {
	await page.goto(
		`image.html?sketch=/tests/pages/sketches/${sketch}&size=${SIZE.width}x${SIZE.height}&hold=${hold}&preset=low&gpu=${gpu}&threads=off&render=main`,
	);
	const held = await holdResult(page, DRAW_MS);
	if (!held.ok) throw new Error(`the page held no frame: ${held.error}`);
	return { ...SIZE, data: new Uint8Array(Buffer.from(held.pixels, 'base64')) };
}

/**
 * Draws `sketch` twice on a GPU path, held at `hold` seconds: as it is, and with the other answer
 * from every call of `name` whose limits come in the wrong order. The other answer is the middle
 * value of a `clamp`, and 0 for a `smoothstep`.
 */
export async function drawBothAnswers(
	page: Page,
	sketch: string,
	gpu: string,
	name: Ordered,
	hold = 0,
): Promise<[usual: Picture, other: Picture]> {
	const usual = await picture(page, sketch, gpu, hold);
	await page.addInitScript(giveOtherAnswer, name);
	const other = await picture(page, sketch, gpu, hold);
	const calls = await page.evaluate(
		() => (globalThis as unknown as { __rewrittenCalls: number }).__rewrittenCalls,
	);
	expect(calls).toBeGreaterThan(0);
	return [usual, other];
}
