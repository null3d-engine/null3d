import { describe, expect, it } from 'bun:test';
import {
	aimText,
	devicePage,
	newestPass,
	oldestSupported,
	readmePartProblems,
	SUPPORT_TEXT,
	withReadmePart,
} from './device-page';
import { type Check, type Facts, readmeText, readRecord, runText } from './tested-devices';

const DIR = '.dev/tested-devices';
const RESTARTS = 'frame-destroyed-restarts-pipelined';

const facts = (device: string, browser: string, more: Partial<Facts> = {}): Facts => ({
	Device: device,
	OS: "Android 16 (BrowserStack's device list)",
	Browser: browser,
	GPU: 'Mali-G715',
	'GPU paths': 'WebGPU, WebGL2; no compatibility mode',
	Where: 'BrowserStack Automate',
	...more,
});

const check = (more: Partial<Check> = {}): Check => ({
	commit: 'abc1234',
	version: '0.3.2',
	extent: 'complete',
	passed: 40,
	skipped: 0,
	failed: [],
	passedAgain: [],
	on: { system: 'Android 16', browser: 'Chrome 152.0', paths: 'WebGPU, WebGL2' },
	...more,
});

/** A run file whose result has the counts of its check. */
const run = (said?: Check) =>
	runText(
		'a plan',
		said
			? `${said.passed} passed, ${said.skipped} skipped, ${said.failed.length} failed.`
			: 'Seen.',
		said,
	);

/** The rows and problems of a record with one folder, whose runs are named by day and plan. */
const oneFolder = (runs: Readonly<Record<string, Check | undefined>>) =>
	readRecord(
		new Map([
			[
				`${DIR}/pixel-9-chrome/README.md`,
				readmeText('Pixel 9 in Chrome', facts('Pixel 9', 'Chrome 152.0'), []),
			],
			...Object.entries(runs).map(([name, said]): [string, string] => [
				`${DIR}/pixel-9-chrome/${name}.md`,
				run(said),
			]),
		]),
	);

const passOf = (runs: Readonly<Record<string, Check | undefined>>) => {
	const { rows, problems } = oneFolder(runs);
	expect(problems).toEqual([]);
	const [row] = rows;
	return row && newestPass(row);
};

describe('the newest check of a device', () => {
	it('passes when every page passed, with its date, version and commit', () => {
		const pass = passOf({ '20261201-smoke': check() });
		expect(pass).toMatchObject({
			date: '2026-12-01',
			version: '0.3.2',
			commit: 'abc1234',
			passed: 40,
			pages: 40,
		});
		expect(pass?.known).toEqual([]);
	});

	it('fails when a newer build failed, however many older builds passed', () => {
		expect(
			passOf({
				'20261201-smoke': check(),
				'20261202-smoke': check({ commit: 'def5678', failed: ['stats-webgpu'] }),
			}),
		).toBeUndefined();
	});

	it('clears a failed page that passed again in the same build, and not in another one', () => {
		const failed = check({ failed: ['uploads'] });
		const again = check({ extent: 'again', passed: 1, passedAgain: ['uploads'] });
		expect(passOf({ '20261201-smoke': failed, '20261202-smoke': again })).toMatchObject({
			passed: 41,
			pages: 41,
		});
		const other = { ...again, commit: 'def5678' };
		expect(passOf({ '20261201-smoke': failed, '20261202-smoke': other })).toBeUndefined();
	});

	it('needs the rest of a run that stopped early', () => {
		const stopped = check({ extent: 'stopped early' });
		expect(passOf({ '20261201-smoke': stopped })).toBeUndefined();
		const rest = check({
			extent: 'the rest',
			on: { system: 'Android 16', browser: 'Chrome 153.0', paths: 'WebGPU, WebGL2' },
		});
		const pass = passOf({ '20261201-smoke': stopped, '20261202-smoke': rest });
		expect(pass).toMatchObject({ pages: 80, on: { browser: 'Chrome 152.0 and 153.0' } });
		expect(passOf({ '20261202-smoke': rest })).toBeUndefined();
		const lost = check({ extent: 'stopped early', passed: 0, notCounted: true });
		expect(passOf({ '20261201-smoke': lost, '20261202-smoke': rest })).toBeUndefined();
	});

	it('counts the pages of one whole check, however many the build had', () => {
		const stopped = check({ extent: 'stopped early' });
		const whole = check({ passed: 60 });
		expect(
			passOf({ '20261201-smoke': stopped, '20261202-smoke': whole, '20261203-smoke': whole }),
		).toMatchObject({ passed: 60, pages: 60, date: '2026-12-03' });
	});

	it('needs more than a short check', () => {
		const short = check({ extent: 'short' });
		expect(passOf({ '20261201-smoke': short })).toBeUndefined();
		expect(
			passOf({ '20261201-smoke': check(), '20261202-smoke': { ...short, commit: 'def5678' } }),
		).toMatchObject({ date: '2026-12-01', commit: 'abc1234' });
	});

	it('keeps a known failure in the list and names it', () => {
		expect(passOf({ '20261201-smoke': check({ failed: [RESTARTS] }) })?.known).toEqual([RESTARTS]);
	});

	it('ends with a later run that failed or stopped early, whatever it ran', () => {
		const later = (more: Partial<Check>) =>
			passOf({
				'20261201-smoke': check(),
				'20261202-smoke': check({ commit: 'def5678', ...more }),
			});
		for (const extent of ['part', 'short', 'again', 'complete'] as const)
			expect(later({ extent, failed: ['uploads'] })).toBeUndefined();
		expect(later({ extent: 'stopped early' })).toBeUndefined();
		expect(later({ extent: 'stopped early', passed: 0, notCounted: true })).toBeUndefined();
		expect(later({ extent: 'part', failed: [RESTARTS] })?.known).toEqual([RESTARTS]);
	});

	it('outlives a later part that passed, and runs without a check', () => {
		const part = check({ commit: 'def5678', extent: 'part' });
		expect(
			passOf({ '20261201-smoke': check(), '20261202-smoke': part, '20261203-bench': undefined }),
		).toMatchObject({ date: '2026-12-01', pages: 40 });
		expect(passOf({ '20261203-bench': undefined })).toBeUndefined();
	});
});

