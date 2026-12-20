// A float `clamp` whose low limit passes its high one has no one answer. WGSL lets a GPU give
// either the high limit or the middle one of the three values, and GLSL leaves the case open.
// Most GPUs give the high limit, and some phones give the middle value, so a shader that crosses
// its limits draws differently there. This makes any GPU take the middle value, so a test on one
// computer can show that a picture holds under both answers.
import type { Page } from '@playwright/test';

/** The init script: every shader that the page's thread builds takes the middle value. */
function takeMiddle(): void {
	// The page's globals, which this file's types do not describe.
	const shared = globalThis as unknown as {
		__rewrittenClamps: number;
		GPUDevice?: { prototype: { createShaderModule(descriptor: { code: string }): unknown } };
		WebGL2RenderingContext: {
			prototype: { shaderSource(shader: object, source: string): void };
		};
	};
	shared.__rewrittenClamps = 0;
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
		throw new Error('a clamp in a shader has no closing bracket');
	};
	const rewrite = (source: string): string => {
		const call = /(?<![\w.])clamp\s*\(/g;
		let text = '';
		let at = 0;
		for (let found = call.exec(source); found; found = call.exec(source)) {
			const { list, close } = argumentsAt(source, call.lastIndex);
			const [x, low, high] = list.map(rewrite);
			shared.__rewrittenClamps++;
			text += `${source.slice(at, found.index)}clamp(${x}, min(${low}, ${high}), max(${low}, ${high}))`;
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

/**
 * Makes every `clamp` of the shaders that `page` builds give the middle one of its three values.
 * It reaches the page's own thread, so the page must render there (`?threads=off&render=main`).
 */
export async function takeMiddleOfCrossedClamps(page: Page): Promise<void> {
	await page.addInitScript(takeMiddle);
}

/** How many calls of `clamp` the rewrite has changed on the page. */
export function rewrittenClamps(page: Page): Promise<number> {
	return page.evaluate(
		() => (globalThis as unknown as { __rewrittenClamps: number }).__rewrittenClamps,
	);
}
