import { describe, expect, spyOn, test } from 'bun:test';
import { SHADING_CUSTOM_FIRST } from '../generated/core';
import type { ShaderVariants } from '../generated/shaders';
import type { BuildsSender, CustomShader } from '../shared/images';
import { IMPORT_RETRY_WAIT_MS } from '../shared/import-once-more';
import { ShaderTemplates } from './shader-templates';

/** A build for one GPU path. */
const wgsl = (permutation: number) => ({
	permutation,
	wgsl: { source: `// wgsl ${permutation}`, pipelines: { main: { vertex: 'vs', fragment: 'fs' } } },
	glsl: null,
});
const glsl = (permutation: number) => ({
	permutation,
	wgsl: null,
	glsl: {
		main: {
			vertex: { source: `// vertex ${permutation}`, uniformBlocks: [], textures: [] },
			fragment: { source: `// fragment ${permutation}`, uniformBlocks: [], textures: [] },
		},
	},
});

/** A custom material's shader with builds of both paths, or one whose builds load on first use. */
const shader = (builds?: boolean): CustomShader => ({
	variants: builds ? {} : ({ webgpu: wgsl(0), webgl2: glsl(0) } as unknown as ShaderVariants),
	locations: [0, 1, 2],
	textures: 0,
	...(builds && { builds }),
});

/** The permutation bits of the sets in these tests: tone mapping, and skinning. */
const TONE_MAP = 2;
const SKIN = 64;

/** Templates that record what they send, for the GPU path `target` and a device that tone maps. */
function recording(target?: 'wgsl' | 'glsl') {
	const sent: [number, CustomShader][] = [];
	const builds: Parameters<BuildsSender>[] = [];
	const templates = new ShaderTemplates(
		(template, sentShader) => sent.push([template, sentShader]),
		target,
		(template, set, sentBuilds) => builds.push([template, set, sentBuilds]),
		TONE_MAP,
	);
	return { templates, sent, builds };
}

