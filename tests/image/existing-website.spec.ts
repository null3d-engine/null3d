// A page that Vite did not build, as a page of Gatsby, Next.js or a CMS: the test writes its HTML by
// hand. It loads the engine from a folder that Vite built with the setup of the guide to existing
// websites (docs/guides/existing-websites.md). The tags in the page's head come from the `head` list
// of the folder's `null3d-files.json`. The browser's own resource timing must show that the core's
// download starts before the page imports the folder's entry, and that each file downloads once. The
// folder sits at a sub-path of the page's site, and on another origin, where the early script must
// still find the core and the start's files from its own address.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'vite';
import null3d, {
	FILES_LIST,
	ISOLATION_HEADERS,
	type OfflineFiles,
} from '../../packages/vite-plugin/src/index.ts';
import { sourceResolve } from '../../tools/lib/source-condition.ts';
import { REPO_ROOT } from '../lib/server.ts';

/** The sources of the engine's folder: its entry, its sketch and its list of shader words. */
const SOURCES = join(REPO_ROOT, 'tests/fixtures/existing-website');
/** The site's static files, in which the engine's folder sits at a sub-path. */
const SITE = join(REPO_ROOT, 'target/existing-website');
/** The engine folder's path on the site. */
const FOLDER = '/app/scene/';
/** How long the server holds the page's script back for the core's request, in ms. */
const HOLD_MS = 5_000;
/** How long the component's script of a framework's page takes to come, in ms. */
const HYDRATION_MS = 3_000;

/** The media type of each kind of file in the folder. */
const TYPES: Record<string, string> = {
	'.js': 'text/javascript',
	'.wasm': 'application/wasm',
	'.bin': 'application/octet-stream',
};

/** The files for the head of a page that loads the folder's entry, as the build lists them. */
function headFiles(): string[] {
	const list: OfflineFiles = JSON.parse(readFileSync(join(SITE, FOLDER, FILES_LIST), 'utf8'));
	return list.head['entry.js'] ?? [];
}

/** The tags that the guide makes from that list, for the folder at `address`. */
function headTags(address: string): string {
	const [early, ...modules] = headFiles();
	return [
		`<script type="module" src="${address}${early}"></script>`,
		...modules.map((file) => `<link rel="modulepreload" href="${address}${file}">`),
	].join('\n');
}

/** The page's HTML, which names the folder's address for its own script. */
const html = (address: string) => `<!doctype html>
<html lang="en" data-scene="${address}">
<head>
<meta charset="utf-8">
<title>A page of another build</title>
<link rel="icon" href="data:,">
${headTags(address)}
</head>
<body>
<canvas style="display: block; width: 320px; height: 240px"></canvas>
<script type="module" src="/site.js"></script>
</body>
</html>
`;

/** The page's own script, which reports the start and the color at the center of the frame. */
const SITE_SCRIPT = `const report = (value) => { globalThis.__site = value; };
try {
	const address = document.documentElement.dataset.scene;
	const importedAt = performance.now();
	const entry = await import(address + 'entry.js');
	const engine = await entry.createEngine({
		canvas: document.querySelector('canvas'),
		sketch: entry.SKETCH,
		preset: 'low',
	});
	await engine.firstFrame;
	const { width, height, pixels } = await engine.captureFrame();
	const at = ((height >> 1) * width + (width >> 1)) * 4;
	report({
		importedAt,
		build: engine.mode.build,
		center: [...pixels.slice(at, at + 3)],
		startFiles: globalThis[Symbol.for('null3d.start-files')]?.base,
		files: performance.getEntriesByType('resource').map(({ name, startTime }) => ({ name, startTime })),
	});
} catch (error) {
	report({ error: String(error) });
}
`;

/**
 * A page of a framework: a script in its HTML starts the engine, and the component's own script
 * comes later, as after hydration.
 */
