import { describe, expect, it } from 'bun:test';
import { COUNT_SHADER_TEXT, READ_SHADER_TEXT, sumShaderText } from './shader-text.js';

describe('the shader text script', () => {
	it("counts a thread's sources, programs and modules, and passes each call on", () => {
		const passed: unknown[] = [];
		class WebGL2RenderingContext {
			shaderSource(...args: unknown[]) {
				passed.push(args);
			}
			linkProgram() {}
		}
		class GPUDevice {
			createShaderModule(descriptor: { code: string }) {
				return descriptor.code;
			}
		}
		const scope = { WebGL2RenderingContext, GPUDevice } as Record<string, unknown>;
		const run = (code: string) => new Function('globalThis', `return (${code});`)(scope);
		run(COUNT_SHADER_TEXT.replace(/;$/, ''));
		const gl = new WebGL2RenderingContext();
		gl.shaderSource('shader', 'void main() {}');
		gl.linkProgram();
		expect(new GPUDevice().createShaderModule({ code: 'fn f() {}' })).toBe('fn f() {}');
		expect(passed).toEqual([['shader', 'void main() {}']]);
		const counts = { glslBytes: 14, programs: 1, wgslBytes: 9, modules: 1 };
		expect(run(READ_SHADER_TEXT)).toEqual(counts);
		expect(sumShaderText([counts, null, { ...counts, glslBytes: 6 }])).toEqual({
			glslBytes: 20,
			programs: 2,
			wgslBytes: 18,
			modules: 2,
		});
		expect(sumShaderText([null])).toBeNull();
	});
});