/** Lets the promises that are under way settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the templates of compiled WGSL', () => {
	test("send the builds of the page's GPU path only", () => {
		for (const target of ['wgsl', 'glsl'] as const) {
			const { templates, sent } = recording(target);
			templates.of({}, () => [shader()]);
			expect(Object.keys(sent[0]?.[1].variants ?? {})).toEqual([
				target === 'wgsl' ? 'webgpu' : 'webgl2',
			]);
		}
	});

	test("import the device's set at the first use, and each other set once when the thread that draws asks", async () => {
		for (const target of ['wgsl', 'glsl'] as const) {
			const { templates, sent, builds } = recording(target);
			const imports: [string, number][] = [];
			const later = async (path: string, set: number) => {
				imports.push([path, set]);
				return { [`build_${set}`]: wgsl(set) } as unknown as ShaderVariants;
			};
			const template = templates.of({}, () => [shader(true)], later);
			expect(template).toBe(SHADING_CUSTOM_FIRST);
			expect(sent[0]?.[1].builds).toBe(true);
			expect(imports).toEqual([[target, TONE_MAP]]);
			templates.answer(template, TONE_MAP | SKIN);
			templates.answer(template, TONE_MAP | SKIN);
			templates.answer(template, TONE_MAP);
			await settle();
			expect(imports).toEqual([
				[target, TONE_MAP],
				[target, TONE_MAP | SKIN],
			]);
			expect(builds.map(([t, set]) => [t, set])).toEqual([
				[template, TONE_MAP],
				[template, TONE_MAP | SKIN],
			]);
		}
	});

	test('import set 0 first for a shader whose builds take one set for each GPU path', async () => {
		const { templates } = recording('wgsl');
		const imports: [string, number][] = [];
		const later = async (path: string, set: number) => {
			imports.push([path, set]);
			return { build: wgsl(0) } as unknown as ShaderVariants;
		};
		const shaderSet = { ...shader(true), buildsSet: 0 };
		templates.of({}, () => [shaderSet], later);
		expect(imports).toEqual([['wgsl', 0]]);
	});

	test('import the builds of each template that a tone curve makes', async () => {
		const { templates, sent } = recording('glsl');
		const imports: [string, number][] = [];
		const later = async (path: string, set: number) => {
			imports.push([path, set]);
			return { build: glsl(0) } as unknown as ShaderVariants;
		};
		const shaderOfCurve = (): CustomShader => ({ ...shader(true), buildsSet: 0 });
		const first = templates.of({}, () => [shaderOfCurve(), shaderOfCurve()], later);
		expect(imports).toEqual([
			['glsl', 0],
			['glsl', 0],
		]);
		expect(sent.map(([template]) => template)).toEqual([first, first + 1]);
	});

	test('import a set once more when its download failed, and send why when the second import fails too', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			for (const failures of [1, 2]) {
				const { templates, builds } = recording('wgsl');
				let imports = 0;
				const later = async () => {
					if (++imports <= failures) throw new Error(`the network failed ${imports}`);
					return { build: wgsl(0) } as unknown as ShaderVariants;
				};
				const template = templates.of({}, () => [shader(true)], later);
				await new Promise((resolve) => setTimeout(resolve, IMPORT_RETRY_WAIT_MS + 50));
				expect(imports).toBe(2);
				expect(builds).toEqual([
					[template, TONE_MAP, failures === 1 ? { build: wgsl(0) } : 'the network failed 1'],
				]);
			}
		} finally {
			warn.mockRestore();
		}
	});

	test('send the fault in the WGSL of a build as the dev server gives it', async () => {
		const { templates, builds } = recording('wgsl');
		const fault = { fault: 'line 3: no such name' };
		const template = templates.of(
			{},
			() => [shader(true)],
			() => Promise.resolve(fault),
		);
		await settle();
		expect(builds).toEqual([[template, TONE_MAP, fault]]);
	});

	test('give compiled WGSL of one content key one template, however many values carry it', () => {
		const { templates, sent } = recording('wgsl');
		// A literal in a function that runs twice unpacks two values of the same compiled WGSL.
		const first = templates.of({ key: 'a' }, () => [shader()]);
		const again = templates.of({ key: 'a' }, () => [shader()]);
		const other = templates.of({ key: 'b' }, () => [shader()]);
		expect(again).toBe(first);
		expect(other).toBe(first + 1);
		expect(sent.map(([template]) => template)).toEqual([first, other]);
	});

	test('give each value of compiled WGSL without a content key a template of its own', () => {
		const { templates } = recording('wgsl');
		const value = {};
		const first = templates.of(value, () => [shader()]);
		expect(templates.of(value, () => [shader()])).toBe(first);
		expect(templates.of({}, () => [shader()])).toBe(first + 1);
	});

	test("give new WGSL under a hot update key the key's templates only once a hot update reached it", () => {
		const { templates } = recording('wgsl');
		// A compute pass's or effect's WGSL never takes a hot update: an edit of it reloads the page.
		const pass = templates.of({ key: 'a', hot: 'pass.ts#0' }, () => [shader()]);
		expect(templates.of({ key: 'b', hot: 'pass.ts#0' }, () => [shader()])).toBe(pass + 1);
		// A material's WGSL takes one, and the module that runs again keeps the key's template.
		const material = templates.of({ key: 'c', hot: 'glow.ts#0' }, () => [shader()]);
		templates.update('glow.ts#0', [shader()]);
		expect(templates.of({ key: 'd', hot: 'glow.ts#0' }, () => [shader()])).toBe(material);
	});

	test('give WGSL of the content that a hot update replaced templates of its own', () => {
		const { templates, sent } = recording('wgsl');
		const before = (): CustomShader[] => [{ ...shader(), locations: [0] }];
		const material = templates.of({ key: 'before', hot: 'glow.wgsl' }, before);
		templates.update('glow.wgsl', [{ ...shader(), locations: [0, 1] }]);
		// A module that loads after the update, such as a lazy import, with the WGSL of before.
		const later = templates.of({ key: 'before', hot: 'later.ts#0' }, before);
		expect(later).not.toBe(material);
		const locationsOf = (template: number) =>
			sent.filter(([sentTo]) => sentTo === template).map(([, sentShader]) => sentShader.locations);
		expect(locationsOf(material)).toEqual([[0], [0, 1]]);
		expect(locationsOf(later)).toEqual([[0]]);
	});

	/** A shader whose builds load one by one, on the dev server. */
	const byWord = (): CustomShader => ({ ...shader(true), words: true });

	test('wait for the thread that draws before they load a build of the dev server', async () => {
		const { templates, builds } = recording('wgsl');
		const loads: number[] = [];
		const later = async (_: string, word: number) => {
			loads.push(word);
			return { build: wgsl(word) } as unknown as ShaderVariants;
		};
		const template = templates.of({ key: 'a' }, () => [byWord()], later);
		expect(loads).toEqual([]);
		templates.answer(template, SKIN | 1);
		await settle();
		expect(loads).toEqual([SKIN | 1]);
		expect(builds).toHaveLength(1);
	});

	test('never send a build of the old WGSL after a hot update, and load each again from the new', async () => {
		const { templates, builds } = recording('wgsl');
		let arrive = (_: ShaderVariants) => {};
		const old = () =>
			new Promise<ShaderVariants>((resolve) => {
				arrive = resolve;
			});
		const next = async (_: string, word: number) =>
			({ newer: wgsl(word) }) as unknown as ShaderVariants;
		const template = templates.of({ key: 'a', hot: 'a.wgsl' }, () => [byWord()], old);
		templates.answer(template, SKIN);
		templates.update('a.wgsl', [byWord()], next);
		arrive({ older: wgsl(SKIN) } as unknown as ShaderVariants);
		await settle();
		expect(builds).toEqual([]);
		templates.answer(template, SKIN);
		await settle();
		expect(builds.map(([, , sent]) => Object.keys(sent))).toEqual([['newer']]);
		// A module that runs again after the update draws with the update's builds.
		const { templates: fresh, builds: got } = recording('wgsl');
		fresh.update('a.wgsl', [byWord()], next);
		fresh.answer(
			fresh.of({ key: 'a', hot: 'a.wgsl' }, () => [byWord()], old),
			SKIN,
		);
		await settle();
		expect(got.map(([, , sent]) => Object.keys(sent))).toEqual([['newer']]);
	});

	test('answer an ask for a template without such builds with a reason', () => {
		const { templates, builds } = recording('wgsl');
		const template = templates.of({}, () => [shader()]);
		templates.answer(template, SKIN);
		expect(builds).toEqual([[template, SKIN, 'the sketch holds no such builds']]);
	});
});
