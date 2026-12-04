import { describe, expect, it } from 'bun:test';
import { UsageError } from '../args.js';
import { NETWORKS, PROFILE_NAMES, PROFILES } from './profiles.js';
import { summarizeRequests } from './requests.js';
import {
	budgetChecks,
	megabytes,
	parseStartArgs,
	type StartReport,
	startMedians,
	startSummary,
} from './start.js';
import type { StartRun } from './start-run.js';

/** What parsing `args` throws, as the message a person sees. */
function mistake(args: string[]): string {
	try {
		parseStartArgs(args);
	} catch (error) {
		expect(error).toBeInstanceOf(UsageError);
		return (error as Error).message;
	}
	throw new Error('the arguments were read');
}

/** A start that drew its first frame at `first`, with its other marks before it. */
function started(first: number, overrides: Partial<StartRun> = {}): StartRun {
	const requests = [
		{
			url: 'https://x.test/',
			method: 'GET',
			type: 'Document',
			thread: 'page' as const,
			status: 200,
			protocol: 'h2',
			encoding: 'br',
			contentRange: null,
			cached: false,
			transferBytes: 1000,
			decodedBytes: 4000,
			startMs: 0,
			endMs: 50,
		},
		{
			url: 'https://x.test/late.ktx2',
			method: 'GET',
			type: 'Fetch',
			thread: 'worker' as const,
			status: 200,
			protocol: 'h2',
			encoding: null,
			contentRange: null,
			cached: false,
			transferBytes: 2_000_000,
			decodedBytes: 2_000_000,
			startMs: 60,
			endMs: first + 100,
		},
	];
	return {
		ok: true,
		marks: {
			'engine-start': 100,
			'core-ready': 400,
			'setup-start': 450,
			'decode-done': first - 300,
			'setup-end': first - 250,
			'pipelines-ready': first - 100,
			'upload-done': first - 50,
			'textures-resident': first - 50,
			'first-frame': first,
		},
		order: [
			'engine-start',
			'core-ready',
			'setup-start',
			'decode-done',
			'setup-end',
			'pipelines-ready',
			'upload-done',
			'textures-resident',
			'first-frame',
		],
		missing: [],
		performanceMarks: {},
		pipelines: 23,
		pipelineLists: [
			{
				key: 'null3d.pipelines:https://x.test/sketch.js',
				conditions: '["0.1.8","webgpu",3,"low","bgra8unorm"]',
				words: 236,
				render: 23,
				compute: 2,
			},
		],
		navigation: { responseEnd: 40, domContentLoaded: 80, load: 90 },
		device: {
			coarsePointer: true,
			screen: [412, 915],
			devicePixelRatio: 2.625,
			processors: 8,
			memoryGB: 8,
		},
		workers: {
			attached: 4,
			cpuSlowed: 0,
			cpuRefused:
				'Emulation.setCPUThrottlingRate: Operation is only supported for pages, not workers',
			networkLimited: 4,
		},
		totals: summarizeRequests(requests, first),
		requests,
		wallMs: first + 2000,
		...overrides,
	};
}

describe('the profiles', () => {
	it('are the five that the docs name, each on a network of the shared table', () => {
		expect(PROFILE_NAMES).toEqual(['phone-20', 'phone-10', 'phone-slow-cpu', 'slow-4g', 'desktop']);
		for (const name of PROFILE_NAMES) expect(NETWORKS[PROFILES[name].network]).toBeDefined();
	});

	it('give the phones a 20 or 10 Mbit/s link with 100 ms round trips and a 4x or 6x slower CPU', () => {
		expect(NETWORKS['mobile-20'].conditions).toEqual({
			offline: false,
			latency: 100,
			downloadThroughput: 2_500_000,
			uploadThroughput: 625_000,
		});
		expect(NETWORKS['mobile-10'].conditions.downloadThroughput).toBe(1_250_000);
		expect([
			PROFILES['phone-20'].cpu,
			PROFILES['phone-10'].cpu,
			PROFILES['phone-slow-cpu'].cpu,
		]).toEqual([4, 4, 6]);
		expect(PROFILES['phone-slow-cpu'].network).toBe('mobile-20');
		expect(PROFILES.desktop).toMatchObject({ network: 'full', cpu: 1, phone: null });
		expect(PROFILES['slow-4g']).toMatchObject({ network: 'slow-4g', cpu: 1, phone: null });
	});
});

describe('parseStartArgs', () => {
	it('times three cold starts of / under phone-20 by default', () => {
		expect(parseStartArgs([])).toEqual({
			page: '/',
			profiles: ['phone-20'],
			runs: 3,
			out: 'bench-start.json',
			timeoutMs: 600_000,
			help: false,
		});
	});

	it('takes several profiles, a budget file, a Vite config and a page with a query', () => {
		expect(
			parseStartArgs([
				'--profile',
				'phone-20,desktop',
				'--runs',
				'1',
				'--budget',
				'budget.json',
				'--config',
				'vite.build.config.ts',
				'--page',
				'/?venue=falmouth',
				'--timeout',
				'30',
			]),
		).toMatchObject({
			page: '/?venue=falmouth',
			profiles: ['phone-20', 'desktop'],
			runs: 1,
			budget: 'budget.json',
			config: 'vite.build.config.ts',
			timeoutMs: 30_000,
		});
	});

	it('names a profile it does not have, a repeated one, and other wrong values', () => {
		expect(mistake(['--profile', 'phone-5'])).toBe(
			'--profile takes profiles from phone-20, phone-10, phone-slow-cpu, slow-4g, desktop, joined by commas, such as phone-20,desktop, not "phone-5"',
		);
		expect(mistake(['--profile', 'desktop,desktop'])).toContain('not "desktop,desktop"');
		expect(mistake(['--runs', '0'])).toBe('--runs takes a whole number from 1, such as 3, not "0"');
		expect(mistake(['--out', 'start.txt'])).toBe('--out must name a .json file, not "start.txt"');
		expect(mistake(['--budget', 'budget.yaml'])).toBe(
			'--budget must name a .json file, not "budget.yaml"',
		);
		expect(mistake(['--page', 'https://x.test/'])).toContain('--page takes a path');
		expect(mistake(['--gpu', 'webgl2'])).toBe('--gpu is not one of its options');
	});
});