const hydratedHtml = (address: string) =>
	html(address)
		.replace('<canvas ', '<canvas id="scene" ')
		.replace(
			'<script type="module" src="/site.js">',
			`<script>import('${address}entry.js').then((entry) =>
	entry.startScene(document.getElementById('scene'))).catch(() => {});</script>
<script type="module" src="/component.js">`,
		);

/** The component's script, which must take the engine that the page's HTML started. */
const COMPONENT_SCRIPT = `const report = (value) => { globalThis.__site = value; };
try {
	const canvas = document.getElementById('scene');
	const before = canvas.dataset.null3dCoreReady !== undefined;
	const entry = await import(document.documentElement.dataset.scene + 'entry.js');
	const engine = await entry.startScene(canvas);
	await engine.firstFrame;
	report({ before, same: engine === (await entry.startScene(canvas)) });
} catch (error) {
	report({ error: String(error) });
}
`;

/** What the page's script reports. */
interface SiteResult {
	error?: string;
	/** When the page imported the folder's entry, on the clock of its resource timing. */
	importedAt: number;
	build: 'single' | 'threaded';
	/** The red, green and blue at the center of the frame. */
	center: [number, number, number];
	/** The address that the list of the start's files is relative to. */
	startFiles?: string;
	/** The page's own requests. */
	files: { name: string; startTime: number }[];
}

/** One site of the test, whose server answers for the page's origin and for the folder's. */
interface Site {
	/** The page's address. */
	page: string;
	/** The folder's address, as the page's tags and its script name it. */
	folder: string;
	/** The folder's files that the server sent, and those that it lacks. */
	sent: string[];
	lost: string[];
	server: Server;
}

/** Serves the page, isolated or not, with the folder on its own origin or on another one. */
async function serveSite(isolated: boolean, otherOrigin: boolean): Promise<Site> {
	const site: Site = { page: '', folder: FOLDER, sent: [], lost: [], server: createServer() };
	let coreAsked = () => {};
	const core = new Promise<void>((resolve) => {
		coreAsked = resolve;
	});
	site.server.on('request', async (request, response) => {
		const path = new URL(request.url ?? '/', 'http://localhost').pathname;
		for (const [name, value] of Object.entries(isolated ? ISOLATION_HEADERS : {}))
			response.setHeader(name, value);
		if (path === '/product') {
			response.setHeader('content-type', 'text/html');
			response.end(html(site.folder));
			return;
		}
		if (path === '/hydrated') {
			response.setHeader('content-type', 'text/html');
			response.end(hydratedHtml(site.folder));
			return;
		}
		if (path === '/component.js') {
			// A framework's own scripts take seconds on a phone. The engine starts meanwhile.
			await new Promise((resolve) => setTimeout(resolve, HYDRATION_MS));
			response.setHeader('content-type', TYPES['.js'] as string);
			response.end(COMPONENT_SCRIPT);
			return;
		}
		if (path === '/site.js') {
			// The early script needs a moment to arrive and run, so the page's script comes after the
			// core's request, or after the hold when nothing asks for the core.
			await Promise.race([core, new Promise((resolve) => setTimeout(resolve, HOLD_MS))]);
			response.setHeader('content-type', TYPES['.js'] as string);
			response.end(SITE_SCRIPT);
			return;
		}
		try {
			const body = readFileSync(join(SITE, path));
			site.sent.push(path);
			if (path.endsWith('.wasm')) coreAsked();
			response.setHeader('content-type', TYPES[extname(path)] ?? 'application/octet-stream');
			response.setHeader('cache-control', 'public, max-age=31536000, immutable');
			response.setHeader('access-control-allow-origin', '*');
			response.end(body);
		} catch {
			if (path.startsWith(FOLDER)) site.lost.push(path);
			response.statusCode = 404;
			response.end();
		}
	});
	await new Promise<void>((resolve) => site.server.listen(0, resolve));
	const address = site.server.address();
	if (address === null || typeof address === 'string') throw new Error('the server gave no port');
	site.page = `http://localhost:${address.port}/product`;
	if (otherOrigin) site.folder = `http://127.0.0.1:${address.port}${FOLDER}`;
	return site;
}