describe('the record of checks', () => {
	it('needs a check from every plan that checks a device, once the device has one', () => {
		const missing = 'the commit, the version, how much of the plan ran, and the counts';
		for (const plan of ['checks', 'smoke', 'devices'])
			expect(
				oneFolder({ '20261001-smoke': check(), [`20261002-${plan}`]: undefined }).problems,
			).toEqual([`${DIR}/pixel-9-chrome/20261002-${plan}.md: add a "Check:" line: ${missing}`]);
		expect(oneFolder({ '20261001-checks': undefined }).problems).toEqual([]);
	});

	it('reads a build after a release, and a stopped run without counts', () => {
		const said = { extent: 'stopped early', passed: 0, notCounted: true } as const;
		const { rows, problems } = oneFolder({
			'20261201-smoke': check({ version: 'after 0.3.2' }),
			'20261202-smoke': check(said),
		});
		expect(problems).toEqual([]);
		expect(rows[0]?.runs.map((run) => run.check)).toMatchObject([{ version: 'after 0.3.2' }, said]);
	});

	it('reports a missing check, a malformed one, and counts that differ from the named pages', () => {
		expect(oneFolder({ '20261201-devices': undefined }).problems).toEqual([
			`${DIR}/pixel-9-chrome/20261201-devices.md: add a "Check:" line: the commit, the version, how much of the plan ran, and the counts`,
		]);
		const path = `${DIR}/pixel-9-chrome/20261201-smoke.md`;
		const { rows, problems } = oneFolder({});
		expect(rows).toHaveLength(1);
		expect(problems).toEqual([`${DIR}/pixel-9-chrome: add a file for each run`]);
		const readme = readmeText('Pixel 9 in Chrome', facts('Pixel 99', 'Chrome 152.0'), []);
		const read = (text: string) =>
			readRecord(
				new Map([
					[`${DIR}/pixel-9-chrome/README.md`, readme],
					[path, text],
				]),
			).problems;
		expect(read(runText('a plan', '40 passed, 2 failed.', check({ failed: ['uploads'] })))).toEqual(
			[
				`${DIR}/pixel-9-chrome/README.md: add "Pixel 99" to tools/lib/device-models.ts, with its source`,
				`${path}: its Check line differs from its result, "40 passed, 2 failed"`,
			],
		);
		expect(read(run(check({ failed: ['uploads'] })).replace('`uploads`', ''))).toContain(
			`${path}: its Check line counts 1 failed pages, and its "Failed:" line names 0`,
		);
		expect(read(run(check({ passed: 13 })))).toContain(
			`${path}: a check of 13 pages is a part, not complete`,
		);
		expect(read(run(check()).replace(/^On: .*\n/m, ''))).toContain(
			`${path}: add the line "On: <system>; <browser and version>; <GPU paths>"`,
		);
		expect(
			read('Plans: a plan\n\nCheck: yesterday, all good\n\nResult: 5 passed.\n'),
		).toContainEqual(expect.stringContaining(`${path}: write its Check line as "Check: <commit>`));
	});
});

