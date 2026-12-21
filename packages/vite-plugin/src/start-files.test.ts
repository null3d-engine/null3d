import { describe, expect, it } from 'bun:test';
import type { ListedFile } from './offline.ts';
import { deviceShaderOf, manifestRelativeTo, startFilesManifest } from './start-files.ts';

function file(fileName: string, fields: Partial<ListedFile> = {}): ListedFile {
	return {
		fileName,
		entry: false,
		modules: [],
		imports: [],
		loads: [],
		digest: fileName,
		...fields,
	};
}

describe('deviceShaderOf', () => {
	it('gives the GPU path and fixed bits of each start device shader module', () => {
		expect(deviceShaderOf('generated/shaders-wgsl')).toEqual({ path: 'webgpu', bits: 0 });
		expect(deviceShaderOf('generated/shaders-wgsl-tone-map-half')).toEqual({
			path: 'webgpu',
			bits: 8194,
		});
		expect(deviceShaderOf('generated/shaders-glsl-draw-index')).toEqual({
			path: 'webgl2',
			bits: 1,
		});
		expect(deviceShaderOf('generated/shaders-glsl-draw-index-tone-map-half')).toEqual({
			path: 'webgl2',
			bits: 8195,
		});
	});

	it('ignores the main shader module, feature modules and combined feature modules', () => {
		expect(deviceShaderOf('generated/shaders')).toBeUndefined();
		expect(deviceShaderOf('generated/shaders-skinning-wgsl')).toBeUndefined();
		expect(deviceShaderOf('generated/shaders-glsl-combos-bump')).toBeUndefined();
	});
});

describe('startFilesManifest', () => {
	const files = [
		file('index.html', { entry: true }),
		file('assets/index.js', { entry: true, imports: ['assets/renderer.js'] }),
		file('assets/renderer.js', {
			loads: ['assets/webgpu-page.js', 'assets/webgl2-page.js'],
		}),
		file('assets/shared.js'),
		file('assets/webgpu-page.js', {
			modules: ['render/webgpu-renderers'],
			imports: ['assets/shared.js'],
		}),
		file('assets/webgl2-page.js', {
			modules: ['render/webgl2-renderers'],
			imports: ['assets/shared.js'],
		}),
		file('assets/render-worker.js', {
			modules: ['workers/render-worker'],
			loads: ['assets/webgpu-render.js', 'assets/webgl2-render.js'],
		}),
		file('assets/webgpu-render.js', {
			modules: ['render/webgpu-renderers'],
			imports: ['assets/shared.js'],
		}),
		file('assets/webgl2-render.js', {
			modules: ['render/webgl2-renderers'],
			imports: ['assets/shared.js'],
		}),
		file('assets/shaders-wgsl-a1.js', { modules: ['generated/shaders-wgsl'] }),
		file('assets/shaders-wgsl-half-b2.js', { modules: ['generated/shaders-wgsl-half'] }),
		file('assets/shaders-glsl-draw-index-c3.js', {
			modules: ['generated/shaders-glsl-draw-index'],
		}),
		file('assets/shaders-skinning-wgsl-d4.js', {
			modules: ['generated/shaders-skinning-wgsl'],
		}),
	];

	it('groups the renderer files by path and drawing role, and device shaders by path and bits', () => {
		expect(startFilesManifest(files)).toEqual({
			webgpu: {
				page: ['assets/shared.js', 'assets/webgpu-page.js'],
				render: ['assets/shared.js', 'assets/webgpu-render.js'],
				shaders: {
					'0': ['assets/shaders-wgsl-a1.js'],
					'8192': ['assets/shaders-wgsl-half-b2.js'],
				},
			},
			webgl2: {
				page: ['assets/shared.js', 'assets/webgl2-page.js'],
				render: ['assets/shared.js', 'assets/webgl2-render.js'],
				shaders: {
					'1': ['assets/shaders-glsl-draw-index-c3.js'],
				},
			},
		});
	});

	it('names each file relative to the chunk that carries the manifest', () => {
		const manifest = startFilesManifest(files);
		expect(manifestRelativeTo(manifest, 'assets/early-core.js')).toMatchObject({
			webgpu: {
				page: ['./shared.js', './webgpu-page.js'],
				shaders: { '0': ['./shaders-wgsl-a1.js'] },
			},
		});
		expect(manifestRelativeTo(manifest, 'js/early.js')).toMatchObject({
			webgpu: {
				page: ['../assets/shared.js', '../assets/webgpu-page.js'],
			},
		});
	});
});
