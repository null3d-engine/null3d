// A production build's first frame builds the same pipelines as the dev server's, on both GPU
// paths. The page's two custom materials come from one WGSL literal that unpacks at each call, and
// share one template in both builds. The engine keeps the list of the pipelines built up to the
// first frame that draws, past the frames that only uploaded the scene's maps, and its count of the
// first frame's pipelines is that list's length, which the first-frame progress report carries too.
// A GPU loss after the start leaves the stored list as the start wrote it. Both builds store the
// same start conditions with the list. The test runs in the
// production build project, which serves the built page, and loads the same page from the dev
// server, which every run starts.
import { expect, test } from '@playwright/test';
import { SHADING_CUSTOM_FIRST } from '../../packages/engine/src/generated/core.ts';
import {
	OP_CREATE_COMPUTE_PIPELINE,
	OP_CREATE_RENDER_PIPELINE,
} from '../../packages/engine/src/generated/gpu.ts';
import { pageResult } from '../lib/page-result.ts';
import { HTTP_PORT } from '../lib/server.ts';

interface ParityResult {
	error?: string;
	tier: string;
	conditions: unknown;
	list: { commands: StoredCommand[]; lateCode?: number } | null;
	firstFramePipelines: number | null;
	firstFrameProgress?: { done: number; total: number; unit: string };
	writesBeforeLoss: number;
	gpuLosses: number;
	framesAfterLoss: number;
	listAfterLoss: { commands: StoredCommand[]; lateCode?: number } | null;
	writes: number[];
	failures: string[];
}

/** One command of a stored pipeline list. */
interface StoredCommand {
	op: number;
	template: number | { key: string; place: number };
	operands: number[];
}

/** One pipeline of a stored list, with its operands by name. */
interface Pipeline {
	kind: 'render' | 'compute';
	template: number | { key: string; place: number };
	permutation: number;
	formats?: [number, number];
	samples?: number;
	state?: number;
	vertexFormat?: number;
	bias?: [number, number];
}

/** The pipelines of a stored list, in its order. */
function decode(list: { commands: readonly StoredCommand[] }): Pipeline[] {
	const pipelines: Pipeline[] = [];
	for (const [at, command] of list.commands.entries()) {
		const { op, template, operands } = command;
		if (op === OP_CREATE_COMPUTE_PIPELINE) {
			const [permutation] = operands as [number];
			pipelines.push({ kind: 'compute', template, permutation });
		} else if (op === OP_CREATE_RENDER_PIPELINE) {
			const [permutation, color, depth, samples, state, vertex, bias, slope] = operands as number[];
			pipelines.push({
				kind: 'render',
				template,
				permutation: permutation as number,
				formats: [color as number, depth as number],
				samples,
				state,
				vertexFormat: vertex,
				bias: [bias as number, slope as number],
			});
		} else throw new Error(`the stored list holds the op ${op} at command ${at}`);
	}
	return pipelines;
}

/** The page's result at `url`, with the checks that each build's start must pass on its own. */
async function startAt(page: import('@playwright/test').Page, url: string, tier: string) {
	await page.goto(url);
	const result = await pageResult<ParityResult>(page, 90_000);
	expect(result.error, url).toBeUndefined();
	expect(result.failures, url).toEqual([]);
	expect(result.tier, url).toBe(tier);
	if (!result.list) throw new Error(`${url} stored no pipeline list`);
	const pipelines = decode(result.list);
	expect(pipelines.length, url).toBeGreaterThan(0);
	// The engine's count is the stored list's length, and the progress report carries it.
	expect(result.firstFramePipelines, url).toBe(pipelines.length);
	expect(result.firstFrameProgress, url).toEqual({
		done: pipelines.length,
		total: pipelines.length,
		unit: 'pipelines',
	});
	// The two glowing materials draw with one template.
	const custom = new Set(
		pipelines
			.filter((p) => typeof p.template !== 'number' || p.template >= SHADING_CUSTOM_FIRST)
			.map((p) => (typeof p.template === 'number' ? p.template : JSON.stringify(p.template))),
	);
	expect([...custom], url).toHaveLength(1);
	// The new device after the loss drew, and stored no list of its own.
	expect(result.gpuLosses, url).toBe(1);
	expect(result.framesAfterLoss, url).toBeGreaterThan(0);
	expect(result.writes, url).toEqual([result.list.commands.length]);
	expect(result.listAfterLoss, url).toEqual(result.list);
	return { pipelines, count: result.firstFramePipelines, conditions: result.conditions };
}

for (const { gpu, tier } of [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'webgl2', tier: 'webgl2' },
])
	test(`a production build's first frame builds the dev server's pipelines on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const query = `gpu=${gpu}&preset=low`;
		const dev = await startAt(
			page,
			`http://localhost:${HTTP_PORT}/tests/pages/pipeline-parity.html?${query}`,
			tier,
		);
		const production = await startAt(page, `pipeline-parity.html?${query}`, tier);
		const kinds = ({ pipelines }: typeof dev) =>
			`${pipelines.filter((p) => p.kind === 'render').length} render and ${pipelines.filter((p) => p.kind === 'compute').length} compute`;
		console.log(
			`${gpu}: the dev server's first frame built ${dev.count} pipelines (${kinds(dev)}), the production build's ${production.count} (${kinds(production)})`,
		);
		// Both starts ran under the same conditions: GPU path, the device's shader
		// bits, preset and screen format. A build that ignored a switch fails here.
		expect(production.conditions).toEqual(dev.conditions);
		expect(production.pipelines).toEqual(dev.pipelines);
		expect(production.count).toBe(dev.count);
	});
