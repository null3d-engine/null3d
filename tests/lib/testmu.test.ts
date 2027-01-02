import { afterEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudRuns, parseCloudArgs, pickDevices, runnerArgs, runRunner } from '../devices-cloud.ts';
import { parseArgs } from '../real-browsers.ts';
import { CLOUD_DEVICES, type CloudDevice, cloudDevice, cloudSystem } from './cloud-devices.ts';
import { browserNamedBy } from './device-record.ts';
import {
	capabilities,
	deviceProblems,
	IDLE_TIMEOUT_SECONDS,
	KEY_FILE,
	type Listed,
	type ListedDevice,
	parallelSessions,
	readCredentials,
	redactor,
	testMuApi,
	USER_FILE,
} from './testmu.ts';

const device = (runner: string) => cloudDevice(runner) as CloudDevice;

describe('readCredentials', () => {
	let home: string;
	afterEach(() => rmSync(home, { recursive: true, force: true }));
	const write = (name: string, text: string, mode = 0o600) => {
		writeFileSync(join(home, name), text);
		chmodSync(join(home, name), mode);
	};

	it('reads and trims the username and the access key', () => {
		home = mkdtempSync(join(tmpdir(), 'tm-home-'));
		write(USER_FILE, '  someone_ab12\n');
		write(KEY_FILE, 'key123\n');
		expect(readCredentials(home)).toEqual({ user: 'someone_ab12', key: 'key123' });
	});

	it('says which file is missing, empty, or readable by others, and never quotes a value', () => {
		home = mkdtempSync(join(tmpdir(), 'tm-home-'));
		expect(() => readCredentials(home)).toThrow(`put it in ~/${USER_FILE}, then run chmod 600`);
		write(USER_FILE, 'someone_ab12');
		expect(() => readCredentials(home)).toThrow(`no TestMu access key: put it in ~/${KEY_FILE}`);
		write(KEY_FILE, ' \n');
		expect(() => readCredentials(home)).toThrow(`~/${KEY_FILE} is empty`);
		write(KEY_FILE, 'key123', 0o644);
		expect(() => readCredentials(home)).toThrow(`run chmod 600 ~/${KEY_FILE}`);
	});
});

describe('redactor', () => {
	it('removes the key, the username and the encoded pair from a text', () => {
		const credentials = { user: 'someone_ab12', key: 'key-abc-123' };
		const encoded = Buffer.from('someone_ab12:key-abc-123').toString('base64');
		expect(redactor(credentials)(`someone_ab12 key-abc-123 Basic ${encoded}`)).toBe(
			'*** *** Basic ***',
		);
	});
});

describe('capabilities', () => {
	const names = { build: 'null3D 20261003-120000-smoke', session: 'runner-1', tunnel: 'tunnel-1' };

	it('asks for a real phone with its system, through the named tunnel, with video', () => {
		expect(capabilities(device('tmiphone17-safari'), names)).toEqual({
			platformName: 'ios',
			browserName: 'safari',
			'LT:Options': {
				w3c: true,
				isRealMobile: true,
				platformName: 'ios',
				deviceName: 'iPhone 17',
				platformVersion: '26',
				queueTimeout: 300,
				tunnel: true,
				tunnelName: 'tunnel-1',
				build: 'null3D 20261003-120000-smoke',
				name: 'runner-1',
				idleTimeout: IDLE_TIMEOUT_SECONDS,
				video: true,
			},
		});
	});

	it('asks a desktop for its system and newest browser, with no device', () => {
		const caps = capabilities(device('tmwin11-edge'), { ...names, networkLogs: true });
		expect(caps).toMatchObject({ browserName: 'MicrosoftEdge', browserVersion: 'latest' });
		const options = caps['LT:Options'] as Record<string, unknown>;
		expect(options).toMatchObject({ platformName: 'Windows 11', network: true });
		expect(options.deviceName).toBeUndefined();
		expect(options.isRealMobile).toBeUndefined();
	});

	it('holds no credentials', () => {
		const text = JSON.stringify(CLOUD_DEVICES.map((d) => capabilities(d, names)));
		expect(text).not.toMatch(/userName|accessKey|user|key/i);
	});
});

