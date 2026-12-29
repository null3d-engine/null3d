// The builds of custom materials on the dev server, which compile one by one as a page draws them.
// A custom material has a build for each mix of features that a scene can bring to it, over a
// thousand for a large one, and a page draws with a few. So a load of the WGSL compiles the build
// without features alone, for both GPU paths, which finds the errors in the WGSL itself. The
// compiled shader names its text by an id, and the engine asks the server for each build that it
// draws with, by the id, the GPU path and the permutation word.
//
// The server keeps the request behind each id: the WGSL with the shared modules that it reached, as
// the page's load compiled them. An edit gives the text a new id, and the old id keeps naming the
// old text, so a page never gets a build of other text than it loaded. An id that this server did
// not give, such as one from before a restart, is refused. A production build has no part of this:
// it compiles every build of its list.
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Connect } from 'vite';
import { compressedAnswer } from './compress.ts';
import {
	joinShares,
	type MaterialResult,
	type MaterialSource,
	type ModuleSource,
	type ShaderCompiler,
	type ShaderProblem,
} from './shader-compiler.ts';
import type { ShaderVariant } from './shader-types.ts';

/** The path below the server's base that answers the engine's requests for builds. */
export const WORDS_PATH = '@null3d/words';

/** The most bytes of one request, far above what the pipelines of a scene's first frame ask for. */
const MOST_BYTES = 1 << 20;

/** One build that a page asks for: the text's id, the GPU path and the permutation word. */
export interface WordAsk {
	readonly id: string;
	readonly target: 'wgsl' | 'glsl';
	readonly word: number;
}

/**
 * The answer to one ask: the build by its name, or none for a word that the material lacks. A fault
 * is in the WGSL itself, so a save can cure it. An error says why the server compiled nothing.
 */
export type WordAnswer =
	| { readonly builds: Readonly<Record<string, ShaderVariant>> }
	| { readonly fault: string }
	| { readonly error: string };

/**
 * What a server does with the problems that the builds of a request have. A problem in the text itself
 * has the text's id as its file, since several files can hold the same text.
 */
export interface WordReports {
	/** Shows the problems that stopped builds of the text `id`, and gives the page's message. */
	failed(id: string, problems: readonly ShaderProblem[]): string;
	/** Shows the warnings of builds of the text `id` that no earlier build of it gave. */
	warned(id: string, warnings: readonly ShaderProblem[]): void;
}

/** The text behind an id. */
interface Loaded {
	/** The request that compiled it, without the choice of builds. */
	readonly request: MaterialSource;
	/** The warnings that its builds gave, each by its place and message. */
	readonly warned: Set<string>;
}

/** The text of a warning that tells it from another, whichever build gave it. */
function warningText({ file, line, column, message }: ShaderProblem): string {
	return JSON.stringify([file, line, column, message]);
}

/** True for a value that names one build, as a page's request brings it. */
function isAsk(value: unknown): value is WordAsk {
	if (typeof value !== 'object' || value === null) return false;
	const { id, target, word } = value as Partial<Record<keyof WordAsk, unknown>>;
	return (
		typeof id === 'string' &&
		(target === 'wgsl' || target === 'glsl') &&
		typeof word === 'number' &&
		word >>> 0 === word
	);
}

