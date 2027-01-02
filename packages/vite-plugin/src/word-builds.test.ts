import { describe, expect, it } from 'bun:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { brotliDecompressSync } from 'node:zlib';
import type {
	MaterialResult,
	MaterialSource,
	ShaderCompiler,
	ShaderProblem,
} from './shader-compiler';
import type { ShaderVariant } from './shader-types';
import { contentKey, readAsks, type WordAsk, WordBuilds, type WordReports } from './word-builds';

/** The word that the compiler below refuses for WGSL that holds `broken`. */
const BAD_WORD = 32;

/** A build that names the text that it came from, as a real one holds it. */
function build(source: string, permutation: number, target: string): ShaderVariant {
	const stage = { source: `${target} ${source}`, uniformBlocks: [], textures: [] };
	return {
		permutation,
		wgsl: target === 'wgsl' ? { source: `wgsl ${source}`, pipelines: {} } : null,
		glsl: target === 'glsl' ? { main: { vertex: stage, fragment: stage } } : null,
	};
}

/** A compiler that records its requests, and holds each until `release` when `held` is true. */
function recorder(held = false) {
	const requests: MaterialSource[] = [];
	let release = () => {};
	const gate = held
		? new Promise<void>((resolve) => {
				release = resolve;
			})
		: Promise.resolve();
	const problem = (line: number, name: string): ShaderProblem => ({
		file: 'a.wgsl',
		line,
		column: 1,
		feature: null,
		message: 'no definition in scope',
		variants: [name],
	});
	const material = async (request: MaterialSource): Promise<MaterialResult> => {
		requests.push(request);
		if (request.build?.word !== 0) await gate;
		const { word = 0, target } = request.build ?? {};
		const name = `web_${word}_${target ?? 'both'}`;
		if (request.source.includes('broken') && word >= BAD_WORD)
			return { ok: false, problems: [problem(7, name)] };
		const variants = Object.fromEntries(
			(target ? [target] : ['wgsl', 'glsl']).map((path) => [
				`${path}_${word}`,
				build(request.source, word, path),
			]),
		);
		return {
			ok: true,
			material: {
				functions: ['surface'],
				uniforms: [],
				textures: [],
				variants,
				locations: [],
				attributes: 0,
				baseColor: false,
				objectIds: false,
				sceneDepth: false,
				readsTime: false,
				alpha: false,
				shapesDepth: false,
				permutations: 99,
			},
			warnings: request.source.includes('warn') ? [problem(3, name)] : [],
		};
	};
	const compiler = { material } as unknown as ShaderCompiler;
	return { compiler, requests, release: () => release() };
}

/** Reports that keep what they hear. */
function reports() {
	const failed: [string, readonly ShaderProblem[]][] = [];
	const warned: [string, readonly ShaderProblem[]][] = [];
	const heard: WordReports = {
		failed: (id, problems) => {
			failed.push([id, problems]);
			return 'the message of the overlay';
		},
		warned: (id, warnings) => warned.push([id, warnings]),
	};
	return { ...heard, all: { failed, warned } };
}

const serving = (compiler: ShaderCompiler) =>
	new WordBuilds(
		compiler,
		() => true,
		(path) => `/project/${path}`,
	);

/** The id that a load of `source` gives a page. */
async function idOf(words: WordBuilds, source: string, path = 'a.wgsl', modules = {}) {
	const result = await words.compiler.material({ path, source, ...modules });
	if (!result.ok) throw new Error('the WGSL did not compile');
	expect(result.material.variants).toEqual({});
	return result.material.words as string;
}

const ask = (id: string, word: number, target: 'wgsl' | 'glsl' = 'wgsl'): WordAsk => ({
	id,
	word,
	target,
});

/** The WGSL that the builds of an answer came from. */
const textOf = (answer: unknown) =>
	Object.values((answer as { builds: Record<string, ShaderVariant> }).builds)[0]?.wgsl?.source;