describe('startMedians', () => {
	it('takes the median of each mark, the pipelines and the bytes over the runs that drew', () => {
		const failed: StartRun = { ...started(1), ok: false, error: 'the engine drew no first frame' };
		const medians = startMedians([started(3000), started(1000), started(2000), failed]);
		expect(medians).toMatchObject({
			runs: 3,
			pipelines: 23,
			firstFrameBytes: 1000,
			transferBytes: 2_001_000,
			decodedBytes: 2_004_000,
			requests: 2,
		});
		expect(medians.marks['first-frame']).toBe(2000);
		expect(medians.marks['engine-start']).toBe(100);
	});

	it('leaves out a mark that no run reached', () => {
		const run = started(1000);
		delete run.marks['textures-resident'];
		const medians = startMedians([run]);
		expect(medians.marks['textures-resident']).toBeUndefined();
		expect(startMedians([]).pipelines).toBeNull();
	});
});

describe('budgetChecks', () => {
	const medians = startMedians([started(2000)]);

	it('checks each limit that is set, and fails a mark that no run reached', () => {
		const checks = budgetChecks(
			'phone-20',
			{
				maxMs: { 'first-frame': 1500, 'core-ready': 500 },
				maxPipelines: 23,
				maxFirstFrameBytes: 999,
			},
			{ ...medians, marks: { ...medians.marks, 'core-ready': undefined } },
		);
		expect(checks).toEqual([
			{ profile: 'phone-20', limit: 'maxMs.core-ready', value: null, max: 500, ok: false },
			{ profile: 'phone-20', limit: 'maxMs.first-frame', value: 2000, max: 1500, ok: false },
			{ profile: 'phone-20', limit: 'maxPipelines', value: 23, max: 23, ok: true },
			{ profile: 'phone-20', limit: 'maxFirstFrameBytes', value: 1000, max: 999, ok: false },
		]);
		expect(budgetChecks('desktop', { maxMs: {} }, medians)).toEqual([]);
	});
});

describe('startSummary', () => {
	const run = started(2000);
	const report: StartReport = {
		ok: false,
		page: '/',
		environment: 'chrome-real-gpu',
		browser: 'Chrome 156.0.8078.80',
		profiles: [
			{
				name: 'phone-20',
				profile: PROFILES['phone-20'],
				network: NETWORKS['mobile-20'].conditions,
				medians: startMedians([run]),
				runs: [run, { ...run, ok: false, error: 'the engine drew no first frame within 600 s' }],
			},
		],
		budget: {
			file: 'budget.json',
			ok: false,
			checks: [
				{ profile: 'phone-20', limit: 'maxMs.first-frame', value: 2000, max: 20000, ok: true },
				{ profile: 'phone-20', limit: 'maxPipelines', value: 23, max: 20, ok: false },
				{ profile: 'phone-20', limit: 'maxFirstFrameBytes', value: 1000, max: 500_000, ok: true },
			],
		},
		errors: [],
		warnings: [],
	};

	it('prints the median of each mark in the order of the start, the pipelines, the requests and the limits', () => {
		expect(startSummary(report, 'bench-start.json')).toBe(
			[
				'/ under phone-20, a phone at 20 Mbit/s with its page thread 4x slower: 1 of 2 starts.',
				'Median time of each mark from navigation:',
				'  engine-start        100.0 ms',
				'  core-ready          400.0 ms',
				'  setup-start         450.0 ms',
				'  decode-done        1700.0 ms',
				'  setup-end          1750.0 ms',
				'  pipelines-ready    1900.0 ms',
				'  upload-done        1950.0 ms',
				'  textures-resident  1950.0 ms',
				'  first-frame        2000.0 ms',
				'Pipelines of the first frame: 23 on the canvas; the stored list holds 23 render and 2 compute, on webgpu at low.',
				'Requests: 2, 2.0 MB over the network and 2.0 MB after decompression; 1.0 KB over the network before the first frame.',
				'Protocols: h2 2. Compression: br 1, none 1.',
				'Start 2 failed: the engine drew no first frame within 600 s',
				'',
				'Budget budget.json:',
				'PASS  maxMs.first-frame under phone-20: 2000.0 ms, at most 20000.0 ms',
				'FAIL  maxPipelines under phone-20: 23, at most 20',
				'PASS  maxFirstFrameBytes under phone-20: 1.0 KB, at most 0.5 MB',
				'',
				"Saved every start's marks and requests in bench-start.json.",
				'The page logged no errors or warnings.',
			].join('\n'),
		);
	});

	it('says what stopped the command before its runs', () => {
		expect(
			startSummary(
				{
					ok: false,
					page: '/',
					profiles: [],
					error: 'the build failed',
					errors: [],
					warnings: ['w'],
				},
				'out.json',
			),
		).toBe(
			[
				'Timed nothing on /: the build failed',
				'',
				"Saved every start's marks and requests in out.json.",
				'1 warning:',
				'  w',
			].join('\n'),
		);
	});

	it('gives bytes in kilobytes below a tenth of a megabyte', () => {
		expect(megabytes(99_999)).toBe('100.0 KB');
		expect(megabytes(100_000)).toBe('0.1 MB');
		expect(megabytes(551_000_000)).toBe('551.0 MB');
	});
});
