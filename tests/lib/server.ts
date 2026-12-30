// The dev server that serves every browser page, and a way for scripts to start it and wait until
// it answers. HTTPS is the default: a secure origin is what makes WebGPU, and so the High and Ultra
// presets, available. Plain HTTP on localhost stays for a caller that opts out, such as a phone
// reached through adb, whose loopback is a secure origin already.
import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, realpathSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { lanHostName } from '../../tools/lib/host.ts';
import { refuseInQuietWindow } from '../../tools/lib/quiet-window.ts';
import { RUNS_DIR } from './report-collector.ts';

/**
 * The plain HTTP server's port: 5173, or the one that NULL3D_PORT names. Each copy of the
 * repository, such as a second worktree, can then run its own server, and its tools reach that one.
 * The HTTPS server takes the next port, `vite preview`, which serves the production build of the
 * test pages, the one after, and the Chrome debugging port of the benchmark tools the one after.
 * HTTPS is the default for a server a person opens; plain HTTP is the opt-out.
 */
export const HTTP_PORT = devServerPort(process.env.NULL3D_PORT);
export const HTTPS_PORT = HTTP_PORT + 1;
/** Where `vite preview` serves the production build of the test pages. */
export const PREVIEW_PORT = HTTP_PORT + 2;
/**
 * The switch of the production build of the test pages. With the value `skip` a browser run starts
 * no production server and has no production build project. With `prebuilt` the server serves the
 * pages that `bun run build:test-pages` built, and builds none. Unset, the server builds them.
 */
export const PRODUCTION_PAGES_SWITCH = 'NULL3D_PRODUCTION_PAGES';
/**
 * The test pages of the production build, each built on its own (see vite.config.ts), in build
 * order: the engine test page's build empties the build's folder, and each other page adds its own.
 */
export const PRODUCTION_BUILD_PAGES = [
	'engine',
	'start-again',
	'errors',
	'sketch-shaders',
	'ktx2-files',
	'texture-cache',
	'gltf-files',
	'stats',
	'runtime-levels',
	'pipeline-parity',
	'texture-groups',
	'later-groups',
	'build-ahead',
] as const;
/** The production build project's test files, which load the pages of the production build. */
export const PRODUCTION_BUILD_TESTS = [
	'content-security-policy.spec.ts',
	'cdn.spec.ts',
	'engine.spec.ts',
	'errors.spec.ts',
	'sketch-shaders.spec.ts',
	'ktx2.spec.ts',
	'gltf.spec.ts',
	'stats.spec.ts',
	'runtime-levels.spec.ts',
	'readiness-marks.spec.ts',
	'pipeline-parity.spec.ts',
	'texture-progressive.spec.ts',
	'texture-groups-production.spec.ts',
	'later-groups.spec.ts',
	'path-fallback.spec.ts',
	'build-ahead.spec.ts',
] as const;
/**
 * Chrome's debugging port for the benchmark tools that drive Chrome through its debugging protocol:
 * a Chrome they start here, or Chrome on a phone that adb forwards here. Each copy of the repository
 * has its own, so two copies can run these tools at the same time.
 */
export const DEBUG_PORT = HTTP_PORT + 3;
export const REPO_ROOT = join(import.meta.dirname, '../..');

/**
 * The address at which the dev server names the copy of the repository that it serves, and the
 * header of the answer that holds that copy's folder, encoded as a URI component.
 */
const CHECKOUT_PATH = '/__null3d/checkout';
const CHECKOUT_HEADER = 'X-Null3d-Checkout';

/**
 * The dev server's plugin that names the copy of the repository at `root` as the one it serves, so
 * a tool that finds a server already answering on its port can refuse another copy's.
 */
export function checkoutServer(root: string): Plugin {
	return {
		name: 'null3d-checkout',
		configureServer(server) {
			const own = encodeURIComponent(realpathSync(root));
			server.middlewares.use(CHECKOUT_PATH, (_req, res) => {
				res.setHeader(CHECKOUT_HEADER, own);
				res.end();
			});
		},
	};
}

/** The port NULL3D_PORT names, or 5173 without it. */
export function devServerPort(value: string | undefined): number {
	if (value === undefined || value === '') return 5173;
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1024 || port > 65533)
		throw new Error(`NULL3D_PORT must be a port from 1024 to 65533, not ${value}`);
	return port;
}

/** How long a new dev server may take to answer: a cold start on a busy Mac took 44 s. */
const START_TIMEOUT_MS = 90_000;

export interface DevServer {
	/** The address browsers use: localhost for HTTP, the machine's local network name for HTTPS. */
	url: string;
	/** The address this computer uses: localhost for both. */
	selfUrl: string;
	/** Stops the server, and resolves once its process has exited or been killed outright. */
	stop(): Promise<void>;
}

