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
import { openBrowser, type StartRun } from './start-run.js';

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
		pipelines: 25,
		pipelineLists: [
			{
				key: 'null3d.pipelines:https://x.test/sketch.js',
				conditions: '["webgpu",3,"low","bgra8unorm"]',
				commands: 236,
				render: 23,
				compute: 2,
			},
		],
		listedPipelines: 25,
		shaderText: null,
		pipelinesAgree: true,
		mayReuseShaders: false,
		navigation: { responseEnd: 40, domContentLoaded: 80, load: 90 },
		device: {
			coarsePointer: true,
			screen: [412, 915],
			devicePixelRatio: 2.625,
			processors: 8,
			memoryGB: 8,
			textureCompression: ['astc', 'bc', 'etc2'],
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

	it('takes the whole address of a deployed site in place of a page of the project', () => {
		const read = parseStartArgs(['--url', 'https://example.com/product/']);
		expect(read).toMatchObject({
			page: 'https://example.com/product/',
			url: 'https://example.com/product/',
		});
		expect(mistake(['--url', '/product/'])).toContain('--url takes a whole address');
		expect(mistake(['--url', 'https://example.com/', '--page', '/a'])).toContain('takes no --page');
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
	const failed: StartRun = { ...started(1), ok: false, error: 'the engine drew no first frame' };

	it('takes the median of each mark, the pipelines and the bytes over the runs after the first that drew', () => {
		const medians = startMedians([
			started(9000),
			started(1000),
			started(2000),
			started(4000),
			failed,
		]);
		expect(medians).toMatchObject({
			runs: 3,
			withoutFirst: true,
			pipelines: 25,
			listedPipelines: 25,
			firstFrameBytes: 1000,
			transferBytes: 2_001_000,
			decodedBytes: 2_004_000,
			requests: 2,
		});
		expect(medians.marks['first-frame']).toBe(2000);
		expect(medians.marks['engine-start']).toBe(100);
	});

	it('takes the first run when no later run drew, and every run that drew when the first failed', () => {
		expect(startMedians([started(9000), failed])).toMatchObject({ runs: 1, withoutFirst: false });
		expect(startMedians([started(9000), failed]).marks['first-frame']).toBe(9000);
		const afterFailure = startMedians([failed, started(1000), started(3000)]);
		expect(afterFailure).toMatchObject({ runs: 2, withoutFirst: false });
		expect(afterFailure.marks['first-frame']).toBe(2000);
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
			{
				profile: 'phone-20',
				limit: 'maxPipelines',
				value: 25,
				max: 23,
				ok: false,
				pipelines: { canvas: 25, list: 25 },
			},
			{ profile: 'phone-20', limit: 'maxFirstFrameBytes', value: 1000, max: 999, ok: false },
		]);
		expect(budgetChecks('desktop', { maxMs: {} }, medians)).toEqual([]);
	});

	it('judges the pipeline limit on the larger of the canvas count and the stored list', () => {
		const zero = startMedians([started(2000, { pipelines: 0, listedPipelines: 12 })]);
		expect(budgetChecks('phone-20', { maxMs: {}, maxPipelines: 10 }, zero)).toEqual([
			{
				profile: 'phone-20',
				limit: 'maxPipelines',
				value: 12,
				max: 10,
				ok: false,
				pipelines: { canvas: 0, list: 12 },
			},
		]);
		const unlisted = startMedians([started(2000, { pipelines: 9, listedPipelines: null })]);
		expect(budgetChecks('phone-20', { maxMs: {}, maxPipelines: 10 }, unlisted)[0]).toMatchObject({
			value: 9,
			ok: true,
		});
	});
});

