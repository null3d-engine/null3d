import { afterEach, describe, expect, it } from 'bun:test';
import { materialFilesFor, START_FILES_SLOT, startFilesFor } from './start-files';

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

	it('adds the files of the preloaded features, of their groups, and of the sketch’s materials', () => {
		slots[START_FILES_SLOT] = {
			base: 'https://example.test/assets/early-core-a1.js',
			webgl2: {
				page: ['./webgl2.js'],
				shaders: { '1': ['./shaders.js'] },
				features: {
					bump: { '0': [0], '1': [1, 2] },
					row_values: { '1': [3, 2] },
					skinning: { '1': [4] },
					'bump row_values': { '1': [5], page: [6], render: [7] },
					'bump skinning': { '1': [8] },
				},
				materials: {
					'./sketch-a1.js': { '0': [9], '1': [10] },
					'./other-b2.js': { '1': [11] },
				},
			},
			names: [
				'./bump-0.js',
				'./bump-1.js',
				'./table.js',
				'./row-1.js',
				'./skin-1.js',
				'./both-1.js',
				'./find.js',
				'./worker.js',
				'./other-1.js',
				'./material-0.js',
				'./material-1.js',
				'./material-9.js',
			],
		};
		const short = (urls: string[]) => urls.map((url) => url.replace(/.*\//, ''));
		const names = (preload: string[]) => short(startFilesFor('webgl2', 1, 'page', preload));
		expect(names([])).toEqual(['webgl2.js', 'shaders.js']);
		expect(names(['row_values', 'bump'])).toEqual([
			'webgl2.js',
			'shaders.js',
			'bump-1.js',
			'table.js',
			'row-1.js',
			'find.js',
			'both-1.js',
		]);
		const materials = (sketch: string) =>
			short(materialFilesFor('webgl2', 1, `https://example.test/assets/${sketch}`));
		expect(materials('sketch-a1.js?level=2')).toEqual(['material-1.js']);
		expect(materials('plain.js')).toEqual([]);
	});
});