/** Opens the site's page, and returns what its script reports. */
async function open(page: Page, site: Site): Promise<SiteResult> {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		if (/error|warning/.test(message.type())) errors.push(message.text());
	});
	await page.goto(site.page);
	await page.waitForFunction(() => '__site' in globalThis, undefined, { timeout: 60_000 });
	const result = await page.evaluate(
		() => (globalThis as unknown as { __site: SiteResult }).__site,
	);
	expect(errors).toEqual([]);
	return result;
}

// The file's tests share one build of the engine's folder (tests/lib/whole-groups.ts).
test.describe.configure({ mode: 'default' });

test.beforeAll(async () => {
	test.setTimeout(5 * 60_000);
	await build({
		root: SOURCES,
		configFile: false,
		logLevel: 'error',
		base: './',
		plugins: [null3d({ shaders: { list: 'shader-permutations.txt' } })],
		resolve: sourceResolve,
		build: {
			outDir: join(SITE, FOLDER),
			emptyOutDir: true,
			modulePreload: false,
			reportCompressedSize: false,
			rollupOptions: {
				input: { entry: 'engine-entry.ts' },
				preserveEntrySignatures: 'exports-only',
				output: { entryFileNames: 'entry.js' },
			},
		},
	});
});

for (const [where, isolated, otherOrigin] of [
	['at a sub-path of its site', true, false],
	['on another origin', false, true],
] as const)
	test(`a page that Vite did not build starts the core early, with the folder ${where}`, async ({
		page,
	}) => {
		test.setTimeout(2 * 60_000);
		const site = await serveSite(isolated, otherOrigin);
		try {
			const result = await open(page, site);
			expect(result.error).toBeUndefined();
			expect(result.build).toBe(isolated ? 'threaded' : 'single');

			const folder = new URL(site.folder, site.page).href;
			const files = headFiles();

			// The early script asked for the one core that this page needs, before the entry ran.
			const cores = result.files.filter(({ name }) => /\/null3d_bg-[\w-]+\.wasm$/.test(name));
			expect(cores).toHaveLength(1);
			expect(cores[0]?.name.startsWith(folder)).toBe(true);
			expect(cores[0]?.startTime).toBeLessThan(result.importedAt);
			expect(result.startFiles).toBe(folder + files[0]);

			// The tags asked for each file before the page did. The page's resource timing also counts
			// a request that the browser's cache answers, so no file that the page loads came twice.
			for (const file of files) {
				const requests = result.files.filter(({ name }) => name === folder + file);
				expect(requests, file).toHaveLength(1);
				expect(requests[0]?.startTime, file).toBeLessThan(result.importedAt);
			}
			const loaded = result.files.map(({ name }) => name).filter((name) => name.startsWith(folder));
			expect(loaded.toSorted()).toEqual([...new Set(loaded)].sort());
			// The server sees the workers' requests too, but not one that the browser's cache answers.
			const sent = new Set(site.sent);
			expect(site.sent.toSorted()).toEqual([...sent].sort());
			expect(site.lost).toEqual([]);

			// The box's orange covers the center of the first frame.
			const [red, green, blue] = result.center;
			expect(red).toBeGreaterThan(green + 40);
			expect(green).toBeGreaterThan(blue + 40);
		} finally {
			site.server.closeAllConnections();
			site.server.close();
		}
	});

test("a script in the page's HTML starts the engine before the page's component runs", async ({
	page,
}) => {
	test.setTimeout(2 * 60_000);
	const site = await serveSite(true, false);
	try {
		await page.goto(site.page.replace('/product', '/hydrated'));
		await page.waitForFunction(() => '__site' in globalThis, undefined, { timeout: 60_000 });
		const result = await page.evaluate(() => (globalThis as unknown as { __site: object }).__site);
		expect(result).toEqual({ before: true, same: true });
	} finally {
		site.server.closeAllConnections();
		site.server.close();
	}
});
