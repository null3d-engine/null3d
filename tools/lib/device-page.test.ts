import { describe, expect, it } from 'bun:test';
import {
	browserText,
	devicePage,
	lastPass,
	oldestSupported,
	osText,
	passingRuns,
	readmePartProblems,
	resultPasses,
	SUPPORT_TEXT,
	whereText,
	withReadmePart,
} from './device-page';
import {
	type Check,
	type DeviceRow,
	type Facts,
	type Run,
	readmeText,
	readRecord,
	recordFiles,
	runText,
} from './tested-devices';

const DIR = '.dev/tested-devices';
const RESTARTS = 'frame-destroyed-restarts-pipelined';

const facts = (device: string, browser: string, more: Partial<Facts> = {}): Facts => ({
	Device: device,
	OS: "Android 16 (BrowserStack's device list)",
	Browser: browser,
	GPU: 'Mali-G715',
	'GPU paths': 'WebGPU, compatibility mode, WebGL2',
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

const run = (said?: Check, result?: string) =>
	runText(
		'a plan',
		result ??
			(said
				? `${said.passed} passed, ${said.skipped} skipped, ${said.failed.length} failed.`
				: 'Seen.'),
		said,
	);

/** The rows and problems of a record with one folder, whose runs are named by day and plan. */
const oneFolder = (
	runs: Readonly<Record<string, string>>,
	about = facts('Pixel 9', 'Chrome 152.0'),
) =>
	readRecord(
		new Map([
			[`${DIR}/pixel-9-chrome/README.md`, readmeText('Pixel 9 in Chrome', about, [])],
			...Object.entries(runs).map(([name, text]): [string, string] => [
				`${DIR}/pixel-9-chrome/${name}.md`,
				text,
			]),
		]),
	);

const passOf = (runs: Readonly<Record<string, string>>, about?: Facts) => {
	const { rows, problems } = oneFolder(runs, about);
	expect(problems).toEqual([]);
	const [row] = rows;
	return row && lastPass(row);
};

describe('the newest passing run of a device', () => {
	it('passes a whole check, with its date, version, commit and On facts', () => {
		const pass = passOf({ '20261201-smoke': run(check()) });
		expect(pass).toMatchObject({
			date: '2026-12-01',
			version: '0.3.2',
			commit: 'abc1234',
			system: 'Android 16',
			browser: 'Chrome 152.0',
			paths: 'WebGPU, WebGL2',
			pathsFromReadme: false,
		});
	});

	it('keeps a row when a newer run fails or stops early', () => {
		const pass = passOf({
			'20261201-smoke': run(check()),
			'20261202-smoke': run(check({ commit: 'def5678', failed: ['stats-webgpu'] })),
			'20261203-smoke': run(
				check({ commit: 'def5678', extent: 'stopped early', passed: 0, notCounted: true }),
			),
		});
		expect(pass?.date).toBe('2026-12-01');
		expect(pass?.commit).toBe('abc1234');
	});

	it('clears a failed page with a same-commit again run, and ignores an again run alone', () => {
		const failed = check({ failed: ['uploads'] });
		const again = check({ extent: 'again', passed: 1, passedAgain: ['uploads'] });
		expect(passOf({ '20261201-smoke': run(failed), '20261202-smoke': run(again) })?.date).toBe(
			'2026-12-01',
		);
		expect(passOf({ '20261202-smoke': run(again) })).toBeUndefined();
		expect(
			passOf({
				'20261201-smoke': run(failed),
				'20261202-smoke': run({ ...again, commit: 'def5678' }),
			}),
		).toBeUndefined();
	});

	it('accepts complete, short and part checks, and rejects stopped early alone', () => {
		for (const extent of ['complete', 'short', 'part'] as const)
			expect(passOf({ '20261201-smoke': run(check({ extent })) })?.date).toBe('2026-12-01');
		expect(passOf({ '20261201-smoke': run(check({ extent: 'stopped early' })) })).toBeUndefined();
	});

	it('needs the rest of a run that stopped early', () => {
		const stopped = check({ extent: 'stopped early' });
		const rest = check({
			extent: 'the rest',
			on: { system: 'Android 16', browser: 'Chrome 153.0', paths: 'WebGPU, WebGL2' },
		});
		const pass = passOf({ '20261201-smoke': run(stopped), '20261202-smoke': run(rest) });
		expect(pass).toMatchObject({ date: '2026-12-02', browser: 'Chrome 153.0' });
		expect(passOf({ '20261202-smoke': run(rest) })).toBeUndefined();
		const lost = check({ extent: 'stopped early', passed: 0, notCounted: true });
		expect(passOf({ '20261201-smoke': run(lost), '20261202-smoke': run(rest) })).toBeUndefined();
	});

	it('clears a failure in a stopped-early whole check with a same-commit again run', () => {
		const stopped = check({ extent: 'stopped early', passed: 115, failed: ['uploads'] });
		const again = check({ extent: 'again', passed: 1, passedAgain: ['uploads'] });
		const rest = check({ extent: 'the rest', passed: 93, failed: [RESTARTS] });
		expect(
			passOf({
				'20261201-smoke': run(stopped),
				'20261202-smoke': run(again),
				'20261203-smoke': run(rest),
			}),
		).toMatchObject({ date: '2026-12-03', version: '0.3.2' });
	});

	it('keeps a known failure and rejects an unknown one', () => {
		expect(passOf({ '20261201-smoke': run(check({ failed: [RESTARTS] })) })?.date).toBe(
			'2026-12-01',
		);
		expect(passOf({ '20261201-smoke': run(check({ failed: ['stats-webgpu'] })) })).toBeUndefined();
	});

	it('counts an old run whose Result states a pass, without a Check line', () => {
		const pass = passOf({
			'20260929-earlier-runs': runText('checks 2026-09-29', 'checks 2026-09-29: 19 of 19 passed.'),
		});
		expect(pass?.date).toBe('2026-09-29');
		expect(pass?.version).toBeUndefined();
		expect(pass?.commit).toBeUndefined();
	});

	it('reads an old commit from Plans, but not from an earlier-runs file', () => {
		const dated = passOf({
			'20261222-antialias': runText(
				'antialias 2026-12-22 (04433561e, S1 and S4 at Low)',
				'2 passed, 0 skipped, 0 failed.',
			),
		});
		expect(dated?.commit).toBe('04433561e');
		const earlier = passOf({
			'20261003-earlier-runs': runText(
				'the shadow tests 2026-10-07 on main 80a97ab51',
				'22 of 22 with 16-bit cascades.',
			),
		});
		expect(earlier?.commit).toBeUndefined();
	});

	it('lists only passing runs, oldest first', () => {
		const { rows } = oneFolder({
			'20261201-smoke': run(check()),
			'20261202-smoke': run(check({ commit: 'def5678', failed: ['uploads'] })),
			'20261203-smoke': run(check({ commit: 'def5678' })),
		});
		const row = rows[0] as DeviceRow;
		expect(passingRuns(row).map((pass) => pass.date)).toEqual(['2026-12-01', '2026-12-03']);
	});
});

describe('old Result text', () => {
	it('accepts whole-run pass clauses', () => {
		for (const text of [
			'34 passed, 17 skipped, 0 failed on the third try.',
			'smoke 2026-10-05, third try: 51 of 51 (run 20261005-025410-smoke); the page was not reported hidden.',
			'Shadow image tests 2026-10-07: 22 of 22 with 16-bit cascades, and 22 of 22 with 32-bit cascades.',
			'The first run passed 6 of 6. The second stopped after 40 of 540 pages: 37 passed, then 3 failed with E1109',
			'21 passed, 0 skipped, 30 failed smoke 2026-10-05: 22 passed, 29 skipped, 0 failed (run 20261005-002323-smoke), with cloud Windows allowed to lack WebGPU',
			'Offline play 2026-10-08: pass.',
			'Passes on every pull request that merges',
			'2026-10-03, shard 1: 176 passed, 94 skipped',
			'27 checks 54 of 54 (run 20261007-113911-checks).',
			'none failed, 4 passed.',
		])
			expect(resultPasses(text)).toBe(true);
	});

	it('rejects a subset sentence inside a run that failed', () => {
		expect(
			resultPasses(
				'The live session ended after 204 of 540 pages: 203 passed, and the shaders page failed',
			),
		).toBe(false);
		expect(
			resultPasses(
				'49 passed, 0 skipped, 15 failed.\n\n14 failures are image tests.\n\nEvery image test on WebGL2 passed.',
			),
		).toBe(false);
		expect(
			resultPasses(
				'61 passed, 0 skipped, 3 failed.\n\nThe same pages pass in compatibility mode. So the faults on this phone repeat.',
			),
		).toBe(false);
		expect(
			resultPasses(
				'The live session ended after 259 of 540 pages: 174 passed, and 85 failed.\nEvery compatibility mode and WebGL2 page passed, and all 263 GLSL programs compiled',
			),
		).toBe(false);
	});

	it('rejects a citation of an earlier pass or another build inside a failed run explanation', () => {
		expect(
			resultPasses(
				'63 passed, 82 skipped, 1 failed; skipped the pages for WebGPU and compatibility mode, which the device lacks\n        run 20261014-084809-smoke, commit origin/main 7c4fbef5c (Chrome 152.0.7977.54)\n\nThe one failure is a REGRESSION. The same page PASSED on this device on 13 Oct (job-tierB-2.log: 57 passed, 0 failed) and on `114a1246d` (job-l7-tierB-2-1014f.log: the smoke reached 0 failed).',
			),
		).toBe(false);
		expect(
			resultPasses(
				'Restart pages 2026-10-07, with Safari reopened before each build. Main passed 7 of 8 (run 20261007-144858-checks). `restarts-drawing-on-the-main-thread` failed with E1405. With 50 starts, main passed 1 of 3 (20261007-145606-checks). Both passed again in a new page (20261007-145758-checks). The branch passed 8 of 8 (20261007-150204-checks) and 3 of 3 (20261007-150724-checks).',
			),
		).toBe(false);
	});

	it('accepts a new date-stamped run entry after a failed clause in an earlier-runs file', () => {
		expect(
			resultPasses(
				'checks 2026-10-04: 232 passed, 413 skipped, 11 failed, none a drawing fault. bench 2026-10-04: S1 at 300,000 21 of 21, S3 and S1-cells 42 of 42, S4 2 of 2.',
			),
		).toBe(true);
		expect(
			resultPasses(
				'smoke 2026-10-04: did not start, twice. smoke 2026-10-05, third try: 51 of 51 (run 20261005-025410-smoke).',
			),
		).toBe(true);
	});

	it('rejects refusal, rerun, measurement and failure clauses', () => {
		expect(
			resultPasses(
				'The engine refused the page at once with E1303, because Safari 16.0 has no WebAssembly SIMD ([D-64](../../decisions/D-64-minimum-browsers.md)).',
			),
		).toBe(false);
		expect(
			resultPasses(
				'135 passed, 0 skipped, 2 failed, in Chromium on iOS.\nA rerun of both failed pages alone, each in a new runner page, passed 2 of 2 (run 20261012-205930-smoke).',
			),
		).toBe(false);
		expect(
			resultPasses('every page drew 30 fps, without a single reading above or below it.'),
		).toBe(false);
		expect(resultPasses('0 passed, 0 skipped, 1 failed.')).toBe(false);
		expect(resultPasses('1 passed, 0 skipped, 2 not run.')).toBe(false);
	});
});

describe('normalising the folder facts', () => {
	it('reads the OS without source names or later notes', () => {
		const os = (value: string) => osText(facts('X', 'Chrome', { OS: value }));
		expect(os("Android 16 (BrowserStack's device list)")).toBe('Android 16');
		expect(os("iOS 26.4 (TestingBot's device list); the user agent says iPhone OS 18.7")).toBe(
			'iOS 26.4',
		);
		expect(os('User agent says iPadOS 18.7')).toBe('iPadOS 18.7 (user agent)');
		expect(os("iPadOS 27 (BrowserStack's device list)")).toBe('iPadOS 27');
		expect(os('')).toBe('not recorded');
	});

	it('reads the browser, preferring the session service at a multi-service clause', () => {
		const runWith = (result = ''): Run => ({
			path: `${DIR}/x/20261201-smoke.md`,
			plans: 'a plan',
			result,
		});
		const browser = (value: string, result = '') => browserText(facts('X', value), runWith(result));
		expect(browser('Chrome 152.0.7977.54 (BrowserStack)')).toBe('Chrome 152.0.7977.54');
		expect(
			browser(
				'Chrome 152.0.7977.54 (BrowserStack); Chrome 151.0.7922.173 (TestingBot)',
				'session: https://automate.browserstack.com/builds/x',
			),
		).toBe('Chrome 152.0.7977.54');
		expect(browser('Samsung Internet 30.0.2.45 (Chromium 143)')).toBe(
			'Samsung Internet 30.0.2.45 (Chromium 143)',
		);
		expect(browser('Brave 154.0.0.0, Shields on')).toBe('Brave 154.0.0.0, Shields on');
		expect(browser('Chromium on iOS 149.0.7827.137, which draws with WebKit')).toBe(
			'Chromium on iOS 149.0.7827.137',
		);
		expect(browser('Safari 26.6.2, with a Mac user agent')).toBe('Safari 26.6.2');
		expect(browser("Google Chrome 156, from the runs' user agent; earlier runs used 155")).toBe(
			'Google Chrome 156',
		);
		expect(browser('Firefox 160.0; earlier runs reported 158.0.1 and 158.0')).toBe('Firefox 160.0');
		expect(browser('Brave, Shields on')).toBe('Brave, Shields on (version not recorded)');
	});

	it('names the place by service or owner device', () => {
		const where = (value: string, result = '') =>
			whereText({ facts: facts('X', 'Chrome', { Where: value }) } as DeviceRow, {
				path: `${DIR}/x/20261201-smoke.md`,
				plans: 'a plan',
				result,
			});
		expect(where("The owner's phone, over USB")).toBe("Owner's phone, over USB");
		expect(where("The owner's tablet, over the local network")).toBe(
			"Owner's tablet, over the local network",
		);
		expect(where('BrowserStack Live; BrowserStack Automate')).toBe(
			'BrowserStack Live and BrowserStack Automate',
		);
		expect(where("BrowserStack's device cloud; BrowserStack Automate")).toBe(
			"BrowserStack's device cloud and BrowserStack Automate",
		);
		expect(where("TestingBot's device cloud")).toBe('TestingBot');
		expect(
			where(
				"TestingBot's and BrowserStack's device clouds",
				'session: https://automate.browserstack.com/builds/x',
			),
		).toBe('BrowserStack Automate');
		expect(where('BrowserStack Automate')).toBe('BrowserStack Automate');
		expect(where('BrowserStack App Automate')).toBe('BrowserStack App Automate');
		expect(where('TestMu AI')).toBe('TestMu AI');
	});

	it('lists only paths passing runs exercised, falls back to README with a star, and shrinks to README paths', () => {
		const all = facts('Pixel 9', 'Chrome 152.0');
		const named = passOf(
			{
				'20261201-antialias': runText(
					'antialias 2026-12-01, on WebGPU and WebGL2',
					'2 passed, 0 skipped, 0 failed.',
				),
			},
			all,
		);
		expect(named).toMatchObject({ paths: 'WebGPU, WebGL2', pathsFromReadme: false });

		const webgl = facts('Galaxy S24', 'Chrome 152.0', { 'GPU paths': 'WebGL2; no WebGPU adapter' });
		const restricted = passOf(
			{
				'20261201-antialias': runText(
					'antialias 2026-12-01, the WebGL2 subset',
					'28 passed, 12 skipped, 0 failed; skipped the pages for WebGPU, which the device lacks.',
				),
			},
			webgl,
		);
		expect(restricted).toMatchObject({ paths: 'WebGL2', pathsFromReadme: false });

		const readmeOnly = passOf(
			{ '20261201-antialias': runText('antialias 2026-12-01', '51 passed, 0 skipped, 0 failed.') },
			facts('Galaxy S25', 'Chrome 152.0'),
		);
		expect(readmeOnly).toMatchObject({
			paths: 'WebGPU, compatibility mode, WebGL2',
			pathsFromReadme: true,
		});
	});
});

describe('the public list', () => {
	const folder = (name: string, about: Facts, said: Check, memory = ''): [string, string][] => [
		[`${DIR}/${name}/README.md`, readmeText(name, about, [], memory)],
		[`${DIR}/${name}/20261201-smoke.md`, run(said)],
	];
	const build = () =>
		readRecord(
			new Map([
				...folder(
					'galaxy-s24-chrome',
					facts('Galaxy S24 (SM-S921B), 8 GB, 10 cores', 'Chrome 152.0 (BrowserStack)', {
						'GPU paths': 'WebGL2; no WebGPU adapter',
					}),
					check({
						failed: [RESTARTS],
						on: { system: 'Android 16', browser: 'Chrome 152.0', paths: 'WebGL2' },
					}),
					'8 GB',
				),
				...folder('galaxy-m32-chrome', facts('Galaxy M32 5G', 'Chrome 152.0'), check()),
				...folder(
					'galaxy-s25-edge',
					facts('Galaxy S25', 'Edge 145.0'),
					check({ failed: ['uploads'] }),
				),
				...folder(
					'a-tablet',
					facts('iPad Pro 13-inch (2025)', 'Safari 26.6.1'),
					check({ on: { system: 'iPadOS 26', browser: 'Safari 26.6.1', paths: 'WebGPU, WebGL2' } }),
				),
				...folder('pixel-10-app', facts('Pixel 10', 'null3D app 0.4.0'), check()),
				...folder(
					'galaxy-s20-app',
					facts('Galaxy S20', 'null3D app', {
						OS: 'Android 10',
						'GPU paths': 'WebGPU',
						Where: 'BrowserStack App Automate',
					}),
					check({
						version: '0.3.0',
						commit: 'def5678',
						on: { system: 'Android 10', browser: 'null3D app 0.3.0', paths: 'WebGPU' },
					}),
				),
				...folder(
					'a-container',
					facts('a Docker container on a Mac (Apple M5 Max)', 'Firefox 156.0'),
					check(),
				),
				[
					`${DIR}/pixel-9-chrome/README.md`,
					readmeText('Pixel 9 in Chrome', facts('Pixel 9', 'Chrome 152.0'), []),
				],
				[
					`${DIR}/pixel-9-chrome/20261201-antialias.md`,
					runText('antialias 2026-12-01', '51 passed, 0 skipped, 0 failed.'),
				],
			]),
		);
	const built = build();
	const page = devicePage(built.rows, { title: 'Tested devices', summary: 'The devices.' });
	const partOf = (heading: string) =>
		page.split('\n## ').find((part) => part.startsWith(heading)) ?? '';

	it('lists a passing row with the new columns, and a known failure still counts', () => {
		expect(built.problems).toEqual([]);
		expect(partOf('In a browser\n')).toContain(
			'| Galaxy S24 (SM-S921B) | Android 16 | Chrome 152.0 | WebGL2 | 1 December 2026 | 0.3.2 (`abc1234`) | BrowserStack Automate |',
		);
		expect(page).not.toContain('| Memory |');
		expect(page).not.toContain('Pages passed');
		expect(page).not.toContain('A known failure');
	});

	it('leaves out a failing row and a test machine, and marks README-only paths', () => {
		expect(page).not.toContain('Galaxy S25');
		expect(page).not.toContain('Docker');
		expect(partOf('In a browser\n')).toContain(
			'| Pixel 9 | Android 16 | Chrome 152.0 | WebGPU, compatibility mode, WebGL2* | 1 December 2026 | not recorded | BrowserStack Automate |',
		);
	});

	it('keeps older tested devices in the list and names them in the older section', () => {
		expect(oldestSupported()).toBe('2021-12');
		expect(partOf('In a browser\n')).toContain('| Galaxy M32 5G |');
		expect(partOf('In the native app\n')).toContain('| Galaxy S20 |');
		const older = partOf('Older tested devices');
		expect(older).toContain('Galaxy M32 5G');
		expect(older).toContain('Galaxy S20');
		expect(older).toContain('five-year support promise does not cover');
	});

	it('gives the native app table its own columns, without a browser', () => {
		const app = partOf('In the native app');
		expect(app).toContain('| Device | System | GPU paths | Last passed | null3D | Where it ran |');
		expect(app).toContain(
			'| Pixel 10 | Android 16 | WebGPU, WebGL2 | 1 December 2026 | 0.3.2 (`abc1234`) | BrowserStack Automate |',
		);
		expect(app).toContain(
			'| Galaxy S20 | Android 10 | WebGPU | 1 December 2026 | 0.3.0 (`def5678`) | BrowserStack App Automate |',
		);
		expect(app).not.toContain('| Browser |');
		expect(partOf('In a browser\n')).not.toContain('Pixel 10 |');
	});

	it('gives the README the same list, support text and the new columns, and notices a change', () => {
		const start = '<!-- tested devices: bun tools/tested-devices.ts --readme writes this part -->';
		const empty = `before\n\n${start}\n<!-- end of tested devices -->\n\nafter\n`;
		expect(readmePartProblems(empty, built.rows)).toHaveLength(1);
		const readme = withReadmePart(empty, built.rows) ?? '';
		expect(readmePartProblems(readme, built.rows)).toEqual([]);
		expect(readme).toContain(aimTextForTest());
		expect(page).toContain(aimTextForTest());
		expect(readme).toContain(SUPPORT_TEXT);
		expect(page).toContain(SUPPORT_TEXT);
		expect(readme).toContain(
			'- **Phones:** Galaxy M32 5G (Chrome), Galaxy S24 (SM-S921B) (Chrome), Pixel 9 (Chrome).',
		);
		expect(readme).toContain('- **Native app:** Galaxy S20, Pixel 10.');
		expect(readme).toContain('Galaxy M32 5G, Galaxy S20 are older than five years');
		expect(readme).toContain(
			'gives the system, the browser version, the GPU paths, the date, the version and where each ran.',
		);
		expect(readme).toStartWith('before\n\n');
		expect(readme).toEndWith('\n\nafter\n');
		expect(readmePartProblems(readme.replace('S24', 'S26'), built.rows)).toHaveLength(1);
		expect(readmePartProblems('no such part', built.rows)).toEqual([
			expect.stringContaining('README.md: it lacks the part'),
		]);
	});
});

const aimTextForTest = () =>
	'null3D aims to support 90% of the phones, tablets and computers first sold in the last five years (as of December 2026).';

describe('the real record', () => {
	const { rows, problems } = readRecord(recordFiles(process.cwd()));
	const page = devicePage(rows, { title: 'Tested devices', summary: 'The devices.' });
	const partOf = (heading: string) =>
		page.split('\n## ').find((part) => part.startsWith(heading)) ?? '';
	const tableRows = (text: string) =>
		text
			.split('\n')
			.filter(
				(line) =>
					line.startsWith('| ') && !line.startsWith('| Device') && !line.startsWith('| ---'),
			);

	it('reads the record without problems and gives 30 browser rows and 14 app rows', () => {
		expect(problems).toEqual([]);
		expect(tableRows(partOf('In a browser\n'))).toHaveLength(30);
		expect(tableRows(partOf('In the native app\n'))).toHaveLength(14);
		const starred = tableRows(partOf('In a browser\n')).filter((line) => line.includes('* |'));
		expect(starred).toHaveLength(8);
	});

	it('does not count citations in failed old runs, while earlier-runs entries still pass', () => {
		const resultOf = (folder: string, file: string) =>
			rows.find((row) => row.folder.endsWith(folder))?.runs.find((run) => run.path.endsWith(file))
				?.result ?? '';
		expect(resultPasses(resultOf('galaxy-s24-sm-s921b-chrome', '20261014-084809-smoke.md'))).toBe(
			false,
		);
		expect(resultPasses(resultOf('ipad-pro-11-inch-safari', '20261007-144858-checks.md'))).toBe(
			false,
		);
		for (const [folder, file] of [
			['galaxy-s24-sm-s921b-chrome', '20261004-earlier-runs.md'],
			['galaxy-s25-sm-s931b-chrome', '20261003-earlier-runs.md'],
			['galaxy-s25-sm-s931b-samsung-internet', '20261003-earlier-runs.md'],
			['iphone-16-pro-safari', '20261003-earlier-runs.md'],
			['windows-pc-chrome', '20261004-earlier-runs.md'],
		] as const)
			expect(resultPasses(resultOf(folder, file))).toBe(true);
	});

	it('matches the planned rows and corrections', () => {
		const browser = partOf('In a browser\n');
		expect(browser).toContain(
			'| Galaxy M32 5G (SM-M326B) | Android 11 | Chrome 152.0.7977.54 | WebGL2* | 6 October 2026 | not recorded | BrowserStack Automate |',
		);
		expect(browser).toContain('| Galaxy S23 (SM-S911B) | Android 13 | Chrome 149 | WebGPU |');
		expect(browser).toContain(
			'| Galaxy S24 (SM-S921B) | Android 16 | Chrome 152.0.7977.54 | WebGL2 | 1 December 2026 | after 0.1.5 (`3b8325092`) | BrowserStack Automate |',
		);
		expect(browser).toContain(
			'| Galaxy Tab S8 (SM-X706B) | Android 12 | Chrome 152.0.7977.54 | WebGPU, WebGL2 |',
		);
		expect(browser).toContain(
			'| iPhone 18 Pro | iOS 27 | Safari 27.0 | WebGPU, WebGL2 | 25 October 2026 | not recorded (commit `a10fcf768`) | BrowserStack Automate |',
		);
		expect(browser).not.toContain('iPhone 15');
		expect(browser).toContain(
			'| Pixel 7 | Android 13 | Chrome 152.0.7977.54 | WebGPU | 23 December 2026 | not recorded (commit `56178096a5`) | BrowserStack Automate |',
		);
		expect(browser).not.toContain('Pixel 8');
		expect(browser).not.toContain('Redmi');
		const app = partOf('In the native app\n');
		expect(app).toContain(
			'| Galaxy S20 (SM-G981B) | Android 10 | WebGPU | 19 December 2026 | not recorded (commit `ee56af0a0`) | BrowserStack App Automate |',
		);
		expect(app).toContain(
			'| Pixel 9 | Android 16 | WebGPU | 22 December 2026 | after 0.3.3 (`34c4e1d92`) | BrowserStack App Automate |',
		);
		const older = partOf('Older tested devices');
		for (const name of [
			'Galaxy M32 5G (SM-M326B)',
			'Galaxy S20 (SM-G981B)',
			'iPad Pro 11-inch (2018)',
			'iPhone 13',
			'Pixel 6',
		])
			expect(older).toContain(name);
	});
});