describe('the builds of a custom material on the dev server', () => {
	it('load with the build without features for both GPU paths, and compile the others when asked', async () => {
		const { compiler, requests } = recorder();
		const words = serving(compiler);
		const id = await idOf(words, 'one');
		expect(requests).toEqual([{ path: 'a.wgsl', source: 'one', build: { word: 0 } }]);
		const [answer] = await words.answer([ask(id, 66, 'glsl')], reports());
		expect(answer).toEqual({ builds: { glsl_66: build('one', 66, 'glsl') } });
		expect(requests[1]?.build).toEqual({ word: 66, target: 'glsl' });
	});

	it('come whole from the compiler in a production build', async () => {
		const { compiler, requests } = recorder();
		const words = new WordBuilds(
			compiler,
			() => false,
			(path) => path,
		);
		const result = await words.compiler.material({ path: 'a.wgsl', source: 'one' });
		expect(requests[0]?.build).toBeUndefined();
		expect(result.ok && result.material.words).toBeUndefined();
		expect(result.ok && Object.keys(result.material.variants)).toHaveLength(2);
	});

	it('stay those of the text that a page loaded, also when an edit lands during its request', async () => {
		const { compiler, release } = recorder(true);
		const words = serving(compiler);
		const before = await idOf(words, 'one');
		const asked = words.answer([ask(before, 2)], reports());
		const after = await idOf(words, 'two');
		expect(after).not.toBe(before);
		release();
		expect(textOf((await asked)[0])).toBe('wgsl one');
		// A page that still runs the old text, and one with the new text, each get their own.
		const both = await words.answer([ask(before, 34), ask(after, 34)], reports());
		expect(both.map(textOf)).toEqual(['wgsl one', 'wgsl two']);
	});

	it('share an id between places with the same text, and not between texts whose modules differ', async () => {
		const words = serving(recorder().compiler);
		const modules = (source: string) => ({ modules: [{ path: 'noise.wgsl', source }] });
		const id = await idOf(words, 'one');
		expect(await idOf(words, 'one', 'b.wgsl')).toBe(id);
		const first = await idOf(words, 'one', 'a.wgsl', modules('x'));
		expect(first).not.toBe(id);
		expect(await idOf(words, 'one', 'a.wgsl', modules('y'))).not.toBe(first);
	});

	it('are refused for a text that the server does not hold, as after a restart', async () => {
		const id = await idOf(serving(recorder().compiler), 'one');
		const { compiler, requests } = recorder();
		const [answer] = await serving(compiler).answer([ask(id, 2)], reports());
		expect(answer).toEqual({ error: expect.stringContaining('Reload the page') });
		expect(requests).toEqual([]);
	});

	it('of one request all start before any of them ends', async () => {
		const { compiler, requests, release } = recorder(true);
		const words = serving(compiler);
		const id = await idOf(words, 'one');
		const asked = words.answer(
			[2, 34, 66, 98].map((word) => ask(id, word)),
			reports(),
		);
		await Bun.sleep(0);
		expect(requests).toHaveLength(5);
		release();
		expect(await asked).toHaveLength(4);
	});

	it('report a problem once with every build that has it, and leave the others', async () => {
		const words = serving(recorder().compiler);
		const id = await idOf(words, 'broken');
		const heard = reports();
		const answers = await words.answer([ask(id, 2), ask(id, 34), ask(id, 66)], heard);
		expect(answers.map((answer) => Object.keys(answer)[0])).toEqual(['builds', 'fault', 'fault']);
		expect(answers[1]).toEqual({ fault: 'the message of the overlay' });
		expect(heard.all.failed).toHaveLength(1);
		const [failedId, problems] = heard.all.failed[0] ?? [];
		expect(failedId).toBe(id);
		expect(problems?.map(({ variants }) => variants)).toEqual([['web_34_wgsl', 'web_66_wgsl']]);
	});

	it('name the file of the shared module that a problem is in', async () => {
		const words = serving(recorder().compiler);
		const modules = [{ path: 'a.wgsl', source: 'the module' }];
		const id = await idOf(words, 'broken', 'main.wgsl', { modules });
		const heard = reports();
		await words.answer([ask(id, 34)], heard);
		const module = { file: '/project/a.wgsl', text: 'the module' };
		expect(heard.all.failed[0]?.[1][0]?.module).toEqual(module);
	});

	it('print a warning that the load gave no second time', async () => {
		const words = serving(recorder().compiler);
		const id = await idOf(words, 'warn');
		const heard = reports();
		await words.answer([ask(id, 2)], heard);
		expect(heard.all.warned).toEqual([]);
	});
});

