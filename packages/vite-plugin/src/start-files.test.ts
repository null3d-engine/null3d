import { describe, expect, it } from 'bun:test';
import type { ListedFile } from './offline.ts';
import {
	deviceShaderOf,
	heldMaterialsFile,
	heldMaterialsList,
	manifestRelativeTo,
	quotedNames,
	startFilesManifest,
} from './start-files.ts';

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

describe('the files of features and custom materials', () => {
	const shaders = (name: string, imports: string[] = []) =>
		file(`assets/shaders-${name}.js`, { modules: [`generated/shaders-${name}`], imports });
	const files = [
		file('assets/page.js', { entry: true, loads: ['assets/webgl2.js'] }),
		file('assets/webgl2.js', {
			modules: ['render/webgl2-renderers'],
			loads: ['assets/finder.js'],
		}),
		file('assets/finder.js', { modules: ['generated/shaders-glsl-combos-bump-and-row-values'] }),
		shaders('glsl'),
		shaders('glsl-draw-index'),
		shaders('bump-glsl', ['assets/table.js']),
		shaders('bump-glsl-draw-index', ['assets/table.js']),
		shaders('bump-and-row-values-glsl-draw-index'),
		shaders('ao-glsl'),
		shaders('decals-glsl'),
		file('assets/table.js'),
		file('assets/material-glsl-0-0a1b.js'),
		file('assets/material-glsl-1-2c3d.js'),
		file('assets/sketch.js', { entry: true, imports: ['assets/materials.js'] }),
		file('assets/materials.js', { text: 'material-glsl-0-0a1b.js material-glsl-1-2c3d.js' }),
		file('assets/plain-sketch.js', { entry: true, text: 'no material' }),
	];
	const webgl2 = startFilesManifest(files, new Set(['bump', 'row_values', 'ao'])).webgl2;

	it('stay out of the early core script of a build that ships the whole shader set', () => {
		const whole = startFilesManifest(files);
		expect(whole.webgl2?.features).toBeUndefined();
		expect(whole.webgl2?.materials).toBeUndefined();
		// The materials' lists go to a file of their own, which a page reads only while marked work
		// holds its first frame, so the early core script only says that the file exists.
		const lists = {
			'assets/sketch.js': {
				'0': ['assets/material-glsl-0-0a1b.js'],
				'1': ['assets/material-glsl-1-2c3d.js'],
			},
		};
		expect(whole.webgl2?.heldMaterials).toEqual(lists);
		const without = structuredClone(whole);
		delete without.webgl2?.heldMaterials;
		expect(manifestRelativeTo(whole, 'assets/early.js')).toEqual({
			...manifestRelativeTo(without, 'assets/early.js'),
			held: 1,
		});
		// A build without custom materials writes no file, and its script says nothing of one.
		const plain = startFilesManifest(files.filter((each) => !each.fileName.includes('material')));
		expect(plain.webgl2?.heldMaterials).toBeUndefined();
		expect(heldMaterialsList(plain, 'assets/early.js')).toBeUndefined();
		expect(manifestRelativeTo(plain, 'assets/early.js').held).toBeUndefined();
		expect(heldMaterialsFile('assets/early-0a1b2c3d.js')).toBe(
			'assets/early-0a1b2c3d-materials.json',
		);
		expect(JSON.parse(heldMaterialsList(whole, 'assets/early.js') ?? '')).toEqual({
			webgl2: {
				'./sketch.js': {
					'0': ['./material-glsl-0-0a1b.js'],
					'1': ['./material-glsl-1-2c3d.js'],
				},
			},
		});
		// A build that lists its shaders names its materials in the early core script, for its start.
		expect(webgl2?.heldMaterials).toBeUndefined();
		expect(heldMaterialsList({ webgl2 }, 'assets/early.js')).toBeUndefined();
	});

	it('name each feature with the tables that its file imports, by the bits of a device', () => {
		expect(webgl2?.features?.bump).toEqual({
			'0': ['assets/shaders-bump-glsl.js', 'assets/table.js'],
			'1': ['assets/shaders-bump-glsl-draw-index.js', 'assets/table.js'],
		});
	});

	it('leave out a feature that the project never names', () => {
		expect(Object.keys(webgl2?.features ?? {}).sort()).toEqual(['ao', 'bump', 'bump row_values']);
		expect(quotedNames(['preload: [\'bump\', "row_values"]', 'decals()'])).toEqual(
			new Set(['bump', 'row_values']),
		);
	});

	it('give a device the file without a bit that the shader does not change with', () => {
		expect(webgl2?.features?.ao?.['1']).toEqual(['assets/shaders-ao-glsl.js']);
	});

	it('name a group of features with the script that finds its files', () => {
		expect(webgl2?.features?.['bump row_values']).toEqual({
			'1': ['assets/shaders-bump-and-row-values-glsl-draw-index.js'],
			page: ['assets/finder.js'],
		});
	});

	it("name a sketch's custom materials by its built file, and none for a sketch without one", () => {
		expect(webgl2?.materials).toEqual({
			'assets/sketch.js': {
				'0': ['assets/material-glsl-0-0a1b.js'],
				'1': ['assets/material-glsl-1-2c3d.js'],
			},
		});
	});

	it('name each sketch by its source, which no new build of the site changes', () => {
		const names = (file: string, source: string) =>
			manifestRelativeTo({}, 'assets/early.js', new Map([[file, source]])).sketches ?? {};
		const [before, after, other] = [
			names('assets/sketch-a1.js', 'a/sketch.ts'),
			names('assets/sketch-b2.js', 'a/sketch.ts'),
			names('assets/sketch-c3.js', 'b/sketch.ts'),
		];
		expect(Object.keys(after)).toEqual(['./sketch-b2.js']);
		expect(Object.values(after)).toEqual(Object.values(before));
		expect(Object.values(other)).not.toEqual(Object.values(before));
	});

	it('store each file name once in the script', () => {
		const { names, webgl2: relative } = manifestRelativeTo({ webgl2 }, 'assets/early.js');
		const named = (list: readonly number[] | undefined) => list?.map((k) => names?.[k]);
		expect(new Set(names).size).toBe(names?.length ?? 0);
		expect(named(relative?.materials?.['./sketch.js']?.['1'])).toEqual([
			'./material-glsl-1-2c3d.js',
		]);
		expect(named(relative?.features?.['bump row_values']?.page)).toEqual(['./finder.js']);
		expect(named(relative?.features?.bump?.['0'])).toEqual([
			'./shaders-bump-glsl.js',
			'./table.js',
		]);
	});
});
