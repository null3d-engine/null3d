// Judges the recorded costs of the showcase demos against the quality presets' fixed limits. It
// draws nothing: `tools/showcase-limits.ts` measures the pages on a developer's machine. So it sees
// a demo whose files changed since its figures, a demo that passes a limit and a limit that
// changed. It does not see a change of the engine that makes the same demo cost more.
import { describe, expect, it } from 'bun:test';
import { DEMOS } from '../examples/demos.ts';
import {
	CANVAS,
	COSTS,
	type Costs,
	demoHash,
	LIMITED_PRESETS,
	type LimitsRecord,
	limitOf,
	limitProblems,
	readRecord,
} from './lib/showcase-limits.ts';

/** The cuts that the showcases draw with, as `<demo> <preset> <cost>`. */
const CUTS = new Set<string>([]);

const showcases = DEMOS.filter((demo) => demo.group === 'Showcase').map((demo) => demo.name);

describe('the fixed limits of Low, Medium and High', () => {
	it('hold every showcase demo', () => {
		expect(limitProblems(readRecord(), CUTS, showcases)).toEqual([]);
	});

	const costs = (over: Partial<Costs> = {}): Costs => ({
		textures: { used: 1, asked: 1, limit: 10, cut: false },
		geometry: { used: 2, asked: 2, limit: 10, cut: false },
		shadows: { used: 3, asked: 3, limit: 10, cut: false },
		pixels: { used: 10, asked: 10, limit: 10, cut: false },
		...over,
	});
	const entry = (high: Costs = costs()) => ({
		files: 'now',
		presets: { low: costs(), medium: costs(), high },
	});
	const problems = (record: LimitsRecord, cuts: string[] = [], limit = 10) =>
		limitProblems(
			record,
			new Set(cuts),
			['bay'],
			() => 'now',
			() => limit,
		);

	it('pass a showcase that stays within each limit', () => {
		expect(problems({ bay: entry() })).toEqual([]);
	});

	it('name a cost past its limit, with the demo and the preset', () => {
		const past = costs({ geometry: { used: 11, asked: 11, limit: 10, cut: false } });
		expect(problems({ bay: entry(past) })).toEqual(['bay at high: geometry take 11 of 10']);
	});

	it('name a limit that changed since the figures, and a cost that it no longer holds', () => {
		const found = problems({ bay: entry() }, [], 9);
		expect(found).toHaveLength(LIMITED_PRESETS.length * (COSTS.length + 1));
		expect(found[0]).toStartWith('bay at low ran with a limit of 10 on textures, now 9');
		expect(found).toContain('bay at low: pixels take 10 of 9');
	});

	it('name a cut that no one listed, and a listed cut that is gone', () => {
		const cut = entry(costs({ shadows: { used: 3, asked: 12, limit: 10, cut: true } }));
		expect(problems({ bay: cut })).toEqual([
			'bay at high: the limit on shadows cuts the scene, which asks for 12 of 10',
		]);
		expect(problems({ bay: cut }, ['bay high shadows'])).toEqual([]);
		expect(problems({ bay: entry() }, ['bay high shadows'])).toEqual([
			'bay high shadows is a known cut, and nothing is cut there',
		]);
	});

	it('name a demo or a preset without figures, changed files, and a demo that has gone', () => {
		expect(problems({})).toEqual([
			'bay has no figures: run bun tools/showcase-limits.ts --demo bay',
		]);
		const { high: _, ...light } = entry().presets;
		expect(problems({ bay: { files: 'now', presets: light } })).toEqual([
			'bay has no figures at high: run bun tools/showcase-limits.ts --demo bay --preset high',
		]);
		expect(problems({ bay: { ...entry(), files: 'old' } })).toEqual([
			'bay changed since its figures: run bun tools/showcase-limits.ts --demo bay',
		]);
		expect(problems({ bay: entry(), quay: entry() })).toEqual([
			'quay has figures and is no showcase demo',
		]);
	});

	it('read each limit from its preset, in bytes and pixels', () => {
		expect(limitOf('high', 'textures')).toBe(1024 * 1024 * 1024);
		expect(limitOf('low', 'textures')).toBe(256 * 1024 * 1024);
		expect(limitOf('high', 'pixels')).toBe(6016 * 3384);
	});

	it('are measured on the largest canvas that each preset draws', () => {
		for (const preset of LIMITED_PRESETS)
			expect(CANVAS[preset].width * CANVAS[preset].height).toBe(limitOf(preset, 'pixels'));
	});

	it('give each showcase a hash of its own files', () => {
		const hashes = showcases.map((name) => demoHash(name));
		expect(new Set(hashes).size).toBe(showcases.length);
		for (const hash of hashes) expect(hash).toMatch(/^[0-9a-f]{16}$/);
	});
});
