// Replaces a running engine's scene with a second sketch's and back, on both GPU paths. The page
// draws an unlit marker that covers the middle of the view, so the center pixel names the scene:
// red for the first sketch, green for the second, white for the first sketch's other start data,
// and black for a failed setup, which leaves no half-built scene.
import { expect, test } from '@playwright/test';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

interface Center {
	r: number;
	g: number;
	b: number;
}

interface SceneMessage {
	name: 'a' | 'b';
	color: string;
	textureBytes: number;
	geometryBytes: number;
	loaded: number;
}

interface StageReport {
	stage: string;
	done: number;
	total: number;
	unit: string;
}

interface SwapResult {
	ok: boolean;
	error?: string;
	creations: number;
	workers: number;
	workersAfterSwap: number;
	workersAfterAll: number;
	firstNames?: string[];
	secondNames?: string[];
	failedNames?: string[];
	firstA: SceneMessage;
	secondB: SceneMessage;
	whiteScene: SceneMessage;
	cachedScene: Center;
	materialFailure: string;
	materialCode: string;
	staleEmpty: Center;
	staleNames?: string[];
	freshRecovered: Center;
	red: Center;
	green: Center;
	white: Center;
	empty: Center;
	recovered: Center;
	kept: Center;
	cancelledCenter: Center;
	finalCenter: Center;
	destroyed: string[];
	stages: string[];
	order: string[];
	decode?: StageReport;
	upload?: StageReport;
	setupFailure: string;
	setupCode: string;
	moduleFailure: string;
	cancelFailure: string;
	pausedFailure: string;
	pausedCode: string;
	canvas: { width: number; height: number };
	swapMs: number;
	coldMs: number;
	swapWasmBytes: number | null;
	coldWasmBytes: number | null;
	beforeFps: number;
	afterFps: number;
	coldScene: Center;
	startMarks: Record<string, string>;
	swapMarks: Record<string, string>;
	restartMarks: Record<string, string>;
}

/** The readiness marks that a start writes on its canvas, in the order of this page's start. */
const START_MARKS = [
	'data-null3d-engine-start',
	'data-null3d-core-ready',
	'data-null3d-setup-start',
	'data-null3d-decode-done',
	'data-null3d-setup-end',
	'data-null3d-pipelines-ready',
	'data-null3d-upload-done',
	'data-null3d-first-frame',
	'data-null3d-textures-resident',
	'data-null3d-scene-built',
	'data-null3d-settled',
];

const isRed = (center: Center) => center.r > 160 && center.g < 90 && center.b < 90;
const isGreen = (center: Center) => center.g > 160 && center.r < 90 && center.b < 90;
const isWhite = (center: Center) => center.r > 160 && center.g > 160 && center.b > 160;
const isBlack = (center: Center) => center.r < 50 && center.g < 50 && center.b < 50;