describe('startSummary', () => {
	const run = started(2000);
	const first = started(3000);
	first.marks['setup-end'] = 1500;
	first.marks['pipelines-ready'] = 2900;
	const miscounted = started(2000, { pipelines: 0, pipelinesAgree: false, mayReuseShaders: true });
	const runs = [
		first,
		miscounted,
		{ ...run, ok: false, error: 'the engine drew no first frame within 600 s' },
	];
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
				medians: startMedians(runs),
				runs,
			},
		],
		budget: {
			file: 'budget.json',
			ok: false,
			checks: [
				{ profile: 'phone-20', limit: 'maxMs.first-frame', value: 2000, max: 20000, ok: true },
				{
					profile: 'phone-20',
					limit: 'maxPipelines',
					value: 25,
					max: 20,
					ok: false,
					pipelines: { canvas: 0, list: 25 },
				},
				{ profile: 'phone-20', limit: 'maxFirstFrameBytes', value: 1000, max: 500_000, ok: true },
			],
		},
		errors: [],
		warnings: [],
	};

	it('prints the median of each mark in the order of the start, the first start, the pipelines, the requests and the limits', () => {
		expect(startSummary(report, 'bench-start.json')).toBe(
			[
				'/ under phone-20, a phone at 20 Mbit/s with its page thread 4x slower: 3 starts.',
				'Median time of each mark from navigation, over 1 start after the first:',
				'  engine-start        100.0 ms',
				'  core-ready          400.0 ms',
				'  setup-start         450.0 ms',
				'  decode-done        1700.0 ms',
				'  setup-end          1750.0 ms',
				'  pipelines-ready    1900.0 ms',
				'  upload-done        1950.0 ms',
				'  textures-resident  1950.0 ms',
				'  first-frame        2000.0 ms',
				"The first start, which can build its shaders cold: first frame at 3000.0 ms, 1400.0 ms from the setup's end to its pipelines.",
				"From the setup's end to the first frame: 250.0 ms. A phone takes many times longer to build pipelines than this computer, so time this step on a real one.",
				'Pipelines of the first frame: 0 on the canvas and 25 in the stored list: 23 render and 2 compute, on webgpu at low.',
				'FAULT  start 2 under phone-20: the canvas counts 0 pipelines and the stored list 25. The engine counts the same pipelines in both, so report this to null3D.',
				'Requests: 2, 2.0 MB over the network and 2.0 MB after decompression; 1.0 KB over the network before the first frame.',
				'Protocols: h2 2. Compression: br 1, none 1.',
				'Start 3 failed: the engine drew no first frame within 600 s',
				'',
				'Budget budget.json:',
				'PASS  maxMs.first-frame under phone-20: 2000.0 ms, at most 20000.0 ms',
				'FAIL  maxPipelines under phone-20: 25 (0 on the canvas, 25 in the stored list), at most 20',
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

describe('openBrowser', () => {
	/** A browser's debugging port that answers the version request and opens its socket. */
	const answerOn = (port: number) =>
		Bun.serve({
			port,
			hostname: '127.0.0.1',
			fetch(request, server) {
				if (new URL(request.url).pathname === '/json/version')
					return Response.json({
						webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/test`,
					});
				return server.upgrade(request) ? undefined : new Response('no', { status: 404 });
			},
			websocket: { message() {} },
		});

	it('closes a browser that does not answer, and connects to a second one on another port', async () => {
		const ports: number[] = [];
		let closed = 0;
		let server: ReturnType<typeof answerOn> | undefined;
		const launch = async (port: number) => {
			ports.push(port);
			if (ports.length === 2) server = answerOn(port);
			return { close: async () => void closed++ };
		};
		try {
			const { devtools } = await openBrowser(launch, 300);
			devtools.close();
			expect(ports).toHaveLength(2);
			expect(ports[0]).not.toBe(ports[1]);
			expect(closed).toBe(1);
		} finally {
			server?.stop(true);
		}
	});

	it('gives up after the second browser, and closes both', async () => {
		let closed = 0;
		const launch = async () => ({ close: async () => void closed++ });
		await expect(openBrowser(launch, 300)).rejects.toThrow('no browser answered on debugging port');
		expect(closed).toBe(2);
	});
});
