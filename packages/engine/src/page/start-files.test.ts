import { afterEach, describe, expect, it } from 'bun:test';
import {
	addressesOf,
	heldMaterialFiles,
	heldMaterialsFor,
	materialFilesFor,
	START_FILES_SLOT,
	sketchAddresses,
	sketchKey,
	sketchName,
	startFilesFor,
} from './start-files';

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
					'2': ['./shaders-wgsl-tone-map-b2.js'],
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

describe('sketchKey', () => {
	const at = (file: string) => `https://example.test/assets/${file}`;
	const built = (sketches: Record<string, string>) => {
		slots[START_FILES_SLOT] = { base: at('early-core-a1.js'), sketches };
	};

	it('stays the same when a new build of the site renames the sketch, with its own query', () => {
		built({ './sketch-a1.js': '0123abcd' });
		const before = sketchKey(at('sketch-a1.js?level=2'));
		built({ './sketch-b2.js': '0123abcd' });
		expect(sketchKey(at('sketch-b2.js?level=2'))).toBe(before);
		expect(sketchKey(at('sketch-b2.js?level=3'))).not.toBe(before);
	});

	it('gives a sketch the name of its source, whatever its query, and none where no build named it', () => {
		expect(sketchName(at('sketch-a1.js'))).toBeUndefined();
		built({ './sketch-a1.js': '0123abcd' });
		expect(sketchName(at('sketch-a1.js?level=2'))).toBe('0123abcd');
		expect(sketchName(at('sketch-c3.js'))).toBeUndefined();
	});

	it('tells two sketches apart whose files share a name', () => {
		built({ './sketch-a1.js': '0123abcd', './sketch-c3.js': '4567cdef' });
		expect(sketchKey(at('sketch-a1.js'))).not.toBe(sketchKey(at('sketch-c3.js')));
	});

	it('is the address of a sketch that no build named', () => {
		expect(sketchKey(at('sketch-a1.js?x'))).toBe(at('sketch-a1.js?x'));
		built({});
		expect(sketchKey(at('sketch-a1.js?x'))).toBe(at('sketch-a1.js?x'));
	});
});

describe('the held materials', () => {
	const at = (file: string) => `https://example.test/assets/${file}`;

	it('lie beside the early script, with its name, where the script says that the build wrote them', () => {
		expect(heldMaterialsFor()).toBeUndefined();
		slots[START_FILES_SLOT] = { base: at('early-core-a1.js?v=2'), held: 1 };
		expect(heldMaterialsFor()).toBe(at('early-core-a1-materials.json'));
		// A build that wrote no such file, as one without custom materials, gives no address.
		slots[START_FILES_SLOT] = { base: at('early-core-a1.js'), webgpu: { materials: {} } };
		expect(heldMaterialsFor()).toBeUndefined();
		slots[START_FILES_SLOT] = { base: at('early-core-a1.js') };
		expect(heldMaterialsFor()).toBeUndefined();
	});

	it("give the sketch's files for its GPU path and shader bits, and none for a damaged list", () => {
		const list = at('early-core-a1-materials.json');
		const files = { webgpu: { './sketch-a1.js': { '0': ['./material-wgsl-0-0a1b.js'] } } };
		const sketch = at('sketch-a1.js?level=2');
		expect(heldMaterialFiles(files, list, 'webgpu', 0, sketch)).toEqual([
			at('material-wgsl-0-0a1b.js'),
		]);
		expect(heldMaterialFiles(files, list, 'webgpu', 2, sketch)).toEqual([]);
		expect(heldMaterialFiles(files, list, 'webgl2', 0, sketch)).toEqual([]);
		expect(heldMaterialFiles(files, list, 'webgpu', 0, at('other.js'))).toEqual([]);
		expect(heldMaterialFiles(null, list, 'webgpu', 0, sketch)).toEqual([]);
		expect(heldMaterialFiles({ webgpu: 3 }, list, 'webgpu', 0, sketch)).toEqual([]);
		const damaged = { webgpu: { './sketch-a1.js': { '0': [7, './m.js'] } } };
		expect(heldMaterialFiles(damaged, list, 'webgpu', 0, sketch)).toEqual([at('m.js')]);
	});

	it("go from the page's start message to the sketch's runner with the sketch's other addresses", () => {
		const sketch = at('sketch-a1.js');
		slots[START_FILES_SLOT] = { base: at('early-core-a1.js'), held: 1 };
		const handed = sketchAddresses(sketch, undefined);
		expect(handed).toEqual({
			sketchUrl: sketch,
			pageUrl: sketch,
			heldMaterials: at('early-core-a1-materials.json'),
		});
		// The sketch's thread hands its runner the addresses of the start message, and nothing else.
		expect(addressesOf({ ...handed, type: 'init', data: '{}' } as typeof handed)).toEqual(handed);
		// A build that wrote no list hands none on.
		slots[START_FILES_SLOT] = { base: at('early-core-a1.js') };
		const plain = sketchAddresses(sketch, at('page.html'));
		expect(plain).toEqual({ sketchUrl: sketch, pageUrl: at('page.html') });
		expect(addressesOf(plain)).toEqual(plain);
	});
});
