// Hot updates of WGSL on the dev server. When a `.wgsl` file changes, or only the WGSL of tagged
// template literals in a script changes, the plugin compiles the new WGSL and sends it to the
// page under a key, with no page reload. A small client module on each page hands it to the
// null3D engines there, which swap the shader of each custom material with that key. WGSL that
// does not compile shows in Vite's overlay, and the page keeps the old shader. An edit that
// changes what the page keeps of a material, such as its uniforms, reloads the page as before.
// In a project with a shader list, the same client sends the server each permutation word that
// the page draws with, and shows the server's warning about a word that the list lacks.
import { shaderKey } from './material-builds.ts';
import { wordsAddress } from './pack.ts';
import type { CompiledWgsl } from './shader-types.ts';
import { findTaggedWgsl, type TaggedWgsl } from './wgsl.ts';

/** The event that carries hot updates, on Vite's channel and on the page's global object. */
export const WGSL_UPDATE_EVENT = 'null3d:wgsl';

/** The module that hands hot updates to the engines on a page, which the dev server injects. */
export const HOT_CLIENT = 'virtual:null3d/hot';

/** The module id of the hot client, which no other plugin loads. */
export const HOT_CLIENT_ID = `\0${HOT_CLIENT}`;

/** The hot client's name or its module id, as Vite's hook filters match them. */
export const HOT_CLIENT_ADDRESS = /^\0?virtual:null3d\/hot$/;

/** The event that carries a permutation word that a page draws with, from the page to the server. */
export const PERMUTATION_WORD_EVENT = 'null3d:permutation';

/** The event that carries the dev server's warning about a word that the project's list lacks. */
export const UNLISTED_WORD_EVENT = 'null3d:unlisted';

/** The event that carries the GPU path that a page's engine started on, from the page to the server. */
export const GPU_PATH_EVENT = 'null3d:gpu-path';

/** The event that carries the dev server's warning about a GPU path that a build does not ship. */
export const UNSHIPPED_PATH_EVENT = 'null3d:unshipped-path';

/**
 * The hot client's code, which gives each custom material the address of its builds under
 * `wordsPath` before it hands the update on. It also closes Vite's overlay, which may show an
 * earlier WGSL error. In a project with a shader list (`listed`), it also sends the dev server each
 * permutation word that the page's engines draw with, once, and shows the server's warning about a
 * word that the list lacks in the browser's console. A recording run adds its page's words to the
 * list, so it sends none. With `paths`, it sends the GPU path that each engine started on, and
 * shows the server's warning about a path that a production build does not ship.
 */
export function hotClientCode(wordsPath: string, listed: boolean, paths = false): string {
	const wgsl = `	import.meta.hot.on(${JSON.stringify(WGSL_UPDATE_EVENT)}, ({ updates }) => {
		for (const overlay of document.querySelectorAll('vite-error-overlay')) overlay.close();
		for (const { shader } of updates) if (shader.words) shader.words = ${wordsAddress(wordsPath, 'shader')};
		globalThis.dispatchEvent(new CustomEvent(${JSON.stringify(WGSL_UPDATE_EVENT)}, { detail: updates }));
		console.debug('[null3D] hot updated: ' + updates.map((update) => update.key).join(', '));
	});
`;
	const words = `	if (new URLSearchParams(location.search).get('permutations') !== 'record') {
		const sent = new Set();
		globalThis.addEventListener(${JSON.stringify(PERMUTATION_WORD_EVENT)}, ({ detail: word }) => {
			if (sent.has(word)) return;
			sent.add(word);
			import.meta.hot.send(${JSON.stringify(PERMUTATION_WORD_EVENT)}, { word, page: location.pathname });
		});
		import.meta.hot.on(${JSON.stringify(UNLISTED_WORD_EVENT)}, ({ message }) => console.warn('[null3D] ' + message));
	}
`;
	const gpuPaths = `	{
		const sent = new Set();
		globalThis.addEventListener(${JSON.stringify(GPU_PATH_EVENT)}, ({ detail: path }) => {
			if (sent.has(path)) return;
			sent.add(path);
			import.meta.hot.send(${JSON.stringify(GPU_PATH_EVENT)}, { path, page: location.pathname });
		});
		import.meta.hot.on(${JSON.stringify(UNSHIPPED_PATH_EVENT)}, ({ message }) => console.warn('[null3D] ' + message));
	}
`;
	return `if (import.meta.hot) {\n${wgsl}${listed ? words : ''}${paths ? gpuPaths : ''}}\n`;
}

