import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import * as creek from './creek/parts';
import * as island from './island/parts';

/** A scene's words, what it asks for with each, and the key that each word changes, with its value. */
const SCENES = {
	creek: {
		...creek,
		changes: {
			plants: ['plants', false],
			trees: ['trees', false],
			crowns: ['crowns', false],
			shrubs: ['shrubs', false],
			grass: ['grass', false],
			litter: ['litter', false],
			leaves: ['leaves', false],
			water: ['water', false],
			state: ['state', false],
			clouds: ['clouds', false],
			'broken-stones': ['brokenStones', false],
			cliff: ['cliff', false],
			rainbow: ['rainbow', false],
			relief: ['relief', false],
			bounce: ['bounce', false],
			ao: ['ao', false],
			'sky-fog': ['skyFog', false],
			exposure: ['exposure', false],
			vignette: ['vignette', false],
		},
	},
	island: {
		...island,
		changes: {
			ao: ['ao', false],
			'sky-fog': ['skyFog', false],
			'far-shadows': ['farShadows', false],
			shore: ['shore', false],
			'hex-tiling': ['hexTiling', false],
			masks: ['masks', false],
			'lamp-shadows': ['shadowedLamps', { low: 0, medium: 0, high: 0, ultra: 0 }],
		},
	},
} as const;

/** The text of a scene's own files, without its tests and its list of parts. */
async function sources(scene: string): Promise<string> {
	const folder = `${import.meta.dir}/${scene}`;
	const files = readdirSync(folder).filter(
		(name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'parts.ts',
	);
	return (await Promise.all(files.map((name) => Bun.file(`${folder}/${name}`).text()))).join('\n');
}

describe.each(['creek', 'island'] as const)("the %s's `?without=` words", (name) => {
	const { PARTS, partsOf, changes } = SCENES[name];
	const all = partsOf() as Record<string, unknown>;

	test('each word changes its own part of what the scene asks for, and nothing else', () => {
		expect(Object.keys(changes).sort()).toEqual([...PARTS].sort());
		for (const [word, [key, value]] of Object.entries(changes)) {
			const without = partsOf(new Set([word])) as Record<string, unknown>;
			expect(all[key]).not.toEqual(value);
			expect(without).toEqual({ ...all, [key]: value });
		}
	});

	test('the scene reads every part, and reads the words nowhere else', async () => {
		const text = await sources(name);
		for (const [key] of Object.values(changes))
			expect(text).toMatch(new RegExp(`arts\\.${key}\\b|ARTS\\.${key}\\b`));
		expect(text.match(/[wW](?:ITHOUT|ithout)\??\.has/g)).toBeNull();
		expect(text.match(/get\('without'\)/g)).toHaveLength(1);
	});

	test('the pass and the switch of ambient occlusion start from the same part', async () => {
		const text = await Bun.file(`${import.meta.dir}/${name}/sketch.ts`).text();
		expect(text).toContain('ao: PARTS.ao,');
		expect(text).toContain('ao: PARTS.ao !== false,');
	});

	test('the measuring guide names every word', async () => {
		const guide = await Bun.file(`${import.meta.dir}/../../.dev/devices.md`).text();
		const at = guide.indexOf(name === 'creek' ? '- The Creek takes' : '- The Island takes');
		const entry = guide.slice(at, guide.indexOf('\n- ', at + 1));
		for (const word of PARTS) expect(entry).toContain(`\`${word}\``);
	});
});