describe("a page's request for builds", () => {
	/**
	 * What the server answers a request from the device at `peer` with, or `next` when it leaves it
	 * to a later step.
	 */
	async function answer(words: WordBuilds, method: string, body: string, peer = '127.0.0.1') {
		const req = Object.assign(Readable.from([Buffer.from(body)]), {
			method,
			headers: { host: 'localhost', 'accept-encoding': 'br' },
			socket: { remoteAddress: peer },
		}) as unknown as IncomingMessage;
		return new Promise<{ status: number; body: Buffer; encoding?: string } | 'next'>((resolve) => {
			const headers: Record<string, string> = {};
			const res = {
				statusCode: 200,
				setHeader(name: string, value: string) {
					headers[name] = value;
				},
				end(body = Buffer.alloc(0)) {
					resolve({ status: this.statusCode, body, encoding: headers['Content-Encoding'] });
				},
			};
			words.middleware(reports())(req, res as unknown as ServerResponse, () => resolve('next'));
		});
	}

	it('gets every build that it names, in its order', async () => {
		const words = serving(recorder().compiler);
		const id = await idOf(words, 'one');
		const asks = [ask(id, 34), ask(id, 2, 'glsl')];
		const got = await answer(words, 'POST', JSON.stringify(asks));
		expect(got).toMatchObject({ status: 200 });
		const answers = JSON.parse(String((got as { body: Buffer }).body));
		expect(answers.map((one: { builds: object }) => Object.keys(one.builds))).toEqual([
			['wgsl_34'],
			['glsl_2'],
		]);
	});

	it('gets a compressed answer on another device, and a plain one on this computer', async () => {
		const words = serving(recorder().compiler);
		const asks = JSON.stringify([ask(await idOf(words, 'long '.repeat(1000)), 2)]);
		const near = await answer(words, 'POST', asks);
		const far = await answer(words, 'POST', asks, '192.168.1.20');
		if (near === 'next' || far === 'next') throw new Error('the server gave no answer');
		expect([near.encoding, far.encoding]).toEqual([undefined, 'br']);
		expect(String(brotliDecompressSync(far.body))).toBe(String(near.body));
	});

	it('is refused when it is larger than any scene needs', async () => {
		const words = serving(recorder().compiler);
		const asks = JSON.stringify([ask(await idOf(words, 'one'), 2)]);
		expect(await answer(words, 'POST', asks.padEnd(1 << 20))).toMatchObject({ status: 200 });
		expect(await answer(words, 'POST', asks.padEnd((1 << 20) + 1))).toMatchObject({ status: 400 });
	});

	it('is refused in another form, and other methods go on', async () => {
		const words = serving(recorder().compiler);
		for (const body of ['{', '{}', '[1]', '[{"id":"a","target":"metal","word":1}]'])
			expect(await answer(words, 'POST', body)).toMatchObject({ status: 400 });
		expect(await answer(words, 'GET', '')).toBe('next');
		for (const word of [-1, 1.5, 2 ** 32, '1'])
			expect(readAsks(JSON.stringify([{ id: 'a', target: 'wgsl', word }]))).toBeUndefined();
	});
});

describe('the content key of a shader', () => {
	it('follows the text and its shared modules, wherever the modules lie from the root', () => {
		const wgsl = '#import site::bump::{bump}\n';
		const bump = (path: string, source = '#define_import_path site::bump\n') => [{ path, source }];
		// The repository's dev server and the examples build serve one file from two roots.
		const key = contentKey(wgsl, bump('examples/lib/bump.wgsl'));
		expect(contentKey(wgsl, bump('lib/bump.wgsl'))).toBe(key);
		expect(contentKey(`${wgsl}\n`, bump('lib/bump.wgsl'))).not.toBe(key);
		expect(contentKey(wgsl, bump('lib/bump.wgsl', '#define_import_path site::other\n'))).not.toBe(
			key,
		);
		expect(contentKey(wgsl)).not.toBe(key);
	});
});