/** One hot update: the new compiled WGSL under its key. */
export interface WgslUpdate {
	readonly key: string;
	readonly shader: CompiledWgsl;
}

/**
 * The key of a project's WGSL: a `.wgsl` file's path from the project's root, or that of a script
 * with the place of a tagged literal among the script's literals, from 0.
 */
export function hotKey(path: string, literal?: number): string {
	return literal === undefined ? path : `${path}#${literal}`;
}

/**
 * What a running page keeps of compiled WGSL, as text: everything of a custom material but its
 * builds. A material whose new WGSL keeps it can swap its shader. Null for a whole shader, which
 * code outside the engine uses as it likes, and for a custom effect or tone curve, which the
 * engine does not swap. Only a reload brings either a new one.
 */
export function contractOf(shader: CompiledWgsl): string | null {
	if (shader.kind !== 'material') return null;
	const { uniforms, textures, locations, attributes, baseColor, objectIds, sceneDepth, alpha } =
		shader;
	// A vertex offset gives the material the builds of its shadow casters, and reading an index or
	// an id makes the engine keep the table of object ranges. Reading the scene's depth makes it
	// bind the copy. The engine fixes each when it creates the material.
	const casts = shader.functions.includes('vertexOffset');
	return JSON.stringify({
		uniforms,
		textures,
		locations,
		attributes,
		baseColor,
		casts,
		objectIds,
		sceneDepth,
		readsTime: shader.readsTime !== false,
		// A surface that sets or reads the alpha gives the material the cut-out builds, and the
		// engine fixes those and the draw list's mask when it creates it.
		alpha,
		// A shader that drops samples or writes its own depth stays out of the depth prepass.
		shapesDepth: shader.shapesDepth === true,
		// A draw shader's pipelines declare no vertex buffer, so a change to or from one reloads.
		meshless: shader.meshless === true,
	});
}

/**
 * The code of a script with the text of its tagged literals left out, so two scripts whose code
 * differs only in their WGSL give the same text.
 */
function frameOf(code: string, literals: readonly TaggedWgsl[]): string {
	let frame = '';
	let at = 0;
	for (const { start, end } of literals) {
		frame += `${code.slice(at, start)}\`\``;
		at = end;
	}
	return frame + code.slice(at);
}

/** A tagged literal of a script, with its place among the script's literals. */
export interface ChangedLiteral {
	readonly index: number;
	readonly literal: TaggedWgsl;
}

/**
 * The tagged literals of a script whose WGSL differs between two versions of its code, or null
 * when the code differs elsewhere too, so the script itself must run again.
 */
export function changedLiterals(
	before: string,
	after: string,
	file: string,
): ChangedLiteral[] | null {
	const old = findTaggedWgsl(before, file);
	const now = findTaggedWgsl(after, file);
	if (old.length === 0 || old.length !== now.length) return null;
	if (frameOf(before, old) !== frameOf(after, now)) return null;
	return now.flatMap((literal, index) =>
		literal.source === old[index]?.source ? [] : [{ index, literal }],
	);
}

/** What the dev server knows of the WGSL that pages run, to judge each change. */
export class HotState {
	/** The contract of each key's WGSL as the page runs it. */
	private readonly contracts = new Map<string, string | null>();
	/** The content key of each key's WGSL as the page runs it. */
	private readonly contents = new Map<string, string>();
	/** The code of each script with tagged WGSL, as the page runs it, by file. */
	readonly scripts = new Map<string, string>();

	/** Notes the WGSL that the page runs under a key. */
	remember(key: string, shader: CompiledWgsl): void {
		this.contracts.set(key, contractOf(shader));
		this.contents.set(key, shaderKey(shader));
	}

	/** True when the page runs `shader` under a key. */
	holds(key: string, shader: CompiledWgsl): boolean {
		return this.contents.get(key) === shaderKey(shader);
	}

	/**
	 * Forgets the WGSL of a file that did not load, so the page that asked for it reloads once the
	 * file compiles again.
	 */
	forget(path: string, file: string): void {
		for (const key of [...this.contracts.keys()])
			if (key === path || key.startsWith(`${path}#`)) {
				this.contracts.delete(key);
				this.contents.delete(key);
			}
		this.scripts.delete(file);
	}

