// Counts the shader text that a start hands to the browser, on the thread that draws. The script
// runs before any other of its page or worker, and wraps the browser's own calls: WebGL2's shader
// sources and program links, and WebGPU's shader modules. The text's size is what the browser must
// parse, and the program count is what WebGL2 must compile, so both show a start whose materials
// cost a phone seconds that a computer does not show.

/**
 * The shader text that one thread, or a whole start, handed to the browser.
 *
 * @typedef {object} ShaderText
 * @property {number} glslBytes The WebGL2 shader sources, vertex and fragment.
 * @property {number} programs The WebGL2 programs that it linked.
 * @property {number} wgslBytes The WebGPU shader modules' sources.
 * @property {number} modules The WebGPU shader modules.
 */

const SLOT = '__null3dShaderText';

/** Wraps the thread's calls. The page and its workers run this function's own text. */
function countShaderText(/** @type {string} */ slot) {
	const counts = { glslBytes: 0, programs: 0, wgslBytes: 0, modules: 0 };
	const scope = /** @type {Record<string, any>} */ (globalThis);
	scope[slot] = counts;
	const wrap = (
		/** @type {any} */ type,
		/** @type {string} */ name,
		/** @type {(args: any[]) => void} */ count,
	) => {
		const own = type?.prototype?.[name];
		if (!own) return;
		type.prototype[name] = function (/** @type {any[]} */ ...args) {
			count(args);
			return own.apply(this, args);
		};
	};
	wrap(scope.WebGL2RenderingContext, 'shaderSource', ([, text]) => {
		counts.glslBytes += text.length;
	});
	wrap(scope.WebGL2RenderingContext, 'linkProgram', () => {
		counts.programs++;
	});
	wrap(scope.GPUDevice, 'createShaderModule', ([descriptor]) => {
		counts.wgslBytes += descriptor?.code?.length ?? 0;
		counts.modules++;
	});
}

/** The script that counts a thread's shader text, to run before the thread's own scripts. */
export const COUNT_SHADER_TEXT = `(${countShaderText})(${JSON.stringify(SLOT)});`;

/** The script that reads a thread's counts. */
export const READ_SHADER_TEXT = `globalThis[${JSON.stringify(SLOT)}] ?? null`;

/**
 * The counts of every thread together, or null where none was read.
 *
 * @param {readonly (ShaderText | null)[]} threads
 * @returns {ShaderText | null}
 */
export function sumShaderText(threads) {
	const known = threads.filter((counts) => counts !== null);
	if (known.length === 0) return null;
	const total = { glslBytes: 0, programs: 0, wgslBytes: 0, modules: 0 };
	for (const counts of known) {
		total.glslBytes += counts.glslBytes;
		total.programs += counts.programs;
		total.wgslBytes += counts.wgslBytes;
		total.modules += counts.modules;
	}
	return total;
}
