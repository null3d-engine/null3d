// Pipelines that a start builds before the commands that create them arrive. The page keeps the list
// of the pipelines that the first frame of its sketch's last start built (`page/pipeline-store.ts`).
// The next start hands that list to the thread that draws, which starts each build as soon as the
// build's shader is there, while the core downloads and the setup runs. Without it, the first
// build starts only when the setup's first frame reaches the thread that draws. The first frame's
// commands then take the builds that match them. Equal operands make an equal pipeline, and a custom
// template's content key and place name it from start to start, so a list from another start of the
// sketch only builds pipelines that no command takes. A listed entry that names no template this
// start has is skipped, and a missing entry builds when its command comes.

import { OP_CREATE_COMPUTE_PIPELINE, OP_CREATE_RENDER_PIPELINE } from '../generated/gpu';

/**
 * The operands that follow a create command's id: a render pipeline's template, permutation,
 * color and depth formats, sample count, state flags, vertex format, and depth bias and slope; a
 * compute pipeline's template and permutation.
 */
export function operandsAfterId(op: number): number {
	return op === OP_CREATE_RENDER_PIPELINE ? 9 : 2;
}

/** The most pipelines that a list holds. A scene's first frame builds well under a hundred. */
export const PIPELINE_LIST_LIMIT = 512;

/** A custom template as a pipeline list names it: its shader's content key and its place in the group. */
export interface ListedTemplatePlace {
	/** The content key of the compiled shader that made the template. */
	readonly key: string;
	/** The template's place in the templates that its content key owns, from 0. */
	readonly place: number;
}

/**
 * A template as a pipeline list names it: an engine template's number, or a custom template's
 * content key and place. A number follows the order in which custom materials finish loading, so
 * only engine templates are safe to name by number from start to start.
 */
export type ListedTemplate = number | ListedTemplatePlace;

/** One create command of a pipeline list: its op, its template, and the operands after the template. */
export interface ListedCommand {
	readonly op: number;
	readonly template: ListedTemplate;
	readonly operands: readonly number[];
}

/** The pipelines that a start's first frame built, as the next start builds them ahead. */
export interface PipelineList {
	readonly commands: readonly ListedCommand[];
	/**
	 * The bits of the code on first use that the start's shaders took, as `LateCode.asked` gives
	 * them, or undefined for none. They change the shaders that its lit pipelines build.
	 */
	readonly lateCode?: number;
}

/** True when `value` is a listed template place: a nonempty key and a whole place from 0. */
export function isListedTemplatePlace(value: unknown): value is ListedTemplatePlace {
	if (typeof value !== 'object' || value === null) return false;
	const place = value as Partial<ListedTemplatePlace>;
	return (
		typeof place.key === 'string' &&
		place.key.length > 0 &&
		Number.isInteger(place.place) &&
		(place.place as number) >= 0
	);
}

/** True when `value` is a template that a pipeline list names. */
export function isListedTemplate(value: unknown): value is ListedTemplate {
	return (
		(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff) ||
		isListedTemplatePlace(value)
	);
}

/** True when `value` is a pipeline command that a thread wrote or a file holds. */
export function isListedCommand(value: unknown): value is ListedCommand {
	if (typeof value !== 'object' || value === null) return false;
	const command = value as Partial<ListedCommand>;
	const { op, template, operands } = command;
	if (op !== OP_CREATE_RENDER_PIPELINE && op !== OP_CREATE_COMPUTE_PIPELINE) return false;
	if (!isListedTemplate(template) || !Array.isArray(operands)) return false;
	if (operands.length !== operandsAfterId(op) - 1) return false;
	return operands.every((word) => Number.isInteger(word) && word >= 0 && word <= 0xffffffff);
}

/** True when `value` is a pipeline list: whole create commands, up to the limit, and the late-code bits. */
export function isPipelineList(value: unknown): value is PipelineList {
	if (typeof value !== 'object' || value === null) return false;
	const list = value as Partial<PipelineList>;
	if (!Array.isArray(list.commands) || list.commands.length > PIPELINE_LIST_LIMIT) return false;
	if (
		list.lateCode !== undefined &&
		!(Number.isInteger(list.lateCode) && list.lateCode >= 0 && list.lateCode <= 0xff)
	)
		return false;
	return list.commands.every(isListedCommand);
}