/**
 * Fetches from a server on this computer. The local certificate authority is not in Bun's trust
 * store, so HTTPS skips verification here.
 */
export function localFetch(url: string): Promise<Response> {
	return fetch(url, { tls: { rejectUnauthorized: false } });
}

async function answers(url: string): Promise<boolean> {
	try {
		return (await localFetch(url)).ok;
	} catch {
		return false;
	}
}

/** Servers that this process started and has not stopped yet. */
const running = new Set<ChildProcess>();
/** Work that a signal waits for before the process ends, such as ending remote sessions. */
const cleanups = new Set<() => Promise<unknown>>();
/** The signals that stop a run: Ctrl-C, a plain `kill`, and a closed terminal. */
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
/** How long a signal waits for the cleanups before the process ends anyway. */
const CLEANUP_LIMIT_MS = 20_000;
let stopping = false;

/**
 * Runs the cleanups, for a limited time, then stops every server this process started and ends the
 * process as the signal asks. A second signal while the first one's cleanups run changes nothing.
 */
async function stopAllAndExit(signal: NodeJS.Signals): Promise<void> {
	if (stopping) return;
	stopping = true;
	await Promise.race([
		Promise.allSettled([...cleanups].map((cleanup) => cleanup())),
		new Promise((resolve) => setTimeout(resolve, CLEANUP_LIMIT_MS)),
	]);
	for (const child of running) child.kill();
	process.exit(128 + (constants.signals[signal] ?? 1));
}

/** Listens for the stop signals while any server or cleanup needs them, and not after. */
function updateSignalHandlers(): void {
	const listening = process.listeners('SIGINT').includes(stopAllAndExit);
	const needed = running.size > 0 || cleanups.size > 0;
	if (needed && !listening) for (const signal of STOP_SIGNALS) process.on(signal, stopAllAndExit);
	if (!needed && listening) for (const signal of STOP_SIGNALS) process.off(signal, stopAllAndExit);
}

/** How long a stopped server may take to exit before this process kills it outright. */
const STOP_LIMIT_MS = 5_000;

/** Ends a child process, waiting a limited time for it to exit and then killing it outright. */
async function endProcess(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
	child.kill();
	await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, STOP_LIMIT_MS))]);
	if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

/**
 * Keeps track of a server that this process started, and returns the function that stops it. A
 * process stopped by a signal, such as Ctrl-C or `kill`, then stops its servers first, so no
 * server stays behind on its port for the next run to trip over. The returned function waits for
 * the server to exit, so a process that ends at once leaves no server for another to clear up.
 */
export function trackServer(child: ChildProcess): () => Promise<void> {
	running.add(child);
	updateSignalHandlers();
	const forget = () => {
		running.delete(child);
		updateSignalHandlers();
	};
	child.once('exit', forget);
	return async () => {
		forget();
		await endProcess(child);
	};
}

/**
 * Runs `cleanup` when a signal stops the process, before its servers stop, and returns the function
 * that forgets it. The process waits a limited time for it.
 */
export function onStopSignal(cleanup: () => Promise<unknown>): () => void {
	cleanups.add(cleanup);
	updateSignalHandlers();
	return () => {
		cleanups.delete(cleanup);
		updateSignalHandlers();
	};
}

/** The page a starting dev server answers first, below its address. */
const DEV_PROBE = '/tests/pages/index.html';

/**
 * Runs Vite with `args` in the repository copy at `root`, with `env` added, and waits until the
 * server answers at `selfUrl` followed by `probe`. Stopping the server ends its process, and so does
 * a signal that stops this one. The server's output goes to a log file per port in the runs folder,
 * which CI keeps when a job fails, so a failed page can be checked against what the server said.
 *
 * Every server this module starts takes the heap limit a full picture run needs, whatever the
 * caller passes, since a server that dies part-way through a run refuses every later page and the
 * run then reads as a plant fault rather than a crash.
 */
export const SERVER_HEAP_ENV = { NODE_OPTIONS: '--max-old-space-size=8192' };
async function spawnServer(
	root: string,
	args: readonly string[],
	env: Record<string, string>,
	url: string,
	selfUrl: string,
	probe = DEV_PROBE,
): Promise<DevServer> {
	const child: ChildProcess = spawn('bunx', ['vite', ...args], {
		cwd: root,
		stdio: ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, ...SERVER_HEAP_ENV, ...env },
	});
	const stop = trackServer(child);
	mkdirSync(RUNS_DIR, { recursive: true });
	const log = createWriteStream(join(RUNS_DIR, `server-${new URL(selfUrl).port}.log`), {
		flags: 'a',
	});
	log.write(`${new Date().toISOString()} vite ${args.join(' ')} in ${root}\n`);
	child.stdout?.pipe(log, { end: false });
	child.stderr?.pipe(log, { end: false });
	child.once('close', () => log.end());
	let errors = '';
	child.stderr?.on('data', (chunk: Buffer) => {
		errors += chunk.toString();
	});
	const deadline = Date.now() + START_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (await answers(`${selfUrl}${probe}`)) return { url, selfUrl, stop };
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	await stop();
	throw new Error(`the server did not answer at ${selfUrl}${probe}\n${errors.trim()}`);
}

