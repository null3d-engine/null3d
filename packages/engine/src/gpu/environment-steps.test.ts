import { describe, expect, test } from 'bun:test';
import { SKY_MAP } from '../scene/builtin-environments';
import {
	blendShare,
	blendStep,
	firstBlend,
	levelOffsets,
	SHARE_OFFSET,
	SKY_FILTER,
	STEP_BYTES,
	skyRows,
	skyStages,
	skySteps,
} from './environment-steps';

describe("a sky map's draws", () => {
	test('draw every level of the chain from the sky, one under another, then filter each level', () => {
		const [steps] = skySteps(256, 6, 256);
		const chain = steps.filter((step) => step.pipeline === 'sky');
		expect(chain.map((step) => [step.level, step.size, step.row])).toEqual([
			[0, 256, 0],
			[1, 128, 256],
			[2, 64, 384],
			[3, 32, 448],
			[4, 16, 480],
			[5, 8, 496],
			[6, 4, 504],
			[7, 2, 508],
			[8, 1, 510],
		]);
		// The last level ends on the target's last row.
		expect((chain.at(-1)?.row ?? 0) + 1).toBe(skyRows(256));
		expect(chain.map((step) => step.samples)).toEqual([1, 2, 2, 2, 2, 2, 2, 2, 2]);
		expect(chain[0]?.into).toEqual(['chain', 'target']);
		expect(chain.slice(1).every((step) => step.into.length === 1)).toBe(true);
		const filtered = steps.filter((step) => step.pipeline === 'prefilter');
		expect(filtered.map((step) => [step.level, step.size, step.samples, step.row])).toEqual([
			[1, 128, SKY_FILTER.samples, 0],
			[2, 64, 2 * SKY_FILTER.samples, 0],
			[3, 32, 4 * SKY_FILTER.samples, 0],
			[4, 16, 8 * SKY_FILTER.samples, 0],
			[5, 8, 16 * SKY_FILTER.samples, 0],
		]);
		// Level i of n holds perceptual roughness 1 - sqrt(1 - i / (n - 1)), as a file's map does.
		expect(filtered.at(-1)?.value).toBe(1);
		expect(filtered[0]?.value).toBeCloseTo(1 - Math.sqrt(0.8), 6);
	});

	test("write each draw's size, directions, source size and row into its slot", () => {
		const [steps, values] = skySteps(16, 4, 256);
		const words = new Uint32Array(values);
		const floats = new Float32Array(values);
		expect(values.byteLength).toBe(steps.length * 256);
		steps.forEach((step, k) => {
			const at = (k * 256) / 4;
			expect([...words.subarray(at, at + 4)]).toEqual([step.size, step.samples, 16, step.row]);
			expect(floats[at + 4]).toBeCloseTo(step.value, 6);
			expect(floats[at + 5]).toBe(1);
		});
		expect(STEP_BYTES).toBeLessThanOrEqual(256);
	});

	test('split the chain by faces, and each filtered level into stages of one face of level 1 at most', () => {
		const stages = skyStages(256, 6);
		const [steps] = skySteps(256, 6, 256);
		const at = (part: { step: number; first: number; faces: number }) =>
			`${steps[part.step]?.pipeline} ${steps[part.step]?.level} ${part.first}+${part.faces}`;
		expect(stages.map((parts) => parts.map(at).join(', '))).toEqual([
			...[0, 1, 2, 3, 4, 5].map((face) =>
				[0, 1, 2, 3, 4, 5, 6, 7, 8].map((level) => `sky ${level} ${face}+1`).join(', '),
			),
			...[0, 1, 2, 3, 4, 5].map((face) => `prefilter 1 ${face}+1`),
			'prefilter 2 0+2',
			'prefilter 2 2+2',
			'prefilter 2 4+2',
			'prefilter 3 0+3',
			'prefilter 3 3+3',
			'prefilter 4 0+6',
			'prefilter 5 0+6',
			'',
		]);
		// The core counts the stages that the sketch's side tells it, and captures the map's light at
		// the stage that the page names: after the chain is whole, and early enough that the read
		// lands before the last stage publishes the levels.
		expect(stages.length).toBe(SKY_MAP.stages);
		const pipelineOf = (stage: number) => stages[stage]?.map((part) => steps[part.step]?.pipeline);
		expect(pipelineOf(SKY_MAP.capture)).not.toContain('sky');
		expect(pipelineOf(SKY_MAP.capture - 1)).toBeDefined();
		expect(
			stages.findLastIndex((parts) => parts.some((p) => steps[p.step]?.pipeline === 'sky')),
		).toBeLessThan(SKY_MAP.capture);
		expect(SKY_MAP.capture).toBeLessThanOrEqual(SKY_MAP.stages - 2);
		// Every face of every draw of a fill runs once. The blends come after them, outside the plan.
		const runs = stages
			.flat()
			.flatMap((part) =>
				Array.from({ length: part.faces }, (_, k) => part.step * 6 + part.first + k),
			);
		expect(runs.sort((a, b) => a - b)).toEqual(
			Array.from({ length: firstBlend(256, 6) * 6 }, (_, k) => k),
		);
	});

	test('lay each level out after the one before, rows of six faces', () => {
		const tight = (size: number) => 6 * size * 4;
		expect(levelOffsets(8, 4, tight)).toEqual([0, 1536, 1920, 2016, 2040]);
	});

	test('take a finer filter for comparisons', () => {
		const [steps] = skySteps(16, 3, 256, { samples: 1024, chainSamples: 16 });
		expect(steps.slice(0, firstBlend(16, 3)).map((step) => step.samples)).toEqual([
			1, 2, 4, 8, 16, 1024, 2048,
		]);
	});
});

describe("a sky map's blend", () => {
	test("blend each of the map's levels last, in the rows of the chain's level of its size", () => {
		const [steps] = skySteps(256, 6, 256);
		const blends = steps.slice(firstBlend(256, 6));
		expect(blends.map((step) => [step.pipeline, step.level, step.size, step.row])).toEqual([
			['blend', 0, 256, 0],
			['blend', 1, 128, 256],
			['blend', 2, 64, 384],
			['blend', 3, 32, 448],
			['blend', 4, 16, 480],
			['blend', 5, 8, 496],
		]);
		// Each reads the map and the new levels at its own level, and its texels go into the map.
		expect(blends.map((step) => step.value)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(blends.every((step) => step.source === 'map' && step.into[0] === 'target')).toBe(true);
		// The share that a stage writes sits in the step's last word, past the values it is made with.
		expect(SHARE_OFFSET + 4).toBe(STEP_BYTES);
	});

	test("number a blend's steps after the fill's stages, the hand-over first", () => {
		const count = SKY_MAP.stages;
		expect(blendStep(0, count)).toBe(-1);
		expect(blendStep(count - 1, count)).toBe(-1);
		expect(blendStep(count, count)).toBe(0);
		expect(blendStep(2 * count, count)).toBe(count);
	});

	test('move the levels an even share of the whole way each step, and land the new ones exactly', () => {
		const count = SKY_MAP.stages;
		// A texel that the map holds at 0 and the new levels at 1, mixed as the shader mixes it, from
		// the light that the step before left.
		let shown = 0;
		const held: number[] = [];
		for (let step = 1; step <= count; step++) {
			const share = blendShare(step, count);
			shown = shown * (1 - share) + 1 * share;
			held.push(shown);
		}
		for (const [k, value] of held.entries()) expect(value).toBeCloseTo((k + 1) / count, 12);
		expect(blendShare(count, count)).toBe(1);
		expect(held.at(-1)).toBe(1);
	});
});