/** The bits of the code on first use that the shaders of `list`'s start took, or 0 for none. */
export function lateCodeOf(list: PipelineList | undefined): number {
	return list?.lateCode ?? 0;
}

/** The pipelines that a device built up to and including the first frame that it drew. */
export interface ListedPipelines {
	/** How many distinct pipelines it built, the ones past the list's limit too. */
	readonly pipelines: number;
	/** Their create commands as a pipeline list, up to its limit, or undefined for none. */
	readonly list: PipelineList | undefined;
}

/** A create command as the listing holds it, before custom templates take their content keys. */
interface RawCommand {
	readonly op: number;
	readonly template: number;
	readonly operands: readonly number[];
}

/**
 * Names a template in a pipeline list: a custom template's shader content key and place, or a
 * template number for an engine template or one whose shader names no key.
 */
export type TemplateNamer = (template: number) => ListedTemplate | undefined;

/**
 * The create commands of the pipelines that a thread builds up to its first drawn frame, as a
 * pipeline list: each command's op, its template, and the operands after the template. Commands of
 * equal operands, such as an add-on's compute passes of one shader, are listed once, and count once.
 */
export class PipelineListing {
	private words: RawCommand[] | undefined = [];
	private readonly keys = new Set<string>();

	/** True until `take` ends the listing. */
	get active(): boolean {
		return this.words !== undefined;
	}

	/** Lists the command `op` whose operands start with its id at `a`. */
	add(op: number, words: Uint32Array, a: number): void {
		const listed = this.words;
		if (!listed) return;
		const key = keyOf(op, words, a);
		if (this.keys.has(key)) return;
		this.keys.add(key);
		if (this.keys.size > PIPELINE_LIST_LIMIT) return;
		const operands: number[] = [];
		for (let k = 2; k <= operandsAfterId(op); k++) operands.push(words[a + k] as number);
		listed.push({ op, template: words[a + 1] as number, operands });
	}

	/**
	 * Ends the listing and returns what it listed, or undefined after the first call. `lateCode`
	 * holds the bits of the code on first use that the shaders took. `names` gives each command's
	 * template as the list stores it; a command whose template it cannot name costs no build ahead
	 * and is left out.
	 */
	take(lateCode = 0, names?: TemplateNamer): ListedPipelines | undefined {
		const listed = this.words;
		if (!listed) return undefined;
		const pipelines = this.keys.size;
		const commands: ListedCommand[] = [];
		for (const command of listed) {
			let template: ListedTemplate | undefined = command.template;
			if (names) {
				template = names(command.template);
				if (template === undefined) continue;
			}
			commands.push({ op: command.op, template, operands: command.operands });
		}
		this.words = undefined;
		this.keys.clear();
		if (commands.length === 0) return { pipelines, list: undefined };
		return {
			pipelines,
			list: { commands, ...(lateCode > 0 && { lateCode }) },
		};
	}
}

/** A build that started before its command came. */
export interface EarlyBuild<P> {
	/** The pipeline, once it is built. */
	pipeline: P | undefined;
	/** True once the build failed: the command then builds its pipeline itself, and meets the error. */
	failed: boolean;
	readonly done: Promise<P>;
}

/** The build that `done` answers, which notes how it ended. */
export function earlyBuild<P>(done: Promise<P>): EarlyBuild<P> {
	const made: EarlyBuild<P> = { pipeline: undefined, failed: false, done };
	done.then(
		(pipeline) => {
			made.pipeline = pipeline;
		},
		() => {
			made.failed = true;
		},
	);
	return made;
}

/**
 * Starts a listed pipeline's build from the command's operands, with a zero id first: the build,
 * or undefined while its shader has not arrived, or null when it does not build ahead.
 */
export type EarlyStarter<P> = (op: number, operands: Uint32Array) => Promise<P> | undefined | null;

/** Gives the template number that a custom template name refers to this start, or undefined until it arrives. */
export type TemplateResolver = (name: ListedTemplatePlace) => number | undefined;

/** How often the builds that wait for their shaders look again, in ms. */
const WAIT_MS = 25;

