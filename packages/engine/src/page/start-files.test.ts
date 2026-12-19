import { afterEach, describe, expect, it } from 'bun:test';
import { START_FILES_SLOT, startFilesFor } from './start-files';

const slots = globalThis as Record<symbol, unknown>;

afterEach(() => {
	delete slots[START_FILES_SLOT];
});

describe('startFilesFor', () => {
	it('gives no files when the page has no build manifest', () => {
		expect(startFilesFor('webgpu', 0, 'render')).toEqual([]);
	});

	it('resolves the chosen path, role and shader bits against the early script address', () => {
		slots[START_FILES_SLOT] = {
			base: 'https://example.test/assets/early-core-a1.js',
			webgpu: {
				page: ['./shared.js'],
				render: ['./shared.js', './webgpu-render.js'],
				shaders: {
					'0': ['./shaders-wgsl-a1.js'],
					'8192': ['./shaders-wgsl-half-b2.js'],
				},
			},
			webgl2: {
				render: ['./webgl2-render.js'],
				shaders: { '1': ['./shaders-glsl-draw-index-c3.js'] },
			},
		};
		expect(startFilesFor('webgpu-compat', 0, 'render')).toEqual([
			'https://example.test/assets/shared.js',
			'https://example.test/assets/webgpu-render.js',
			'https://example.test/assets/shaders-wgsl-a1.js',
		]);
		expect(startFilesFor('webgl2', 1, 'render')).toEqual([
			'https://example.test/assets/webgl2-render.js',
			'https://example.test/assets/shaders-glsl-draw-index-c3.js',
		]);
		expect(startFilesFor('webgl2', 2, 'page')).toEqual([]);
	});
});