describe('the device cloud list', () => {
	it('names each runner once, as tm<device>-<browser>, and the name says its browser', () => {
		const names = CLOUD_DEVICES.map((d) => d.runner);
		expect(new Set(names).size).toBe(names.length);
		for (const d of CLOUD_DEVICES) {
			expect(d.runner).toMatch(new RegExp(`^tm[a-z0-9]+-${d.browser}$`));
			expect(browserNamedBy(d.runner)).toBeDefined();
		}
	});

	it('gives each phone and tablet a device, and no desktop one', () => {
		for (const d of CLOUD_DEVICES)
			expect(d.device !== undefined).toBe(d.os === 'android' || d.os === 'ios');
	});

	it('names the system as the record of tested devices does', () => {
		const system = (runner: string) => cloudSystem(cloudDevice(runner) as CloudDevice);
		expect(
			['tmiphone17-safari', 'tmipad10-safari', 'tmpixel9-chrome', 'tmmactahoe-safari'].map(system),
		).toEqual(['iOS 26', 'iPadOS 27', 'Android 16', 'macOS Tahoe']);
	});

	it('holds tiers A and B', () => {
		expect(CLOUD_DEVICES.filter((d) => d.tier === 'A')).toHaveLength(9);
		expect(CLOUD_DEVICES.filter((d) => d.tier === 'B')).toHaveLength(12);
	});
});

/** TestMu's lists with every device of the cloud list. */
const LISTED: Listed = {
	devices: CLOUD_DEVICES.filter((d) => d.device).map((d) => ({
		deviceName: d.device as string,
		platformName: d.os,
		platformVersion: d.osVersion,
	})),
	desktops: [
		{
			platform: 'Windows 11',
			browsers: [{ browser_name: 'Chrome' }, { browser_name: 'MicrosoftEdge' }],
		},
		{ platform: 'MacOS Sequoia', browsers: [{ browser_name: 'Safari' }] },
		{ platform: 'MacOS Tahoe', browsers: [{ browser_name: 'Safari' }] },
	],
};

describe('deviceProblems', () => {
	const withDevices = (change: (entry: ListedDevice) => ListedDevice): Listed => ({
		...LISTED,
		devices: LISTED.devices.map(change),
	});

	it('finds every device of the list in lists that have them all', () => {
		expect(deviceProblems(CLOUD_DEVICES, LISTED)).toEqual([]);
	});

	it('names a device that TestMu lacks, with the near names it has', () => {
		const listed = withDevices((entry) =>
			entry.deviceName === 'Pixel 10' ? { ...entry, deviceName: 'Pixel 10 Pro' } : entry,
		);
		expect(deviceProblems([device('tmpixel10-chrome')], listed)).toEqual([
			'tmpixel10-chrome: TestMu has no real Pixel 10 on android; near names: Pixel 10 Pro 16',
		]);
	});

	it('names the system versions TestMu has for a device on another version', () => {
		const listed = withDevices((entry) =>
			entry.deviceName === 'iPhone 16' ? { ...entry, platformVersion: '19' } : entry,
		);
		expect(deviceProblems([device('tmiphone16-safari')], listed)).toEqual([
			'tmiphone16-safari: TestMu has iPhone 16 on ios 19, not 18',
		]);
	});

	it('names a desktop or a desktop browser that TestMu lacks', () => {
		expect(deviceProblems([device('tmwin11-edge')], { ...LISTED, desktops: [] })).toEqual([
			'tmwin11-edge: TestMu has no Windows 11',
		]);
		const odd = { ...device('tmwin11-edge'), browser: 'safari' as const };
		expect(deviceProblems([odd], LISTED)).toEqual([
			'tmwin11-edge: TestMu has no Safari on Windows 11',
		]);
	});
});

describe('parallelSessions', () => {
	const usage = { max_concurrency: 3, running: 1 };

	it('takes one session, or the number asked for while the account has them free', () => {
		expect(parallelSessions(usage)).toBe(1);
		expect(parallelSessions(usage, 2)).toBe(2);
		expect(parallelSessions(usage, 9)).toBe(2);
	});

	it('refuses a run when every session is in use', () => {
		expect(() => parallelSessions({ ...usage, running: 3 })).toThrow(
			'all 3 parallel web sessions of the TestMu account are in use',
		);
	});
});