/** Throws when any server answers at `url`: it could serve another copy's files or another build. */
async function refuseTaken(url: string): Promise<void> {
	const taken = await localFetch(url).then(
		() => true,
		() => false,
	);
	if (taken)
		throw new Error(
			`a server already answers at ${url}; stop it, or give this checkout other ports with NULL3D_PORT`,
		);
}

/**
 * Throws unless the dev server at `url` serves the copy of the repository at `root`. Every copy
 * starts its dev server on the same port unless NULL3D_PORT names another, so a server that already
 * answers there may serve another copy's code: its pictures then pass or fail against this copy's
 * references. A server too old to name its copy is refused too.
 */
export async function refuseOtherCopy(url: string, root = REPO_ROOT): Promise<void> {
	const own = realpathSync(root);
	const answer = await localFetch(`${url}${CHECKOUT_PATH}`).catch(() => undefined);
	const header = answer?.ok ? answer.headers.get(CHECKOUT_HEADER) : null;
	const served = header === null ? undefined : decodeURIComponent(header);
	if (served === own) return;
	const what = served
		? `serves another copy of the repository, ${served}`
		: 'does not name the copy of the repository that it serves, so it may be another copy or an older server';
	throw new Error(
		`the dev server at ${url} ${what}, not ${own}. Stop that server, or give this copy its own ports with NULL3D_PORT`,
	);
}

/**
 * The settings of the real-browser runner's dev server (see vite.config.ts): it tells the browser
 * to keep no copy of the files that Vite serves, so that each import downloads its module in full,
 * and it logs each answer into the runs folder.
 */
export const REAL_BROWSER_SERVER = { NULL3D_BROWSER_CACHE: '0', NULL3D_REQUEST_LOG: '1' };

/**
 * Starts the dev server, or reuses one that already runs and serves this copy of the repository,
 * and waits until it answers. It serves HTTPS unless `https` is false, which is the caller's
 * explicit opt-out for a loopback-only server. `env` adds settings to a server that this call
 * starts; a server that already runs keeps its own.
 */
export async function startServer(
	https = true,
	probe?: string,
	env: Record<string, string> = {},
): Promise<DevServer> {
	refuseInQuietWindow('The dev server');
	const url = https ? `https://${lanHostName()}:${HTTPS_PORT}` : `http://localhost:${HTTP_PORT}`;
	const selfUrl = https ? `https://localhost:${HTTPS_PORT}` : url;
	if (await answers(`${selfUrl}${probe ?? DEV_PROBE}`)) {
		await refuseOtherCopy(selfUrl);
		return { url, selfUrl, stop: async () => {} };
	}
	return spawnServer(
		REPO_ROOT,
		[],
		{ ...env, NULL3D_HTTPS: https ? '1' : '0' },
		url,
		selfUrl,
		probe ?? DEV_PROBE,
	);
}

/**
 * Starts the dev server of another copy of the repository, such as a git worktree that holds
 * another build, on plain HTTP at `port`. Plain HTTP is the explicit opt-out: the tools that call
 * this reach the server over the loopback, which is a secure origin already. It never reuses a
 * server: one that already answers there could serve another copy's code, so the start fails
 * instead.
 */
export async function startServerAt(root: string, port: number): Promise<DevServer> {
	const url = `http://localhost:${port}`;
	await refuseTaken(url);
	return spawnServer(root, [], { NULL3D_HTTPS: '0', NULL3D_PORT: String(port) }, url, url);
}

/**
 * Serves the production build in `outDir` with `vite preview` at `port`, as a developer checks a
 * build before shipping it, and waits until it answers at `probe`, a path in the build. It never
 * reuses a server, which could serve another build. The server runs in the copy of the repository
 * at `root`, whose config and built tools serve the files that the build's pages make on request,
 * such as the sample environment maps. `config` names another Vite config in the copy than its own.
 * It serves plain HTTP by explicit opt-out: the production build is checked over the loopback, which
 * is a secure origin already.
 */
export async function startPreview(
	outDir: string,
	port: number,
	probe: string,
	root = REPO_ROOT,
	config?: string,
): Promise<DevServer> {
	refuseInQuietWindow('The preview server');
	const url = `http://localhost:${port}`;
	await refuseTaken(url);
	const args = ['preview', '--outDir', outDir, '--port', String(port), '--strictPort'];
	if (config) args.push('--config', config);
	return spawnServer(root, args, { NULL3D_HTTPS: '0' }, url, url, probe);
}
