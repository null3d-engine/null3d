import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageError } from '../args.js';
import {
	budgetOf,
	classOf,
	exceptionFor,
	globPattern,
	maxBlackShareOf,
	maxSizeOf,
	readBudgetFile,
	startLimits,
} from './budget-file.js';

const scratch = mkdtempSync(join(tmpdir(), 'null3d-budget-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The message of the UsageError that reading `json` as a budget file throws. */
function mistake(json: unknown) {
	try {
		budgetOf(json, 'budget.json');
	} catch (error) {
		expect(error).toBeInstanceOf(UsageError);
		return (error as Error).message;
	}
	throw new Error('the budget was read');
}

describe('globs', () => {
	it('matches within a folder with *, across folders with **, and none or more folders with **/', () => {
		expect(globPattern('models/*.glb').test('models/chair.glb')).toBe(true);
		expect(globPattern('models/*.glb').test('models/props/chair.glb')).toBe(false);
		expect(globPattern('models/**').test('models/props/chair.glb')).toBe(true);
		expect(globPattern('**/room/**').test('room/room.glb')).toBe(true);
		expect(globPattern('**/room/**').test('venues/a/room/optimized/room.glb')).toBe(true);
		expect(globPattern('**/room/**').test('venues/a/roomy/room.glb')).toBe(false);
		expect(globPattern('**/chair-?.glb').test('light/chair-1.glb')).toBe(true);
		expect(globPattern('**/chair-?.glb').test('light/chair-12.glb')).toBe(false);
		expect(globPattern('**').test('a/b/c.glb')).toBe(true);
	});

	it('takes every other character as itself', () => {
		expect(globPattern('a.b+(c).glb').test('a.b+(c).glb')).toBe(true);
		expect(globPattern('a.b+(c).glb').test('aXb+(c).glb')).toBe(false);
		expect(globPattern('*stone*').test('stone_rubble')).toBe(true);
		expect(globPattern('*stone*').test('Stone_rubble')).toBe(false);
	});
});

describe('classes', () => {
	const budget = budgetOf(
		{
			rules: { maxSize: 512, maxBlackShare: 0.005, embeddedImages: false },
			classes: [
				{ name: 'room', models: '**/room/**', maxSize: 1024, maxImageBytes: 1000 },
				{ name: 'hero', models: ['**/lamp/**', '**/chair-*.glb'], embeddedImages: true },
			],
		},
		'budget.json',
	);

	it('takes the first class whose globs match, and none when no glob matches', () => {
		expect(classOf(budget, 'venue/room/room.glb')?.name).toBe('room');
		expect(classOf(budget, 'light/chair-1.glb')?.name).toBe('hero');
		expect(classOf(budget, 'props/bucket.glb')).toBeUndefined();
		// Paths keep their case, as the files of a web server do.
		expect(classOf(budget, 'venue/Room/room.glb')).toBeUndefined();
	});

	it("sets each class's limits over the file's defaults", () => {
		expect(budget.rules).toEqual({ maxSize: 512, maxBlackShare: 0.005, embeddedImages: false });
		expect(budget.classes[0]?.rules).toEqual({
			maxSize: 1024,
			maxBlackShare: 0.005,
			embeddedImages: false,
			maxImageBytes: 1000,
		});
		expect(budget.classes[1]?.rules).toEqual({
			maxSize: 512,
			maxBlackShare: 0.005,
			embeddedImages: true,
		});
	});
});

describe('the largest side of an image', () => {
	const budget = budgetOf(
		{
			classes: [
				{
					name: 'room',
					models: '**',
					maxSize: { default: 1024, normal: 512 },
					materials: [
						{ names: ['*stone*', '*floor*'], maxSize: 2048 },
						{ names: '*glass*', maxBlackShare: 0.2 },
					],
				},
			],
		},
		'budget.json',
	);
	const room = budget.classes[0]!;
	const sizeOf = (...uses: [string, string][]) =>
		maxSizeOf(
			room.rules,
			room.materials,
			uses.map(([role, material]) => ({ role, material })),
		);

	it('takes the limit of the role that reads it, or the default', () => {
		expect(sizeOf(['baseColor', 'oak'])).toBe(1024);
		expect(sizeOf(['normal', 'oak'])).toBe(512);
		expect(sizeOf()).toBe(1024);
	});

	it("takes a material entry's limit for the materials that it names", () => {
		expect(sizeOf(['baseColor', 'stone_rubble'])).toBe(2048);
		expect(sizeOf(['normal', 'oak_floor'])).toBe(2048);
		// An entry without a size leaves the class's.
		expect(sizeOf(['baseColor', 'glass'])).toBe(1024);
		// Material names match in either case.
		expect(sizeOf(['baseColor', 'Stone_Rubble'])).toBe(2048);
		expect(sizeOf(['normal', 'OAK_FLOOR'])).toBe(2048);
	});

	it("keeps the class's limit for the roles that a material entry does not name", () => {
		const floors = budgetOf(
			{
				classes: [
					{
						name: 'room',
						models: '**',
						maxSize: 1024,
						materials: [
							{ names: '*floor*', maxSize: { baseColor: 2048 } },
							{ names: '*stone*', maxSize: { normal: 4096 } },
						],
					},
				],
			},
			'budget.json',
		).classes[0]!;
		const side = (...uses: [string, string][]) =>
			maxSizeOf(
				floors.rules,
				floors.materials,
				uses.map(([role, material]) => ({ role, material })),
			);
		expect(side(['baseColor', 'oak_floor'])).toBe(2048);
		expect(side(['normal', 'oak_floor'])).toBe(1024);
		expect(side(['normal', 'plaster_wall'])).toBe(1024);
		// A normal map that a wall and the floor share.
		expect(side(['normal', 'plaster_wall'], ['normal', 'oak_floor'])).toBe(1024);
		// A later entry that names the role gives its limit.
		expect(side(['normal', 'stone_floor'])).toBe(4096);
	});

	it('takes the class limit of its role for a use of no material, such as a light map', () => {
		const lit = budgetOf(
			{
				classes: [
					{
						name: 'room',
						models: '**',
						maxSize: { default: 1024, lightMap: 4096 },
						materials: [{ names: '*', maxSize: 512 }],
					},
				],
			},
			'budget.json',
		).classes[0]!;
		expect(maxSizeOf(lit.rules, lit.materials, [{ role: 'lightMap', material: null }])).toBe(4096);
		expect(maxSizeOf(lit.rules, lit.materials, [{ role: 'normal', material: 'oak' }])).toBe(512);
	});

	it('takes the largest limit among the uses of a shared image', () => {
		expect(sizeOf(['normal', 'oak'], ['baseColor', 'oak'])).toBe(1024);
		expect(sizeOf(['baseColor', 'oak'], ['baseColor', 'stone_rubble'])).toBe(2048);
	});

	it('has no limit where the class sets none', () => {
		const open = budgetOf({ classes: [{ name: 'any', models: '**' }] }, 'b.json').classes[0]!;
		expect(maxSizeOf(open.rules, open.materials, [{ role: 'baseColor', material: 'x' }])).toBe(
			undefined,
		);
		const byRole = budgetOf(
			{ classes: [{ name: 'any', models: '**', maxSize: { normal: 256 } }] },
			'b.json',
		).classes[0]!;
		expect(maxSizeOf(byRole.rules, byRole.materials, [{ role: 'normal', material: 'x' }])).toBe(
			256,
		);
		expect(
			maxSizeOf(byRole.rules, byRole.materials, [
				{ role: 'normal', material: 'x' },
				{ role: 'baseColor', material: 'x' },
			]),
		).toBeUndefined();
	});

	it('takes the black share limit of the materials that read it', () => {
		expect(maxBlackShareOf({ maxBlackShare: 0.005 }, room.materials, ['glass_pane'])).toBe(0.2);
		expect(maxBlackShareOf({ maxBlackShare: 0.005 }, room.materials, ['oak'])).toBe(0.005);
		expect(maxBlackShareOf({}, room.materials, ['oak'])).toBeUndefined();
	});
});

describe('exceptions', () => {
	const budget = budgetOf(
		{
			exceptions: [
				{
					rule: 'maxBlackShare',
					models: '**/room/**',
					images: ['granite_*'],
					reason: 'the black grains are painted',
				},
				{ rule: 'maxSize', models: '**/far/**', reason: 'a backdrop atlas' },
			],
		},
		'budget.json',
	);

	it('waive one rule for the images and models that they name', () => {
		expect(exceptionFor(budget, 'maxBlackShare', 'v/room/room.glb', 'granite_upper')?.reason).toBe(
			'the black grains are painted',
		);
		expect(exceptionFor(budget, 'maxBlackShare', 'v/room/room.glb', 'oak')).toBeUndefined();
		expect(exceptionFor(budget, 'maxSize', 'v/room/room.glb', 'granite_upper')).toBeUndefined();
		expect(exceptionFor(budget, 'maxBlackShare', 'v/hall/room.glb', 'granite_1')).toBeUndefined();
	});

	it('name every image of the models when they name no image', () => {
		expect(exceptionFor(budget, 'maxSize', 'v/far/shore.glb', 'anything')?.reason).toBe(
			'a backdrop atlas',
		);
	});
});

describe('the start section', () => {
	const budget = budgetOf(
		{
			start: {
				maxMs: { 'first-frame': 20000, 'textures-resident': 60000 },
				maxPipelines: 24,
				profiles: {
					desktop: { maxMs: { 'first-frame': 3000 }, maxFirstFrameBytes: 1048576 },
					'slow-4g': {},
				},
			},
		},
		'budget.json',
	);

	it('reads the limits under every profile, and keeps no start section in a file without one', () => {
		expect(budget.start?.limits).toEqual({
			maxMs: { 'first-frame': 20000, 'textures-resident': 60000 },
			maxPipelines: 24,
		});
		expect(budgetOf({ rules: { maxSize: 4 } }, 'budget.json').start).toBeUndefined();
	});

	it("gives a profile's own limits in place of the same limits under every profile", () => {
		const start = budget.start as NonNullable<typeof budget.start>;
		expect(startLimits(start, 'desktop')).toEqual({
			maxMs: { 'first-frame': 3000, 'textures-resident': 60000 },
			maxPipelines: 24,
			maxFirstFrameBytes: 1048576,
		});
		expect(startLimits(start, 'slow-4g')).toEqual({
			maxMs: { 'first-frame': 20000, 'textures-resident': 60000 },
			maxPipelines: 24,
		});
		expect(startLimits(start, 'phone-20')).toBe(start.limits);
	});

	it('names a mark, a profile or a limit that the section does not have, and a wrong value', () => {
		expect(mistake({ start: { maxMs: { 'first-draw': 1 } } })).toContain(
			'start.maxMs has "first-draw", which is not one of its keys: engine-start, core-ready',
		);
		expect(mistake({ start: { profiles: { 'phone-5': {} } } })).toContain(
			'start.profiles has "phone-5", which is not one of its keys: phone-20, phone-10',
		);
		expect(mistake({ start: { profiles: { desktop: { profiles: {} } } } })).toContain(
			'start.profiles.desktop has "profiles"',
		);
		expect(mistake({ start: { maxPipelines: 2.5 } })).toContain(
			'start.maxPipelines takes a whole number from 0, such as 24, not 2.5',
		);
		expect(mistake({ start: { maxMs: { 'first-frame': -1 } } })).toContain(
			'start.maxMs.first-frame takes a number of milliseconds from 0, such as 20000, not -1',
		);
		expect(mistake({ start: { profiles: { desktop: { maxFirstFrameBytes: '1 MB' } } } })).toContain(
			'start.profiles.desktop.maxFirstFrameBytes takes a whole number of bytes from 0',
		);
	});
});

describe('load limits', () => {
	it('reads the limits of a class and of the scene, for the first view and the whole scene', () => {
		const budget = budgetOf(
			{
				classes: [{ name: 'room', models: 'room/**', load: { firstView: { draws: 40 } } }],
				load: {
					firstView: { downloadBytes: 100, pipelines: 23, triangles: 5 },
					scene: { residentBytes: 7, copyBytes: { astc: 3, default: 9 } },
				},
			},
			'budget.json',
		);
		expect(budget.classes[0]?.load).toEqual({ firstView: { draws: 40 } });
		expect(budget.load).toEqual({
			firstView: { downloadBytes: 100, pipelines: 23, triangles: 5 },
			scene: {
				residentBytes: { bc7: 7, astc: 7, etc2: 7, rgba8: 7 },
				copyBytes: { bc7: 9, astc: 3, etc2: 9, rgba8: 9 },
			},
		});
		expect(budgetOf({}, 'budget.json').load).toEqual({});
	});

	it("takes the page's engine memory maximum at the top alone, in whole MiB", () => {
		expect(budgetOf({ load: { memoryMaximumMiB: 1280 } }, 'budget.json').load).toEqual({
			memoryMaximumMiB: 1280,
		});
		expect(
			mistake({ classes: [{ name: 'a', models: '**', load: { memoryMaximumMiB: 1280 } }] }),
		).toContain('classes[0].load has "memoryMaximumMiB"');
		expect(mistake({ load: { memoryMaximumMiB: 0 } })).toContain(
			'load.memoryMaximumMiB takes a whole number of MiB from 1, such as 1280, not 0',
		);
	});

	it('takes the GPU paths that a project supports at the top alone, each path once', () => {
		expect(budgetOf({ load: { gpuPaths: ['bc7', 'astc'] } }, 'budget.json').load).toEqual({
			gpuPaths: ['bc7', 'astc'],
		});
		expect(
			mistake({ classes: [{ name: 'a', models: '**', load: { gpuPaths: ['bc7'] } }] }),
		).toContain('classes[0].load has "gpuPaths"');
		for (const paths of [[], ['bc6'], ['bc7', 'bc7'], 'bc7'])
			expect(mistake({ load: { gpuPaths: paths } })).toContain(
				`load.gpuPaths takes a list of GPU paths from bc7, astc, etc2, rgba8, each once, not ${JSON.stringify(paths)}`,
			);
	});

	it('names a part, a limit or a GPU path that the format does not have', () => {
		expect(mistake({ load: { all: {} } })).toContain('load has "all"');
		expect(mistake({ load: { scene: { textures: 1 } } })).toContain('load.scene has "textures"');
		expect(mistake({ load: { scene: { residentBytes: { bc6: 1 } } } })).toContain(
			'load.scene.residentBytes has "bc6"',
		);
		expect(mistake({ load: { scene: { pipelines: 1.5 } } })).toContain(
			'load.scene.pipelines takes a whole number from 0, such as 24, not 1.5',
		);
		expect(mistake({ load: { firstView: { copyBytes: { default: -1 } } } })).toContain(
			'load.firstView.copyBytes.default takes a whole number of bytes',
		);
	});
});

describe('mistakes in a budget file', () => {
	it('names an unknown key, and the keys that the object takes', () => {
		expect(mistake({ classes: [{ name: 'a', models: '**', maxsize: 4 }] })).toContain(
			'classes[0] has "maxsize", which is not one of its keys',
		);
		expect(mistake({ limits: {} })).toContain('the file has "limits"');
		expect(mistake({ classes: [{ name: 'a', models: '**', maxSize: { colour: 4 } }] })).toContain(
			'classes[0].maxSize has "colour"',
		);
	});

	it('names a value of the wrong kind, and what the key takes', () => {
		expect(mistake({ rules: { maxSize: 0 } })).toContain(
			'rules.maxSize takes a whole number of texels from 1, such as 1024, not 0',
		);
		expect(mistake({ rules: { maxBlackShare: 5 } })).toContain(
			'rules.maxBlackShare takes a share from 0 to 1, such as 0.005, not 5',
		);
		expect(mistake({ rules: { imageTypes: ['image/gif'] } })).toContain('rules.imageTypes takes');
		expect(mistake({ rules: { embeddedImages: 'no' } })).toContain(
			'rules.embeddedImages takes true or false, not "no"',
		);
		expect(mistake({ rules: { maxImageBytes: -1 } })).toContain('rules.maxImageBytes takes');
		expect(mistake({ classes: [{ name: 'a' }] })).toContain(
			'classes[0].models takes a glob or a list of globs',
		);
		expect(mistake({ classes: [{ models: '**' }] })).toContain('classes[0].name takes some text');
		expect(mistake([])).toContain('the file takes an object');
	});

	it('refuses two classes of one name', () => {
		expect(
			mistake({
				classes: [
					{ name: 'a', models: 'x/**' },
					{ name: 'a', models: 'y/**' },
				],
			}),
		).toContain('two classes are named "a"');
	});

	it('refuses an exception without a reason, or for a limit of a whole class', () => {
		expect(mistake({ exceptions: [{ rule: 'maxSize', models: '**' }] })).toContain(
			'exceptions[0].reason takes some text',
		);
		expect(
			mistake({ exceptions: [{ rule: 'maxImageBytes', models: '**', reason: 'r' }] }),
		).toContain("raise a class's maxImageBytes instead");
	});

	it('names a file that cannot be read or is not JSON', () => {
		const broken = join(scratch, 'broken.json');
		writeFileSync(broken, '{ "rules": ');
		expect(() => readBudgetFile(broken)).toThrow('is not JSON');
		expect(() => readBudgetFile(join(scratch, 'missing.json'))).toThrow('cannot be read');
		const good = join(scratch, 'good.json');
		writeFileSync(good, JSON.stringify({ rules: { maxSize: 256 } }));
		expect(readBudgetFile(good).rules).toEqual({ maxSize: 256 });
	});
});
