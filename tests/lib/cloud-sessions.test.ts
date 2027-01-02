import { afterEach, describe, expect, it } from 'bun:test';
import { type CloudDevice, cloudDevice } from './cloud-devices.ts';
import {
	ALLOW_XPATH,
	type CloudAccount,
	CloudSessions,
	deviceText,
	FRAME_SCRIPT,
	NATIVE_CONTEXT,
	NETWORK_PROMPT_XPATH,
	OPEN_TRIES,
	PROMPT_HOLD,
	STATUS_SCRIPT,
	UNANSWERED_POLLS,
	VISIBILITY_SCRIPT,
} from './cloud-sessions.ts';
import { authHeaders, capabilities, redactor } from './testmu.ts';
import { type WebDriver, WebDriverError, webDriver } from './webdriver.ts';

const NAMES = { build: 'build-1', tunnel: 'tunnel-1' };
const CREDENTIALS = { user: 'tester-user-1', key: 'secret-access-key-123' };

/** One request that the fake WebDriver server received. */
interface Received {
	method: string;
	path: string;
	body: Record<string, unknown> | undefined;
	authorization: string | null;
}

/**
 * A fake WebDriver server: it opens sessions, records each command, answers scripts with the
 * status line it holds, and answers `invalid session id` for a session it was told to drop. Its
 * page draws, or after each load and each switch to its window takes the next state of `drawing`
 * while they last. It reports the page `visible`, or each state of `visibility` in turn. Its device
 * shows Chrome's local network prompt when `prompt` says so, until a tap on Allow, and it refuses
 * scripts while commands go to the device's own screen.
 */
function fakeHub(
	options: {
		refuseSessions?: boolean;
		failNavigate?: boolean;
		drawing?: boolean[];
		visibility?: string[];
		prompt?: boolean;
		noAllow?: boolean;
	} = {},
) {
	let context = 'CHROMIUM';
	let prompt = options.prompt === true;
	const received: Received[] = [];
	const live = new Set<string>();
	let count = 0;
	let drawing = true;
	const change = () => {
		drawing = options.drawing?.shift() ?? drawing;
	};
	let status = 'tmiphone17-safari: waiting for a run';
	const answer = (value: unknown, httpStatus = 200) =>
		Response.json({ value }, { status: httpStatus });
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname.replace(/^\/wd\/hub/, '');
			const text = await request.text();
			received.push({
				method: request.method,
				path,
				body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
				authorization: request.headers.get('authorization'),
			});
			if (path === '/session' && request.method === 'POST') {
				if (options.refuseSessions)
					return answer(
						{
							error: 'session not created',
							message: `no device for ${CREDENTIALS.user} with key ${CREDENTIALS.key}`,
						},
						500,
					);
				const id = `session-${++count}`;
				live.add(id);
				return answer({ sessionId: id, capabilities: {} });
			}
			const [, , id = '', command] = path.split('/');
			if (!live.has(id))
				return answer({ error: 'invalid session id', message: 'the session ended' }, 404);
			if (request.method === 'DELETE') {
				live.delete(id);
				return answer(null);
			}
			if (command === 'url') {
				if (options.failNavigate)
					return answer({ error: 'unknown error', message: 'no page' }, 500);
				change();
				return answer(null);
			}
			if (command === 'context') {
				if (request.method === 'GET') return answer(context);
				context = (JSON.parse(text) as { name: string }).name;
				return answer(null);
			}
			if (command === 'elements') {
				const { value } = JSON.parse(text) as { value: string };
				const shown =
					context === NATIVE_CONTEXT &&
					prompt &&
					(value === NETWORK_PROMPT_XPATH || (value === ALLOW_XPATH && !options.noAllow));
				return answer(shown ? [{ 'element-6066-11e4-a52e-4f735466cecf': `${value.length}` }] : []);
			}
			if (command === 'element') {
				prompt = false;
				return answer(null);
			}
			if (command === 'execute') {
				if (context !== 'CHROMIUM')
					return answer({ error: 'unknown error', message: 'no page in this context' }, 500);
				const body = JSON.parse(text) as { script?: string };
				if (body.script === VISIBILITY_SCRIPT)
					return answer(options.visibility?.shift() ?? 'visible');
				if (body.script === FRAME_SCRIPT) return answer(drawing);
				return answer(status);
			}
			if (command === 'window') {
				if (request.method === 'GET') return answer(`window-of-${id}`);
				change();
				return answer(null);
			}
			return answer({ error: 'unknown command', message: path }, 404);
		},
	});
	return {
		url: `http://localhost:${server.port}/wd/hub`,
		received,
		drop: (id: string) => live.delete(id),
		setStatus: (text: string) => {
			status = text;
		},
		stop: () => server.stop(true),
	};
}