// The frame rate after the swap is a timing check, so these tests run alone: beside another test
// on CI's shared cores, the measured frames are starved whatever the engine does.
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a running engine swaps its scene in place, on ${gpu}`, ALONE, async ({ page }) => {
		test.setTimeout(240_000);
		await page.goto(`scene-swap.html?gpu=${gpu}`);
		const result = await pageResult<SwapResult>(page, 200_000);
		expect(result.error).toBeUndefined();
		expect(result.ok).toBe(true);

		// One engine for every scene: the page called createEngine once, and no worker came or went.
		expect(result.creations).toBe(1);
		expect(result.workersAfterSwap).toBe(result.workers);
		expect(result.workersAfterAll).toBe(result.workers);

		// Each scene draws the first frame of its swap.
		expect(isRed(result.red)).toBe(true);
		expect(isGreen(result.green)).toBe(true);
		expect(isWhite(result.white)).toBe(true);
		expect(isRed(result.recovered)).toBe(true);
		expect(isRed(result.finalCenter)).toBe(true);

		// A setup that throws leaves no half-built scene, and the engine swaps again after it.
		expect(result.empty && isBlack(result.empty)).toBe(true);
		expect(result.setupFailure).toContain('fails on purpose');
		expect(result.setupCode).toBe('E1405');
		expect(result.failedNames ?? []).not.toContain('fail-marker');
		expect(result.failedNames ?? []).not.toContain('a-marker');

		// A module that does not load, and a cancel before the swap commits, both keep the old scene.
		expect(result.moduleFailure.length).toBeGreaterThan(0);
		expect(isRed(result.kept)).toBe(true);
		expect(result.cancelFailure).toContain('cancelled by the page');
		expect(isRed(result.cancelledCenter)).toBe(true);
		expect(result.pausedFailure).toContain('paused');
		expect(result.pausedCode).toBe('E1427');

		// The old scene's objects are gone from the scene that replaced it.
		if (result.secondNames) {
			expect(result.firstNames).toContain('a-marker');
			expect(result.secondNames).toContain('b-marker');
			expect(result.secondNames).not.toContain('a-marker');
		}

		// A material that the previous setup cached belongs to that setup: the swap that replaced it
		// freed it, and a setup that reuses it rejects with E1101 that says how to fix it, leaving no
		// scene. A setup that makes a fresh material draws again.
		expect(isRed(result.cachedScene)).toBe(true);
		expect(result.materialCode).toBe('E1101');
		expect(result.materialFailure).toContain('engine.swapScene() freed it');
		expect(result.materialFailure).toContain('make the material again');
		expect(isBlack(result.staleEmpty)).toBe(true);
		expect(result.staleNames ?? []).not.toContain('a-marker');
		expect(isWhite(result.freshRecovered)).toBe(true);

		// The new scene's texture memory is its own, not the old scene's plus its own: the same
		// sketch swapped in again reports the figure that its first load did.
		expect(result.firstA.loaded).toBe(3);
		expect(result.secondB.loaded).toBe(5);
		expect(result.whiteScene.loaded).toBe(3);
		expect(Math.abs(result.whiteScene.textureBytes - result.firstA.textureBytes)).toBeLessThan(
			1024,
		);

		// The old sketch's onDestroy ran when its scene went.
		expect(result.destroyed).toContain('a');

		// The stages arrive in order, and the texture counts reach their totals.
		expect(result.order).toEqual(['prepare', 'dispose', 'setup', 'first-frame']);
		expect(result.decode?.unit).toBe('textures');
		expect(result.upload?.unit).toBe('textures');
		expect(result.decode?.total).toBeGreaterThanOrEqual(5);
		expect(result.decode?.done).toBe(result.decode?.total);
		expect(result.upload?.total).toBe(result.decode?.total);
		expect(result.upload?.done).toBe(result.upload?.total);

		// The frame rate comes back after the swap, rather than staying lower with the old scene's load.
		expect(result.beforeFps).toBeGreaterThan(0);
		expect(result.afterFps).toBeGreaterThan(result.beforeFps * 0.5);

		// The readiness marks describe the start: the swaps leave them as they were, and a new
		// engine on the same canvas replaces them with its own, so no mark of the old start stays.
		expect(Object.keys(result.startMarks).sort()).toEqual(
			[...START_MARKS, 'data-null3d-pipelines-count'].sort(),
		);
		expect(result.swapMarks).toEqual(result.startMarks);
		const restarted = Number(result.restartMarks['data-null3d-engine-start']);
		expect(restarted).toBeGreaterThan(Number(result.startMarks['data-null3d-textures-resident']));
		for (const name of START_MARKS.filter((mark) => mark in result.restartMarks))
			expect(Number(result.restartMarks[name])).toBeGreaterThanOrEqual(restarted);
		expect(Number(result.restartMarks['data-null3d-first-frame'])).toBeGreaterThan(restarted);

		// The swap and a cold start of the same scene, for the figures that the docs publish.
		expect(isGreen(result.coldScene)).toBe(true);
		console.log(
			`${gpu}: swap ${Math.round(result.swapMs)} ms, cold start ${Math.round(result.coldMs)} ms; wasm ${result.swapWasmBytes} vs ${result.coldWasmBytes} bytes`,
		);
	});

for (const [note, switches] of [
	['with the sketch on the page', 'gpu=webgpu&sketch-thread=main'],
	['in low-latency mode', 'gpu=webgpu&latency=low'],
] as const)
	test(`a running engine swaps its scene in place, ${note}`, async ({ page }) => {
		test.setTimeout(240_000);
		await page.goto(`scene-swap.html?${switches}`);
		const result = await pageResult<SwapResult>(page, 200_000);
		expect(result.error).toBeUndefined();
		expect(result.ok).toBe(true);
		expect(result.creations).toBe(1);
		expect(isRed(result.red)).toBe(true);
		expect(isGreen(result.green)).toBe(true);
		expect(isRed(result.finalCenter)).toBe(true);
		expect(result.order).toEqual(['prepare', 'dispose', 'setup', 'first-frame']);
	});