/** The asks in the text of a request, or undefined for a text in another form. */
export function readAsks(text: string): WordAsk[] | undefined {
	try {
		const asks: unknown = JSON.parse(text);
		return Array.isArray(asks) && asks.every(isAsk) ? asks : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The content key of a WGSL text and the shared modules that it reached: a hash of the text and of
 * each module's text. It gives a compiled shader the same key on the dev server and in a production
 * build, and gives the same text in two places one key, so the engine shares its templates in both.
 * A module's path stays out: it counts from Vite's root, which two servers of one shader can set
 * apart, and the module's own text holds the name that shaders import it by.
 */
export function contentKey(source: string, modules: readonly ModuleSource[] = []): string {
	const hash = createHash('sha256');
	for (const part of [source, ...modules.map((module) => module.source)])
		hash.update(`${part.length}:${part}`);
	return hash.digest('base64url').slice(0, 22);
}

/** The id of a text, which its builds go by on the dev server: its content key. */
function idOf({ source, modules = [] }: MaterialSource): string {
	return contentKey(source, modules);
}

/** The texts that a dev server compiled, and the builds that pages ask for of each. */
export class WordBuilds {
	private readonly loaded = new Map<string, Loaded>();
	/**
	 * The compiler of the dev server's WGSL. A custom material compiles without features, and comes
	 * back without builds and with the id that its builds go by.
	 */
	readonly compiler: ShaderCompiler;
	private readonly inner: ShaderCompiler;
	private readonly fileOf: (path: string) => string;

	/**
	 * While `active` gives false, as in a production build, `compiler` is `inner` unchanged. `fileOf`
	 * gives the file of a shared module's path in messages.
	 */
	constructor(inner: ShaderCompiler, active: () => boolean, fileOf: (path: string) => string) {
		this.inner = inner;
		this.fileOf = fileOf;
		this.compiler = {
			shader: (shader) => inner.shader(shader),
			material: (material) => (active() ? this.load(material) : inner.material(material)),
			effect: (effect) => inner.effect(effect),
			skyLayer: (layer) => inner.skyLayer(layer),
			modules: (modules) => inner.modules(modules),
		};
	}

	/** Compiles a text's builds without features, and gives the text its id. */
	private async load(request: MaterialSource): Promise<MaterialResult> {
		const result = await this.inner.material({ ...request, build: { word: 0 } });
		if (!result.ok) return result;
		const id = idOf(request);
		if (!this.loaded.has(id)) this.loaded.set(id, { request, warned: new Set() });
		this.fresh(
			id,
			result.warnings.map((warning) => this.located(warning, id, request)),
		);
		return { ...result, material: { ...result.material, variants: {}, words: id } };
	}

	/** The warnings among `warnings` that no earlier build of the text `id` gave. */
	private fresh(id: string, warnings: readonly ShaderProblem[]): ShaderProblem[] {
		const warned = this.loaded.get(id)?.warned ?? new Set();
		return warnings.filter((warning) => {
			const text = warningText(warning);
			return !warned.has(text) && warned.add(text);
		});
	}

	/**
	 * The builds that `asks` name, in their order, each compiled from the text of its id. They all
	 * go to the compiler's threads together. A text whose builds failed goes to `reports` once, with
	 * every build that has each problem.
	 */
	async answer(asks: readonly WordAsk[], reports: WordReports): Promise<WordAnswer[]> {
		const answers = await Promise.all(
			asks.map(async (ask) => ({ id: ask.id, result: await this.build(ask) })),
		);
		const messages = new Map<string, string>();
		for (const id of new Set(asks.map((ask) => ask.id))) {
			const own = answers.flatMap((answer) =>
				answer.id === id && typeof answer.result === 'object' ? [answer.result] : [],
			);
			const failed = joinShares(own.filter((result) => !result.ok));
			if (!failed.ok && failed.problems.length > 0)
				messages.set(id, reports.failed(id, failed.problems));
			const warnings = this.fresh(
				id,
				own.flatMap((result) => (result.ok ? result.warnings : [])),
			);
			if (warnings.length > 0) reports.warned(id, warnings);
		}
		return answers.map(({ id, result }) => {
			if (typeof result === 'string') return { error: result };
			return result.ok
				? { builds: result.material.variants }
				: { fault: messages.get(id) ?? 'the WGSL did not compile' };
		});
	}

	/** The compile of one build, or why none ran. */
	private async build({ id, target, word }: WordAsk): Promise<MaterialResult | string> {
		const text = this.loaded.get(id);
		if (!text)
			return 'the dev server does not hold the WGSL that this page loaded, as after a restart of the server. Reload the page';
		try {
			const { request } = text;
			const result = await this.inner.material({ ...request, build: { word, target } });
			const located = (problem: ShaderProblem) => this.located(problem, id, request);
			return result.ok
				? { ...result, warnings: result.warnings.map(located) }
				: { ok: false, problems: result.problems.map(located) };
		} catch (error) {
			return (error as Error).message;
		}
	}

	/**
	 * A problem of `request`, the text `id`, with the id as its file where it is in the text itself,
	 * or the file and the text of the shared module that it is in.
	 */
	private located(problem: ShaderProblem, id: string, request: MaterialSource): ShaderProblem {
		if (problem.file === request.path) return { ...problem, file: id };
		const module = request.modules?.find(({ path }) => path === problem.file);
		if (!module) return problem;
		return { ...problem, module: { file: this.fileOf(module.path), text: module.source } };
	}

	/** Answers the requests for builds that pages send. */
	middleware(reports: WordReports): Connect.NextHandleFunction {
		return async (req, res, next) => {
			if (req.method !== 'POST') return next();
			try {
				const text = await bodyOf(req);
				const asks = text === undefined ? undefined : readAsks(text);
				if (!asks) {
					res.statusCode = 400;
					res.end();
					return;
				}
				const answer = Buffer.from(JSON.stringify(await this.answer(asks, reports)));
				const { encoding, body } = await compressedAnswer(req, answer);
				if (encoding !== 'identity') res.setHeader('Content-Encoding', encoding);
				res.setHeader('Content-Type', 'application/json');
				res.setHeader('Cache-Control', 'no-store');
				res.end(body);
			} catch (error) {
				next(error);
			}
		};
	}
}

/** The text of a request's body, or undefined for one that is too large. */
async function bodyOf(req: IncomingMessage): Promise<string | undefined> {
	const chunks: Buffer[] = [];
	let bytes = 0;
	for await (const chunk of req as AsyncIterable<Buffer>) {
		bytes += chunk.length;
		if (bytes > MOST_BYTES) return undefined;
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString('utf8');
}