let hub: ReturnType<typeof fakeHub> | undefined;
afterEach(() => hub?.stop());

/** Sessions on the fake hub, with an account that records the marks and logs to `lines`. */
function sessionsOn(
	fake: ReturnType<typeof fakeHub>,
	lines: string[],
	marks: unknown[] = [],
	pollMs = 60_000,
	wrap: (driver: WebDriver) => WebDriver = (driver) => driver,
	link: CloudAccount['link'] = async (id) => `https://cloud.example/sessions/${id}`,
) {
	const devices = new Map(
		['tmiphone17-safari', 'tmpixel10-chrome'].map((name) => [
			name,
			cloudDevice(name) as CloudDevice,
		]),
	);
	const driver = wrap(webDriver(fake.url, authHeaders(CREDENTIALS), redactor(CREDENTIALS)));
	const account: CloudAccount = {
		driver: () => driver,
		capabilities: (device, runner) => capabilities(device, { ...NAMES, session: runner }),
		link,
		mark: async (id, passed, reason) => {
			marks.push({ id, passed, reason });
		},
	};
	return new CloudSessions(devices, account, (line) => lines.push(line), pollMs, FRAME_WAIT_MS);
}

/** The tests' wait for a frame, short, as the fake page answers at once. */
const FRAME_WAIT_MS = 20;

const PAGE =
	'https://localhost.lambdatest.com:3001/tests/pages/runner.html?listen&runner=tmiphone17-safari';