/** Each command's key from its op, its numeric template and its operands after the template. */
export function keyOf(op: number, words: Uint32Array, a: number): string {
	let key = `${op} ${words[a + 1] as number}`;
	const operands = operandsAfterId(op);
	for (let k = 2; k <= operands; k++) key += ` ${words[a + k] as number}`;
	return key;
}

/** The key of a command from its op, its numeric template and its operands after the template. */
function commandKey(op: number, template: number, operands: ArrayLike<number>): string {
	let key = `${op} ${template}`;
	for (let k = 0; k < operands.length; k++) key += ` ${operands[k] as number}`;
	return key;
}

/** A listed command whose build waits for its shader or for its template to arrive. */
interface Waiting {
	readonly op: number;
	readonly template: ListedTemplate;
	readonly operands: Uint32Array;
}

/** The list name of a command, for keeping equal commands of a list once. */
function listedName(op: number, template: ListedTemplate, operands: ArrayLike<number>): string {
	const named =
		typeof template === 'number' ? String(template) : `key:${template.key}:${template.place}`;
	let key = `${op} ${named}`;
	for (let k = 0; k < operands.length; k++) key += ` ${operands[k] as number}`;
	return key;
}

/**
 * The builds of a pipeline list. Each starts as soon as `start` can build it, and the commands that
 * create the same pipelines take them. `stop` drops the builds that no command took, once the first
 * frame has drawn.
 */
export class EarlyBuilds<P> {
	/** The listed commands whose builds wait for their shaders or templates, as operands after the template. */
	private waiting: Waiting[] = [];
	private readonly started = new Map<string, EarlyBuild<P>>();
	/** The keys of commands that came before their listed build started, which then never starts. */
	private readonly claimed = new Set<string>();
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		list: PipelineList,
		private readonly start: EarlyStarter<P>,
		private readonly resolve?: TemplateResolver,
	) {
		const names = new Set<string>();
		for (const command of list.commands) {
			const { op, template, operands } = command;
			const name = listedName(op, template, operands);
			// A list from a start that listed equal commands apart builds each pipeline once.
			if (names.has(name)) continue;
			names.add(name);
			this.waiting.push({ op, template, operands: Uint32Array.from(operands) });
		}
		this.look();
	}

	/** How many listed builds started so far. */
	get startedCount(): number {
		return this.started.size;
	}

	/**
	 * Starts each waiting build whose shader has arrived, and looks again a little later while any
	 * still waits. A command that cannot build here leaves the list, and its own build reports why.
	 */
	private look(): void {
		this.timer = undefined;
		const still: Waiting[] = [];
		for (const waiting of this.waiting) {
			const { op, template, operands } = waiting;
			let numeric: number | undefined;
			if (typeof template === 'number') numeric = template;
			else
				try {
					numeric = this.resolve?.(template);
				} catch {
					numeric = undefined;
				}
			if (numeric === undefined) {
				still.push(waiting);
				continue;
			}
			const key = commandKey(op, numeric, operands);
			if (this.claimed.has(key) || this.started.has(key)) continue;
			const command = new Uint32Array(operands.length + 2);
			command[1] = numeric;
			command.set(operands, 2);
			let build: Promise<P> | undefined | null = null;
			try {
				build = this.start(op, command);
			} catch {
				build = null;
			}
			if (build === undefined) {
				still.push(waiting);
				continue;
			}
			if (!build) continue;
			this.started.set(key, earlyBuild(build));
		}
		this.waiting = still;
		if (still.length > 0) this.timer = setTimeout(() => this.look(), WAIT_MS);
	}

	/**
	 * The build that matches the command `op` whose operands start with its id at `a`, which leaves
	 * the list, or undefined when none started or the one that started failed. A listed build that
	 * has not started by then never does, as the command builds the pipeline itself.
	 */
	take(op: number, words: Uint32Array, a: number): EarlyBuild<P> | undefined {
		const key = keyOf(op, words, a);
		const made = this.started.get(key);
		if (!made) {
			this.claimed.add(key);
			return undefined;
		}
		this.started.delete(key);
		return made.failed ? undefined : made;
	}

	/** Stops the waiting builds and forgets the started ones that no command took. */
	stop(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
		this.waiting = [];
		this.started.clear();
		this.claimed.clear();
	}
}