describe('the public list', () => {
	const folder = (name: string, about: Facts, said: Check, memory = ''): [string, string][] => [
		[`${DIR}/${name}/README.md`, readmeText(name, about, [], memory)],
		[`${DIR}/${name}/20261201-smoke.md`, run(said)],
	];
	const { rows, problems } = readRecord(
		new Map([
			...folder(
				'galaxy-s24-chrome',
				facts('Galaxy S24 (SM-S921B), 8 GB, 10 cores', 'Chrome 152.0 (BrowserStack)'),
				check({ failed: [RESTARTS] }),
				'8 GB',
			),
			...folder('galaxy-m32-chrome', facts('Galaxy M32 5G', 'Chrome 152.0'), check()),
			...folder(
				'galaxy-s25-edge',
				facts('Galaxy S25', 'Edge 145.0'),
				check({ failed: ['uploads'] }),
			),
			...folder(
				'a-container',
				facts('a Docker container on a Mac (Apple M5 Max)', 'Firefox 156.0'),
				check(),
			),
			...folder('pixel-10-app', facts('Pixel 10', 'null3D app 0.4.0'), check()),
		]),
	);
	const page = devicePage(rows, { title: 'Tested devices', summary: 'The devices.' });
	const partOf = (heading: string) =>
		page.split('\n## ').find((part) => part.startsWith(heading)) ?? '';

	it('lists a device that passed, with a note on a known failure', () => {
		expect(problems).toEqual([]);
		expect(partOf('Devices that pass\n')).toContain(
			'| Galaxy S24 (SM-S921B) | 8 GB | Android 16 | Chrome 152.0 | WebGPU, WebGL2 | 40 of 41 ([note](#a-known-failure)) | 1 December 2026 | 0.3.2 (`abc1234`) | Real device at BrowserStack |',
		);
		expect(partOf('A known failure')).toContain('E1109');
	});

	it('leaves out a device that failed and a machine that is no device', () => {
		expect(page).not.toContain('Galaxy S25');
		expect(page).not.toContain('Docker');
	});

	it('keeps a model past the age line in a part of its own', () => {
		expect(oldestSupported()).toBe('2021-12');
		expect(partOf('Devices that pass\n')).not.toContain('Galaxy M32 5G');
		expect(partOf('Older devices that passed')).toContain('| Galaxy M32 5G |');
	});

	it('gives runs of the app tables of their own, without a browser', () => {
		const app = partOf('Devices that pass in the native app');
		expect(app).toContain('| Pixel 10 | Not known | Android 16 | WebGPU, WebGL2 |');
		expect(app).not.toContain('| Browser |');
		expect(partOf('Devices that pass\n')).not.toContain('Pixel 10');
	});

	it('lets a whole app check hold its start and its picture, and no fewer', () => {
		const appFacts = facts('Pixel 10', 'null3D app after 0.3.3');
		const appCheck = (passed: number) =>
			check({
				passed,
				version: 'after 0.3.3',
				on: { system: 'Android 16', browser: 'null3D app after 0.3.3', paths: 'WebGPU' },
			});
		const read = (passed: number) =>
			readRecord(
				new Map([
					[
						`${DIR}/pixel-10-null3d-app/README.md`,
						readmeText('Pixel 10 in the null3D app', appFacts, []),
					],
					[`${DIR}/pixel-10-null3d-app/20261220-light-scene.md`, run(appCheck(passed))],
				]),
			);
		const { rows, problems } = read(2);
		expect(problems).toEqual([]);
		const appPage = devicePage(rows, { title: 'Tested devices', summary: 'The devices.' });
		expect(appPage).toContain(
			'| Pixel 10 | Not known | Android 16 | WebGPU | 2 of 2 | 20 December 2026 | After 0.3.3 (`abc1234`) | Real device at BrowserStack |',
		);
		expect(appPage).toContain('says nothing about a game such as Creek');
		expect(read(1).problems).toEqual([
			`${DIR}/pixel-10-null3d-app/20261220-light-scene.md: a check of 1 pages is a part, not complete`,
		]);
	});

	it('gives the README the same aim and only the supported devices, and notices a change', () => {
		const start = '<!-- tested devices: bun tools/tested-devices.ts --readme writes this part -->';
		const empty = `before\n\n${start}\n<!-- end of tested devices -->\n\nafter\n`;
		expect(readmePartProblems(empty, rows)).toHaveLength(1);
		const readme = withReadmePart(empty, rows) ?? '';
		expect(readmePartProblems(readme, rows)).toEqual([]);
		expect(readme).toContain(aimText());
		expect(page).toContain(aimText());
		expect(readme).toContain(SUPPORT_TEXT);
		expect(page).toContain(SUPPORT_TEXT);
		expect(readme).toContain('- **Phones:** Galaxy S24 (Chrome).');
		expect(readme).toStartWith('before\n\n');
		expect(readme).toEndWith('\n\nafter\n');
		expect(readmePartProblems(readme.replace('S24', 'S26'), rows)).toHaveLength(1);
		expect(readmePartProblems('no such part', rows)).toEqual([
			expect.stringContaining('README.md: it lacks the part'),
		]);
	});
});