describe('CloudSessions', () => {
	it('opens a session on the device, loads the page, and ends it', async () => {
		hub = fakeHub();
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		expect(await sessions.open('tmiphone17-safari', PAGE)).toBe(true);
		const [create, navigate] = hub.received;
		expect(create?.path).toBe('/session');
		const caps = (create!.body!.capabilities as { alwaysMatch: Record<string, unknown> })
			.alwaysMatch;
		expect(caps).toEqual(
			capabilities(cloudDevice('tmiphone17-safari') as CloudDevice, {
				...NAMES,
				session: 'tmiphone17-safari',
			}),
		);
		expect(navigate).toMatchObject({
			method: 'POST',
			path: '/session/session-1/url',
			body: { url: PAGE },
		});
		expect(
			hub.received.every((r) => r.authorization === authHeaders(CREDENTIALS).authorization),
		).toBe(true);
		expect(lines).toContain('tmiphone17-safari: session https://cloud.example/sessions/session-1');
		await sessions.close('tmiphone17-safari');
		expect(hub.received.at(-1)).toMatchObject({ method: 'DELETE', path: '/session/session-1' });
		expect(lines.at(-1)).toBe('tmiphone17-safari: session ended');
		await sessions.close('tmiphone17-safari');
		expect(hub.received.filter((r) => r.method === 'DELETE')).toHaveLength(1);
	});

	it("looks for Chrome's prompt on Android after the load, then for a frame", async () => {
		hub = fakeHub();
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		expect(await sessions.open('tmpixel10-chrome', PAGE)).toBe(true);
		expect(hub.received.map((r) => r.path)).toEqual([
			'/session',
			'/session/session-1/url',
			'/session/session-1/context',
			'/session/session-1/context',
			'/session/session-1/elements',
			'/session/session-1/context',
			'/session/session-1/execute/sync',
			'/session/session-1/execute/sync',
		]);
		expect(hub.received.slice(-2).map((r) => r.body?.script)).toEqual([FRAME_SCRIPT, FRAME_SCRIPT]);
		expect(lines.filter((line) => line.includes('frame'))).toEqual([]);
		await sessions.closeAll();
	});

	it('brings a page that gets no frames to the front by a switch to its window', async () => {
		hub = fakeHub({ drawing: [false, true], visibility: ['hidden'] });
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		expect(await sessions.open('tmpixel10-chrome', PAGE)).toBe(true);
		expect(
			hub.received.find((r) => r.method === 'POST' && r.path.endsWith('/window'))?.body,
		).toEqual({ handle: 'window-of-session-1' });
		expect(hub.received.filter((r) => r.path.endsWith('/url'))).toHaveLength(1);
		expect(lines.slice(-2)).toEqual([
			'tmpixel10-chrome: the page got no animation frame in 0.02 s; the browser reports it hidden',
			'tmpixel10-chrome: a switch to its window brought the page to the front, and it draws',
		]);
		await sessions.closeAll();
	});

	it('loads the page again when it reads visible after the switch but still gets no frames', async () => {
		hub = fakeHub({ drawing: [false, false, true], visibility: ['hidden', 'visible'] });
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		expect(await sessions.open('tmpixel10-chrome', PAGE)).toBe(true);
		expect(hub.received.filter((r) => r.path.endsWith('/url'))).toHaveLength(2);
		expect(lines.slice(-3)).toEqual([
			'tmpixel10-chrome: the page got no animation frame in 0.02 s; the browser reports it hidden',
			'tmpixel10-chrome: still no animation frame in 0.02 s after a switch to its window; the browser reports the page visible',
			'tmpixel10-chrome: a second load brought the page to the front, and it draws',
		]);
		await sessions.closeAll();
	});

	it('leaves the page to end the turn when neither way brings it frames', async () => {
		hub = fakeHub({ drawing: [false], visibility: ['hidden', 'visible', 'hidden'] });
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		expect(await sessions.open('tmpixel10-chrome', PAGE)).toBe(true);
		expect(hub.received.filter((r) => r.path.endsWith('/url'))).toHaveLength(2);
		expect(lines.slice(-4)).toEqual([
			'tmpixel10-chrome: the page got no animation frame in 0.02 s; the browser reports it hidden',
			'tmpixel10-chrome: still no animation frame in 0.02 s after a switch to its window; the browser reports the page visible',
			'tmpixel10-chrome: still no animation frame in 0.02 s after a second load; the browser reports the page hidden',
			'tmpixel10-chrome: no way brought the page to the front, so the runner page ends the turn when its wait for frames runs out',
		]);
		await sessions.closeAll();
	});

	it('polls the session, prints the runner page status when it changes, and keeps quiet when not', async () => {
		hub = fakeHub();
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		await sessions.open('tmpixel10-chrome', PAGE);
		hub.setStatus('tmpixel10-chrome: 3 passed, 0 failed, 47 left; now shaders');
		await sessions.poll('tmpixel10-chrome');
		await sessions.poll('tmpixel10-chrome');
		const polls = hub.received.filter((r) => r.body?.script === STATUS_SCRIPT);
		expect(polls).toHaveLength(2);
		expect(lines.filter((line) => line.includes('47 left'))).toHaveLength(1);
		await sessions.closeAll();
	});

	it("taps Allow on Chrome's local network prompt on Android, then reads the page again, and says so", async () => {
		hub = fakeHub({ prompt: true });
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		await sessions.open('tmpixel10-chrome', PAGE);
		hub.setStatus('tmpixel10-chrome: 3 passed, 0 failed, 47 left; now shaders');
		await sessions.poll('tmpixel10-chrome');
		const taps = hub.received.filter((r) => r.path.endsWith('/click'));
		expect(taps).toHaveLength(1);
		expect(lines.filter((line) => line.includes('the driver tapped Allow'))).toHaveLength(1);
		expect(lines.some((line) => line.includes('47 left'))).toBe(true);
		expect(sessions.summary()).toEqual([
			"tmpixel10-chrome: https://cloud.example/sessions/session-1 (Chrome's local network prompt held its pages once until the driver allowed it)",
		]);
		await sessions.closeAll();
	});

	it("names Chrome's local network prompt as the cause once, when it shows no Allow button", async () => {
		hub = fakeHub({ prompt: true, noAllow: true });
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		await sessions.open('tmpixel10-chrome', PAGE);
		await sessions.poll('tmpixel10-chrome');
		expect(lines.filter((line) => line === `tmpixel10-chrome: ${PROMPT_HOLD}`)).toHaveLength(1);
		expect(sessions.heldBy('tmpixel10-chrome')).toBe(PROMPT_HOLD);
		expect(sessions.summary()).toEqual([
			`tmpixel10-chrome: https://cloud.example/sessions/session-1 (${PROMPT_HOLD})`,
		]);
		await sessions.closeAll();
	});

	it("never reads the device's own screen on iOS", async () => {
		hub = fakeHub({ prompt: true });
		const sessions = sessionsOn(hub, []);
		await sessions.open('tmiphone17-safari', PAGE);
		await sessions.poll('tmiphone17-safari');
		expect(hub.received.some((r) => r.path.endsWith('/context'))).toBe(false);
		await sessions.closeAll();
	});

	it('polls by itself, which keeps an idle session open', async () => {
		hub = fakeHub();
		const sessions = sessionsOn(hub, [], [], 20);
		await sessions.open('tmpixel10-chrome', PAGE);
		const count = () => hub!.received.filter((r) => r.body?.script === STATUS_SCRIPT).length;
		// Waits for the second poll rather than for a fixed time, since a loaded machine runs the
		// timer late: the check is that the polls repeat, not how soon.
		for (const end = Date.now() + 5_000; count() < 2 && Date.now() < end; ) await Bun.sleep(10);
		expect(count()).toBeGreaterThanOrEqual(2);
		await sessions.closeAll();
		// A poll sent just before the session closed may still arrive, and none starts after it. A
		// timer of the poll's own period ticks five times, so a session timer that kept running
		// would have sent about five more, however late a loaded machine runs both.
		const atClose = count();
		await new Promise<void>((done) => {
			let ticks = 0;
			const timer = setInterval(() => {
				if (++ticks < 5) return;
				clearInterval(timer);
				done();
			}, 20);
		});
		expect(count() - atClose).toBeLessThanOrEqual(1);
	});

	it('counts a session that the cloud ended as lost, and sends it nothing more than the end command', async () => {
		hub = fakeHub();
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		await sessions.open('tmpixel10-chrome', PAGE);
		expect(sessions.lost('tmpixel10-chrome')).toBe(false);
		hub.drop('session-1');
		await sessions.poll('tmpixel10-chrome');
		expect(sessions.lost('tmpixel10-chrome')).toBe(true);
		expect(lines.at(-1)).toContain('the cloud ended the session');
		const before = hub.received.length;
		await sessions.poll('tmpixel10-chrome');
		await sessions.close('tmpixel10-chrome');
		expect(hub.received.slice(before).map(({ method }) => method)).toEqual(['DELETE']);
		expect(lines.at(-1)).toContain('the cloud ended the session');
		expect(sessions.summary()).toEqual([
			expect.stringContaining(
				'tmpixel10-chrome: https://cloud.example/sessions/session-1 (the cloud ended it early',
			),
		]);
	});

	it('keeps a session whose status reads go unanswered a few times, and counts it lost after that', async () => {
		hub = fakeHub();
		const lines: string[] = [];
		let silent = false;
		const sessions = sessionsOn(hub, lines, [], 60_000, (driver) => ({
			...driver,
			execute: (id, script) =>
				silent
					? Promise.reject(
							new WebDriverError('no answer', 'POST execute: The operation timed out.'),
						)
					: driver.execute(id, script),
		}));
		await sessions.open('tmpixel10-chrome', PAGE);
		silent = true;
		for (let i = 1; i < UNANSWERED_POLLS; i++) await sessions.poll('tmpixel10-chrome');
		expect(sessions.lost('tmpixel10-chrome')).toBe(false);
		expect(lines.at(-1)).toContain(`no answer to the status read, ${UNANSWERED_POLLS - 1} of`);
		silent = false;
		await sessions.poll('tmpixel10-chrome');
		silent = true;
		for (let i = 1; i < UNANSWERED_POLLS; i++) await sessions.poll('tmpixel10-chrome');
		expect(sessions.lost('tmpixel10-chrome')).toBe(false);
		await sessions.poll('tmpixel10-chrome');
		expect(sessions.lost('tmpixel10-chrome')).toBe(true);
		expect(lines.at(-1)).toContain('the cloud ended the session: POST execute');
		// The cloud still holds a session that stopped answering, so it gets the end command.
		await sessions.close('tmpixel10-chrome');
		expect(hub.received.at(-1)?.method).toBe('DELETE');
		expect(lines.at(-1)).toBe('tmpixel10-chrome: session ended');
	});

	it('counts a status read whose script timed out as unanswered, not as a lost session', async () => {
		hub = fakeHub();
		const lines: string[] = [];
		let busy = false;
		const sessions = sessionsOn(hub, lines, [], 60_000, (driver) => ({
			...driver,
			execute: (id, script) =>
				busy
					? Promise.reject(
							new WebDriverError(
								'script timeout',
								'POST execute: script timeout: Timed out waiting for the script result.',
							),
						)
					: driver.execute(id, script),
		}));
		await sessions.open('tmpixel10-chrome', PAGE);
		busy = true;
		for (let i = 1; i < UNANSWERED_POLLS; i++) await sessions.poll('tmpixel10-chrome');
		expect(sessions.lost('tmpixel10-chrome')).toBe(false);
		expect(lines.at(-1)).toContain(`no answer to the status read, ${UNANSWERED_POLLS - 1} of`);
		busy = false;
		await sessions.poll('tmpixel10-chrome');
		expect(sessions.lost('tmpixel10-chrome')).toBe(false);
		busy = true;
		for (let i = 0; i < UNANSWERED_POLLS; i++) await sessions.poll('tmpixel10-chrome');
		expect(sessions.lost('tmpixel10-chrome')).toBe(true);
		expect(lines.at(-1)).toContain('the cloud ended the session: POST execute: script timeout');
	});

	it('counts an answer whose body timed out as no answer, not as a lost session', async () => {
		const timeout = () =>
			Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'));
		const driver = webDriver(
			'https://hub.example',
			{},
			(text) => text,
			(async () =>
				({
					ok: true,
					status: 200,
					text: timeout,
				}) as unknown as Response) as unknown as typeof fetch,
		);
		const error = await driver.execute('session-1', 'return 1').catch((e: unknown) => e);
		expect(error).toBeInstanceOf(WebDriverError);
		expect((error as WebDriverError).code).toBe('no answer');
		expect((error as WebDriverError).message).toContain('The operation timed out.');
	});

	it('reports a session the cloud refused, without the credentials that the error quoted', async () => {
		hub = fakeHub({ refuseSessions: true });
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		expect(await sessions.open('tmpixel10-chrome', PAGE)).toBe(false);
		expect(lines.at(-1)).toContain(
			'the cloud did not open a session: POST /session: session not created',
		);
		expect(lines.join('\n')).not.toContain(CREDENTIALS.key);
		expect(lines.join('\n')).not.toContain(CREDENTIALS.user);
		expect(sessions.summary()).toEqual([]);
	});

	it('asks again for a session while the cloud cuts the request, up to a limit', async () => {
		hub = fakeHub();
		let cuts = OPEN_TRIES - 1;
		let asked = 0;
		const sessions = sessionsOn(hub, [], [], undefined, (driver) => ({
			...driver,
			newSession: (capabilities) => {
				asked++;
				return cuts-- > 0
					? Promise.reject(new WebDriverError('no answer', 'POST /session: closed'))
					: driver.newSession(capabilities);
			},
		}));
		expect(await sessions.open('tmpixel10-chrome', PAGE)).toBe(true);
		expect(asked).toBe(OPEN_TRIES);
		await sessions.closeAll();
		cuts = OPEN_TRIES;
		asked = 0;
		expect(await sessions.open('tmiphone17-safari', PAGE)).toBe(false);
		expect(asked).toBe(OPEN_TRIES);
	});

	it('ends a session that could not load the runner page', async () => {
		hub = fakeHub({ failNavigate: true });
		const lines: string[] = [];
		const sessions = sessionsOn(hub, lines);
		expect(await sessions.open('tmpixel10-chrome', PAGE)).toBe(false);
		expect(hub.received.at(-1)).toMatchObject({ method: 'DELETE', path: '/session/session-1' });
	});

	it('asks again for the page of a session that the service did not know at its start', async () => {
		hub = fakeHub();
		const links = [undefined, 'https://cloud.example/late'];
		const sessions = sessionsOn(hub, [], [], undefined, undefined, async () => links.shift());
		await sessions.open('tmpixel10-chrome', PAGE);
		await sessions.close('tmpixel10-chrome');
		await sessions.mark('tmpixel10-chrome', true, 'passed');
		expect(sessions.summary()).toEqual(['tmpixel10-chrome: https://cloud.example/late']);
	});

	it('marks a session passed or failed with the reason, after it ended', async () => {
		hub = fakeHub();
		const marks: unknown[] = [];
		const sessions = sessionsOn(hub, [], marks);
		await sessions.open('tmpixel10-chrome', PAGE);
		await sessions.close('tmpixel10-chrome');
		await sessions.mark(
			'tmpixel10-chrome',
			false,
			'tmpixel10-chrome: 46 passed, 0 skipped, 4 failed',
		);
		await sessions.mark('tmiphone17-safari', true, 'never opened, so nothing to mark');
		expect(marks).toEqual([
			{
				id: 'session-1',
				passed: false,
				reason: 'tmpixel10-chrome: 46 passed, 0 skipped, 4 failed',
			},
		]);
	});
});

describe('deviceText', () => {
	it('names the device, its system and its browser as people do', () => {
		expect(deviceText(cloudDevice('tmiphone17-safari') as CloudDevice)).toBe(
			'iPhone 17, iOS 26, safari',
		);
		expect(deviceText(cloudDevice('tmmacsequoia-safari') as CloudDevice)).toBe(
			'macOS Sequoia, safari',
		);
	});
});
