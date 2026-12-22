// Renders the sound scene in Chrome, with the add-on's own page half and worklet, and returns the
// samples. tests/native/sound.ts compares them with the native mixer's.

import { join, resolve } from 'node:path';
import { launchRepoBrowser } from '../lib/chrome-for-testing.ts';
import { SCENE_HOST, SCENE_RATE, type ScenePanning, sceneFiles } from './sound-scene.ts';

const ROOT = resolve(import.meta.dir, '../..');
const SOUND = '/packages/sound/';

/** The page's script, with the address of the add-on's page half in the place of its own. */
async function pageScript(origin: string): Promise<string> {
	const built = await Bun.build({
		entrypoints: [join(import.meta.dir, 'sound-chrome-page.ts')],
		target: 'browser',
		conditions: ['null3d-source'],
		define: { 'import.meta.url': JSON.stringify(`${origin}${SOUND}src/page.ts`) },
		plugins: [
			{
				name: 'no-engine',
				setup(build) {
					// The add-on's halves take only the checks of their own version and name from the engine.
					build.onResolve({ filter: /^@null3d\/engine$/ }, () => ({
						path: 'engine',
						namespace: 'no-engine',
					}));
					build.onLoad({ filter: /./, namespace: 'no-engine' }, () => ({
						contents:
							'export function checkAddonVersion() {}\nexport function declareAddonNamespace() {}',
						loader: 'js',
					}));
				},
			},
		],
	});
	const [script] = built.outputs;
	if (!script) throw new Error(`the page did not build: ${built.logs.join('\n')}`);
	return script.text();
}

/** The scene's samples from Chrome, left then right for each, and the browser's version. */
export async function chromeRender(
	panning: ScenePanning,
): Promise<{ samples: Float32Array; version: string }> {
	const files = sceneFiles();
	const result = Promise.withResolvers<Float32Array>();
	const worklet = new Bun.Transpiler({ loader: 'ts' });
	let script = '';
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		maxRequestBodySize: 1 << 28,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			const js = { headers: { 'content-type': 'text/javascript' } };
			if (path === '/')
				return new Response(
					'<!doctype html><link rel="icon" href="data:,"><script type="module" src="/page.js"></script>',
					{
						headers: { 'content-type': 'text/html' },
					},
				);
			if (path === '/page.js') return new Response(script, js);
			if (path.startsWith('/files/')) {
				const file = files.get(`${SCENE_HOST}${path.slice('/files/'.length)}`);
				return file ? new Response(Buffer.from(file)) : new Response(null, { status: 404 });
			}
			if (path === `${SOUND}src/mixer-worklet.ts`)
				return new Response(worklet.transformSync(await Bun.file(join(ROOT, path)).text()), js);
			if (path === `${SOUND}dist/sound.wasm`) return new Response(Bun.file(join(ROOT, path)));
			if (path === '/samples') {
				result.resolve(new Float32Array(await request.arrayBuffer()));
				return new Response();
			}
			if (path === '/failed') {
				result.reject(new Error(`Chrome did not render the scene: ${await request.text()}`));
				return new Response();
			}
			return new Response(null, { status: 404 });
		},
	});
	const browser = await launchRepoBrowser('chrome-real-gpu');
	try {
		script = await pageScript(server.url.origin);
		const page = await browser.newPage();
		const said: string[] = [];
		page.on('console', (message) => said.push(message.text()));
		page.on('pageerror', (error) => result.reject(error));
		await page.goto(`${server.url.href}?panning=${panning}`);
		const late = setTimeout(
			() => result.reject(new Error(`Chrome gave no samples in time. ${said.join('\n')}`)),
			300_000,
		);
		const samples = await result.promise.finally(() => clearTimeout(late));
		if (said.length > 0) throw new Error(`the add-on warned in Chrome: ${said.join('\n')}`);
		return { samples, version: browser.version() };
	} finally {
		await browser.close();
		await server.stop(true);
	}
}

/** A decoded sound file: its rate, and each channel's samples. */
export interface Decoded {
	readonly rate: number;
	readonly channels: readonly Float32Array[];
}

/** Decodes sound files in Chrome as the add-on's page half does, at the scene's rate. */
export async function chromeDecode(files: readonly Uint8Array[]): Promise<Decoded[]> {
	const decoded: Decoded[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		maxRequestBodySize: 1 << 28,
		async fetch(request) {
			const { pathname, searchParams } = new URL(request.url);
			const index = Number(searchParams.get('file') ?? -1);
			if (pathname === '/')
				return new Response('<!doctype html><link rel="icon" href="data:,">', {
					headers: { 'content-type': 'text/html' },
				});
			if (pathname === '/file') return new Response(Buffer.from(files[index] as Uint8Array));
			const samples = new Float32Array(await request.arrayBuffer());
			const length = samples.length / Number(searchParams.get('channels'));
			decoded[index] = {
				rate: SCENE_RATE,
				channels: Array.from({ length: samples.length / length }, (_, c) =>
					samples.subarray(c * length, (c + 1) * length),
				),
			};
			return new Response();
		},
	});
	const browser = await launchRepoBrowser('chrome-real-gpu');
	try {
		const page = await browser.newPage();
		await page.goto(server.url.href);
		await page.evaluate(
			async ([count, rate]: [number, number]) => {
				const context = new OfflineAudioContext(2, 1, rate);
				for (let i = 0; i < count; i++) {
					const bytes = await (await fetch(`/file?file=${i}`)).arrayBuffer();
					const buffer = await context.decodeAudioData(bytes);
					const all = new Float32Array(buffer.length * buffer.numberOfChannels);
					for (let c = 0; c < buffer.numberOfChannels; c++)
						all.set(buffer.getChannelData(c), c * buffer.length);
					await fetch(`/decoded?file=${i}&channels=${buffer.numberOfChannels}`, {
						method: 'POST',
						body: all,
					});
				}
			},
			[files.length, SCENE_RATE] as [number, number],
		);
		return decoded;
	} finally {
		await browser.close();
		await server.stop(true);
	}
}
