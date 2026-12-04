import { afterEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:net';
import { DevTools, freePort, limitWorkerNetworks, prepareWorkers, sleep } from './devtools.js';

let server: Server | undefined;
afterEach(() => {
	server?.close();
	server = undefined;
});

describe('DevTools.connect', () => {
	it('gives up at its deadline when the port takes a request and never answers', async () => {
		// Another process can take the free port between its choice and the browser's start, and a
		// process that holds the connection open without answering kept the wait going forever.
		server = createServer(() => {});
		await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
		const address = server.address();
		const port = typeof address === 'object' && address ? address.port : 0;
		const started = Date.now();
		await expect(DevTools.connect(port, 300)).rejects.toThrow(
			`no browser answered on debugging port ${port}`,
		);
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	it('gives up at its deadline when no process listens on the port', async () => {
		const port = await freePort();
		await expect(DevTools.connect(port, 300)).rejects.toThrow(
			`no browser answered on debugging port ${port}`,
		);
	});
});

describe('prepareWorkers', () => {
	/** A browser's debugging socket that records each call and lets the test send its events. */
	function fakeBrowser(refused = new Set<string>()) {
		const calls: string[] = [];
		const sent = new Map<string, object>();
		const listeners = new Map<string, ((params: unknown, sessionId?: string) => void)[]>();
		const devtools = {
			async send(method: string, params: object = {}, sessionId?: string) {
				calls.push(`${sessionId ?? 'browser'} ${method}`);
				sent.set(`${sessionId ?? 'browser'} ${method}`, params);
				if (refused.has(`${sessionId} ${method}`)) throw new Error(`${method}: refused`);
				return {};
			},
			on(method: string, listener: (params: unknown, sessionId?: string) => void) {
				listeners.set(method, [...(listeners.get(method) ?? []), listener]);
				return () => listeners.set(method, []);
			},
		};
		const attach = (sessionId: string, parent: string, type = 'worker') => {
			for (const listener of listeners.get('Target.attachedToTarget') ?? [])
				listener(
					{
						sessionId,
						targetInfo: { targetId: sessionId, type, url: `/${sessionId}.js` },
						waitingForDebugger: true,
					},
					parent,
				);
		};
		return { devtools: devtools as unknown as DevTools, calls, sent, attach };
	}

	it("sets up each worker of the page, and each worker's own workers, before it lets them run", async () => {
		const { devtools, calls, attach } = fakeBrowser();
		const seen: string[] = [];
		await prepareWorkers(devtools, 'page', async (sessionId, worker) => {
			seen.push(worker.url);
			await devtools.send('Network.enable', {}, sessionId);
		});
		attach('render', 'page');
		attach('job', 'render');
		attach('iframe', 'page', 'iframe');
		attach('stranger', 'other-page');
		await sleep(10);
		expect(seen).toEqual(['/render.js', '/job.js']);
		expect(calls).toEqual([
			'page Target.setAutoAttach',
			'render Network.enable',
			'job Network.enable',
			'render Target.setAutoAttach',
			'job Target.setAutoAttach',
			'render Runtime.runIfWaitingForDebugger',
			'job Runtime.runIfWaitingForDebugger',
		]);
	});

	const LINK = {
		offline: false,
		latency: 100,
		downloadThroughput: 2_500_000,
		uploadThroughput: 625_000,
	};

	it('limits each worker with a rule for every address, which reaches the workers that a worker starts', async () => {
		const { devtools, calls, sent, attach } = fakeBrowser();
		await limitWorkerNetworks(devtools, 'page', LINK);
		attach('sketch', 'page');
		attach('gltf', 'sketch');
		await sleep(10);
		for (const worker of ['sketch', 'gltf']) {
			expect(calls).toContain(`${worker} Network.enable`);
			expect(sent.get(`${worker} Network.emulateNetworkConditionsByRule`)).toEqual({
				offline: false,
				matchedNetworkConditions: [
					{
						urlPattern: '',
						latency: 100,
						downloadThroughput: 2_500_000,
						uploadThroughput: 625_000,
					},
				],
			});
		}
	});

	it('lets a worker run when its setup fails', async () => {
		const { devtools, calls, attach } = fakeBrowser(new Set(['render Network.enable']));
		await limitWorkerNetworks(devtools, 'page', LINK);
		attach('render', 'page');
		await sleep(10);
		expect(calls).toEqual([
			'page Target.setAutoAttach',
			'render Network.enable',
			'render Runtime.runIfWaitingForDebugger',
		]);
	});
});