describe('testMuApi', () => {
	const credentials = { user: 'someone_ab12', key: 'key-abc-123' };
	let server: ReturnType<typeof Bun.serve> | undefined;
	afterEach(() => server?.stop(true));
	const api = () => {
		const url = `http://localhost:${server?.port}`;
		return testMuApi(credentials, { api: url, devices: url });
	};

	it('reads the use, the lists and a link, marks a session, and sends the credentials as a header', async () => {
		const seen: { method: string; path: string; body: string; auth: string | null }[] = [];
		server = Bun.serve({
			port: 0,
			async fetch(request) {
				const { pathname: path, searchParams } = new URL(request.url);
				seen.push({
					method: request.method,
					path,
					body: await request.text(),
					auth: request.headers.get('authorization'),
				});
				if (path === '/org/concurrency')
					return Response.json({ data: { max_concurrency: 3, running: 0 } });
				if (path === '/platforms')
					return Response.json({ platforms: { Desktop: LISTED.desktops } });
				if (path === '/list')
					return Response.json(
						LISTED.devices.filter((entry) => entry.platformName === searchParams.get('os')),
					);
				return Response.json({ data: { test_id: 'T-1' } });
			},
		});
		expect((await api().usage()).max_concurrency).toBe(3);
		expect(deviceProblems(CLOUD_DEVICES, await api().listed())).toEqual([]);
		expect(await api().link('abc')).toBe('https://automation.lambdatest.com/test?testID=T-1');
		await api().mark('abc', false, 'x'.repeat(400));
		expect(seen.at(-1)).toMatchObject({ method: 'PATCH', path: '/sessions/abc' });
		expect(JSON.parse(seen.at(-1)?.body ?? '')).toEqual({
			status_ind: 'failed',
			reason: 'x'.repeat(255),
		});
		const auth = `Basic ${Buffer.from('someone_ab12:key-abc-123').toString('base64')}`;
		expect(seen.every((s) => s.auth === auth && !s.path.includes('key-abc-123'))).toBe(true);
	});

	it('says that TestMu refused the credentials, and cleans other errors', async () => {
		let status = 401;
		server = Bun.serve({
			port: 0,
			fetch: () => new Response('denied for someone_ab12 key-abc-123', { status }),
		});
		await expect(api().usage()).rejects.toThrow('TestMu refused the credentials');
		status = 500;
		const error = await api()
			.usage()
			.catch((e: Error) => e.message);
		expect(error).toContain('answered /org/concurrency with 500: denied for *** ***');
	});
});