	/**
	 * True when the page can swap the WGSL under a key for `shader` without a reload: both are
	 * custom materials with the same contract, and no WGSL under another key has the content of
	 * the WGSL under this one. The engine gives WGSL of one content one template, so a swap there
	 * would change the other key's materials too.
	 */
	swaps(key: string, shader: CompiledWgsl): boolean {
		const before = this.contracts.get(key);
		const after = contractOf(shader);
		return before !== undefined && before !== null && before === after && !this.shared(key);
	}

	/** True when WGSL under another key has the same content as the WGSL under `key`. */
	private shared(key: string): boolean {
		const content = this.contents.get(key);
		for (const [other, otherContent] of this.contents)
			if (other !== key && otherContent === content) return true;
		return false;
	}
}

/**
 * The window after Vite's file watcher reports a change of a file in which it drops the next change
 * of the same file. The watcher drops such a change rather than delaying it, so no event follows.
 */
export const WATCHER_DROP_MS = 50;

/**
 * How long after a hot update reads its file the plugin reads the file again: past the watcher's
 * window, with room for a save that is still being written.
 */
export const SAVE_CHECK_MS = 4 * WATCHER_DROP_MS;

/**
 * The hot updates of each file on the dev server. Vite starts an update for each change that its
 * watcher reports, with no queue, and the watcher drops a change that comes soon after the last one
 * it reported. An editor that formats on save writes such a change, and so does a fix saved as
 * soon as the overlay shows an error. So each update takes a number, and an update that a newer one
 * of its file overtook sends nothing. And the file is read again once the watcher's window has
 * passed: when it no longer holds what the newest update read, its change goes through again.
 */
export class FileUpdates {
	/** The number of the last update that started. */
	private count = 0;
	/** The number of each file's newest update. */
	private readonly newestOf = new Map<string, number>();
	/** Each file's check that waits. */
	private readonly checks = new Map<string, ReturnType<typeof setTimeout>>();
	/** The wait before a file is read again. */
	private readonly checkMs: number;
	/** True once the dev server has closed. */
	private closed = false;

	/** `checkMs` is the wait before a file is read again. */
	constructor(checkMs = SAVE_CHECK_MS) {
		this.checkMs = checkMs;
	}

	/** Starts an update of `file`, and returns its number. */
	start(file: string): number {
		this.count++;
		this.newestOf.set(file, this.count);
		return this.count;
	}

	/** True while `update` is the newest update of `file`. A newer one sends what the file holds. */
	newest(file: string, update: number): boolean {
		return this.newestOf.get(file) === update;
	}

	/**
	 * Notes that update `update` of `file` read `text`. After the wait, `read` reads the file again,
	 * and `changed` runs when the file holds other text and no newer update has started. A file that
	 * cannot be read is left to the watcher, which reports its removal.
	 */
	check(
		file: string,
		update: number,
		text: string,
		read: () => Promise<string>,
		changed: () => void,
	): void {
		if (!this.newest(file, update)) return;
		clearTimeout(this.checks.get(file));
		const timer = setTimeout(() => {
			this.checks.delete(file);
			read().then(
				(now) => {
					if (now !== text && this.newest(file, update) && !this.closed) changed();
				},
				() => {},
			);
		}, this.checkMs);
		// A check never keeps the dev server's process alive.
		timer.unref?.();
		this.checks.set(file, timer);
	}

	/** Stops the checks that wait, as the dev server closes. */
	close(): void {
		this.closed = true;
		for (const timer of this.checks.values()) clearTimeout(timer);
		this.checks.clear();
	}
}

/**
 * The dev server's warning when a page draws a GPU path that a production build does not ship, or
 * undefined when the page draws a path that the build ships. Only the WebGL2 path can be left out:
 * the shader compiler builds every shader for WebGPU.
 */
export function unshippedPathWarning(
	path: string,
	page: string,
	glsl: boolean,
): string | undefined {
	if (glsl || path !== 'webgl2') return undefined;
	return `${page} draws with WebGL2, which a production build with shaders.gpuPaths: ['webgpu'] does not ship. That build stops the page with E1308. Run the page's tests on WebGPU, or build with both GPU paths.`;
}