describe('devices:cloud', () => {
	it('reads the tiers, the runners, the parallel limit, the plan, and the options it passes on', () => {
		expect(parseCloudArgs([])).toEqual({ tiers: ['A'], plan: 'smoke', check: false, passOn: [] });
		expect(
			parseCloudArgs([
				'--tier',
				'a,B',
				'--parallel',
				'2',
				'--plan',
				'checks',
				'--check',
				'--',
				'--only',
				'x',
			]),
		).toEqual({
			tiers: ['A', 'B'],
			parallel: 2,
			plan: 'checks',
			check: true,
			passOn: ['--only', 'x'],
		});
		expect(() => parseCloudArgs(['--tier', 'C'])).toThrow('--tier: use A, B');
		expect(parseCloudArgs(['--part', '2/3']).part).toEqual({ index: 2, count: 3 });
		expect(() => parseCloudArgs(['--part', '4/3'])).toThrow('--part: use <i>/<n>');
		expect(() => parseCloudArgs(['--parallel', '0'])).toThrow('--parallel');
		expect(() => parseCloudArgs(['--allow-no-webgpu'])).toThrow(
			"put the device runner's options after --",
		);
	});

	it('picks a tier, or the runners that --only names from any tier', () => {
		expect(pickDevices({ tiers: ['A'] }).map((d) => d.tier)).toEqual(Array(9).fill('A'));
		expect(
			pickDevices({ tiers: ['A'], only: ['tmwin11-edge', 'tmiphone17-safari'] }).map(
				(d) => d.runner,
			),
		).toEqual(['tmiphone17-safari', 'tmwin11-edge']);
		expect(() => pickDevices({ tiers: ['A'], only: ['tmnokia-chrome'] })).toThrow(
			'has no runner tmnokia-chrome',
		);
	});

	it('splits the picked devices into parts in the list order, every device in one part', () => {
		const all = pickDevices({ tiers: ['A'] }).map((d) => d.runner);
		const parts = [1, 2, 3].map((index) =>
			pickDevices({ tiers: ['A'], part: { index, count: 3 } }).map((d) => d.runner),
		);
		expect(parts.map((part) => part.length)).toEqual([3, 3, 3]);
		expect(parts.flat()).toEqual(all);
		expect(
			pickDevices({ tiers: ['A'], only: all.slice(0, 2), part: { index: 2, count: 2 } }).map(
				(d) => d.runner,
			),
		).toEqual(all.slice(1, 2));
	});

	it('runs the devices that need core WebGPU apart from those that may lack it', () => {
		const runs = cloudRuns(pickDevices({ tiers: ['A'] }));
		expect(runs.map((run) => [run.allowNoWebgpu, run.devices.map((d) => d.runner)])).toEqual([
			[
				false,
				[
					'tmiphone17-safari',
					'tmiphone18pro-safari',
					'tmipadpro13-safari',
					'tmgalaxys25-chrome',
					'tmpixel10-chrome',
					'tmpixel9-chrome',
				],
			],
			[true, ['tmiphone16-safari', 'tmgalaxytaba9plus-chrome', 'tmwin11-chrome']],
		]);
	});

	it("expects no WebGPU on TestMu's Windows machines, which have no GPU", () => {
		const windows = CLOUD_DEVICES.filter((d) => d.os === 'Windows');
		expect(windows.map((d) => [d.runner, d.allowNoWebgpu])).toEqual([
			['tmwin11-chrome', true],
			['tmwin11-edge', true],
		]);
	});

	it('gives the device runner the plan, the runners, the limit and the build, which it accepts', () => {
		const [run] = cloudRuns([device('tmiphone16-safari')]);
		const args = runnerArgs(run!, { plan: 'smoke', passOn: ['--only', 'capabilities'] }, 3, 'b 1');
		expect(args.slice(1)).toEqual([
			'--plan',
			'smoke',
			'--allow-no-webgpu',
			'--cloud',
			'tmiphone16-safari',
			'--parallel',
			'3',
			'--cloud-build',
			'b 1',
			'--only',
			'capabilities',
		]);
		expect(parseArgs(args.slice(1))).toMatchObject({
			plan: 'smoke',
			missing: { webgpu: true },
			cloud: ['tmiphone16-safari'],
			parallel: 3,
			cloudBuild: 'b 1',
			only: ['capabilities'],
		});
	});

	it('passes a stop signal on to the device runner, so a stop sent to the command alone ends the sessions', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'null3d-cloud-stop-'));
		const ready = join(dir, 'ready');
		// A stand-in device runner: it exits with its own code when a stop reaches it.
		const runner = `process.on('SIGTERM', () => process.exit(7)); require('node:fs').writeFileSync(${JSON.stringify(ready)}, ''); setInterval(() => {}, 1000);`;
		let stops = 0;
		const before = process.listenerCount('SIGTERM');
		const code = runRunner(['-e', runner], () => stops++, process.execPath);
		try {
			for (let i = 0; i < 200 && !existsSync(ready); i++) await Bun.sleep(25);
			process.emit('SIGTERM', 'SIGTERM');
			expect(await code).toBe(7);
			expect(stops).toBe(1);
			expect(process.listenerCount('SIGTERM')).toBe(before);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('refuses a cloud runner that the list lacks, and the scale search', () => {
		expect(() => parseArgs(['--cloud', 'tmnokia-chrome'])).toThrow('has no runner tmnokia-chrome');
		expect(() => parseArgs(['--plan', 'scale', '--cloud', 'tmpixel10-chrome'])).toThrow(
			'--cloud runs fixed plans only',
		);
	});
});
