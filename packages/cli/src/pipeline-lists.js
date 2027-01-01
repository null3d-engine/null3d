// The list file of a project's first-frame pipelines: the pipelines that each start's first frame
// built, keyed by the sketch and by the conditions that make a list apply (GPU path, fixed shader
// bits and preset). A build can ship it with the page, so a first visit builds those pipelines ahead
// of their commands. `bunx @null3d/cli shaders record --pipelines <file>` writes it from the pages it
// records. A stale, broken or missing list never stops a scene: unknown entries are skipped and
// missing ones build when their command comes.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';

/**
 * A create command of a pipeline list: an engine template by its number, or a custom one by the
 * content key of its shader and its place in the key's group.
 *
 * @typedef {{ op: number, template: number | { key: string, place: number }, operands: number[] }} PipelineCommand
 */

/**
 * A first frame's pipelines, with the bits of the code on first use that the start's shaders took.
 *
 * @typedef {{ commands: PipelineCommand[], lateCode?: number }} PipelineList
 */

/**
 * A list with the sketch and the start conditions that it applies to.
 *
 * @typedef {{ sketch: string, conditions: string, list: PipelineList }} ShippedList
 */

/** @typedef {{ version: 1, lists: ShippedList[] }} PipelineListFile */

/**
 * How a dev server serves a project: the path that Vite's root is at, and the root's folder where
 * it is known.
 *
 * @typedef {{ base?: string, root?: string }} ServedProject
 */

/** The most commands that a list may hold, as the engine's pipeline list reads them. */
export const PIPELINE_LIST_LIMIT = 512;

const RENDER = 7;
const COMPUTE = 8;
const OPERANDS = { [RENDER]: 8, [COMPUTE]: 1 };

/**
 * The name that a build gives the sketch whose source is at `source`, from the project's root: the
 * start of the path's hash, as the Vite plugin writes it into the page (`manifestRelativeTo`).
 *
 * @param {string} source
 */
export function sketchNameOf(source) {
	return createHash('sha256').update(source).digest('hex').slice(0, 8);
}

/**
 * The name of a recorded sketch. A built page gives the name itself. A dev server's page gives the
 * sketch's address, whose path under `base` is the sketch's source path in the project. Vite serves
 * a file outside its root by its full path, after `/@fs/`. Its name then counts from the root, so
 * without a known `root` it has none.
 *
 * @param {string} sketch
 * @param {ServedProject} [project]
 */
export function recordedSketchName(sketch, { base = '/', root } = {}) {
	if (!URL.canParse(sketch)) return sketch;
	const path = decodeURIComponent(new URL(sketch).pathname);
	const folder = base.endsWith('/') ? base : `${base}/`;
	const inside = path.startsWith(folder) ? path.slice(folder.length) : path.slice(1);
	if (!inside.startsWith('@fs/')) return sketchNameOf(inside);
	const file = inside.slice('@fs'.length);
	if (root === undefined)
		throw new Error(
			`the sketch ${file} is outside the folder that the server serves, so its pipeline list gets no name. Record from the project's own folder without --base, or serve a production build.`,
		);
	return sketchNameOf(relative(root, file).replaceAll('\\', '/'));
}

/**
 * True when `value` is a template place that a list names: a nonempty content key and a whole
 * place from zero.
 *
 * @param {unknown} value
 * @returns {value is { key: string, place: number }}
 */
function isPlace(value) {
	if (typeof value !== 'object' || value === null) return false;
	const place = /** @type {{ key?: unknown, place?: unknown }} */ (value);
	return (
		typeof place.key === 'string' &&
		place.key.length > 0 &&
		Number.isInteger(place.place) &&
		/** @type {number} */ (place.place) >= 0
	);
}

/**
 * True when `value` is a template that a list names: a whole number or a content key and place.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isTemplate(value) {
	return (
		(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff) ||
		isPlace(value)
	);
}

/**
 * True when `value` is a create command that a pipeline list may hold.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isCommand(value) {
	if (typeof value !== 'object' || value === null) return false;
	const command = /** @type {{ op?: unknown, template?: unknown, operands?: unknown }} */ (value);
	const operands = command.operands;
	if (command.op !== RENDER && command.op !== COMPUTE) return false;
	if (!isTemplate(command.template) || !Array.isArray(operands)) return false;
	if (operands.length !== OPERANDS[command.op]) return false;
	return operands.every((word) => Number.isInteger(word) && word >= 0 && word <= 0xffffffff);
}

/**
 * True when `value` is a pipeline list: up to the limit of whole create commands, and the bits of
 * the code on first use that the start's shaders took.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPipelineList(value) {
	if (typeof value !== 'object' || value === null) return false;
	const list = /** @type {{ commands?: unknown, lateCode?: unknown }} */ (value);
	if (!Array.isArray(list.commands) || list.commands.length > PIPELINE_LIST_LIMIT) return false;
	const lateCode = list.lateCode;
	if (
		lateCode !== undefined &&
		!(
			typeof lateCode === 'number' &&
			Number.isInteger(lateCode) &&
			lateCode >= 0 &&
			lateCode <= 0xff
		)
	)
		return false;
	return list.commands.every(isCommand);
}

/**
 * The pipeline list file whose text is `text`, or throws with its file's name and the reason.
 *
 * @param {string} text
 * @param {string} file
 * @returns {PipelineListFile}
 */
export function parsePipelineListFile(text, file) {
	let value;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new Error(
			`${file} is not a JSON file: ${error instanceof Error ? error.message : error}`,
		);
	}
	const root = /** @type {{ version?: unknown, lists?: unknown }} */ (value);
	if (root?.version !== 1 || !Array.isArray(root.lists))
		throw new Error(
			`${file} is not a pipeline list file: it needs "version": 1 and a "lists" array.`,
		);
	const lists = root.lists.map((entry, index) => {
		const item = /** @type {{ sketch?: unknown, conditions?: unknown, list?: unknown }} */ (entry);
		if (
			typeof item?.sketch !== 'string' ||
			typeof item.conditions !== 'string' ||
			!isPipelineList(item.list)
		)
			throw new Error(
				`${file} list ${index + 1} is not a pipeline list with its sketch and conditions.`,
			);
		return {
			sketch: item.sketch,
			conditions: item.conditions,
			list: /** @type {PipelineList} */ (item.list),
		};
	});
	return { version: /** @type {const} */ (1), lists };
}

/**
 * The pipeline list file at `file`, or an empty file when none exists yet. A broken file throws, so
 * a recording never writes over one that it cannot read.
 *
 * @param {string} file
 * @returns {PipelineListFile}
 */
export function readPipelineListFile(file) {
	return existsSync(file)
		? parsePipelineListFile(readFileSync(file, 'utf8'), file)
		: { version: /** @type {const} */ (1), lists: [] };
}

/**
 * The key of a command, which keeps equal commands once when lists are joined.
 *
 * @param {PipelineCommand} command
 */
function commandKey(command) {
	const name =
		typeof command.template === 'number'
			? `${command.template}`
			: `k:${command.template.key}:${command.template.place}`;
	return `${command.op}|${name}|${command.operands.join(',')}`;
}

/**
 * Joins a recorded list into the entry of `file` for its sketch and conditions, adding every command
 * that the entry lacks. Gives how many commands were new. A list past the limit keeps the first
 * commands.
 *
 * @param {PipelineListFile} file
 * @param {ShippedList} recorded
 * @returns {number}
 */
export function addPipelineListEntry(file, { sketch, conditions, list }) {
	let entry = file.lists.find((item) => item.sketch === sketch && item.conditions === conditions);
	if (!entry) {
		entry = { sketch, conditions, list: { commands: [] } };
		file.lists.push(entry);
	}
	const known = new Set(entry.list.commands.map(commandKey));
	let added = 0;
	for (const command of list.commands) {
		const key = commandKey(command);
		if (known.has(key)) continue;
		if (entry.list.commands.length >= PIPELINE_LIST_LIMIT) break;
		known.add(key);
		entry.list.commands.push(command);
		added++;
	}
	// The bits of code on first use that the start asked for. Two starts of one sketch and its
	// conditions may ask for different bits, and the list holds every bit that either asked for.
	if (list.lateCode !== undefined && list.lateCode > 0)
		entry.list.lateCode = (entry.list.lateCode ?? 0) | list.lateCode;
	return added;
}

/**
 * Writes the pipeline list file's text: the version, then each list with its sketch and conditions, the
 * list's commands on one line.
 *
 * @param {PipelineListFile} file
 */
export function pipelineListText(file) {
	const lines = file.lists.map(
		(entry) =>
			`    {\n      "sketch": ${JSON.stringify(entry.sketch)},\n      "conditions": ${JSON.stringify(entry.conditions)},\n      "list": ${JSON.stringify(entry.list)}\n    }`,
	);
	return `{\n  "version": 1,\n  "lists": [${lines.length > 0 ? `\n${lines.join(',\n')}\n  ` : ''}]\n}\n`;
}

/**
 * Writes the recorded pipeline lists to `file`. Each entry joins the lists that the file holds for
 * its sketch and conditions, unless `replace` writes the recorded lists alone. Gives the lists, the commands
 * and how many commands were new.
 *
 * @param {string} file
 * @param {readonly ShippedList[]} entries
 * @param {{ replace?: boolean }} [options]
 * @returns {{ lists: number, commands: number, added: number }}
 */
export function writePipelineLists(file, entries, { replace = false } = {}) {
	/** @type {PipelineListFile} */
	const out = replace ? { version: 1, lists: [] } : readPipelineListFile(file);
	let added = 0;
	for (const entry of entries) added += addPipelineListEntry(out, entry);
	writeFileSync(file, pipelineListText(out));
	return {
		lists: out.lists.length,
		commands: out.lists.reduce((sum, entry) => sum + entry.list.commands.length, 0),
		added,
	};
}

/**
 * The pipeline list that the page published with its words, or undefined when it published none.
 * The list holds the sketch's name, the start conditions and the first frame's pipeline list.
 *
 * @param {{ evaluate(fn: () => unknown): Promise<unknown> }} page
 * @param {ServedProject} [project]
 * @returns {Promise<ShippedList | undefined>}
 */
export async function recordedPipelineList(page, project) {
	const found = await page.evaluate(() => {
		const global = /** @type {{ __null3dPipelineList?: unknown }} */ (globalThis);
		return global.__null3dPipelineList ?? null;
	});
	if (typeof found !== 'object' || found === null) return undefined;
	const entry = /** @type {{ sketch?: unknown, conditions?: unknown, list?: unknown }} */ (found);
	if (
		typeof entry.sketch !== 'string' ||
		typeof entry.conditions !== 'string' ||
		!isPipelineList(entry.list)
	)
		return undefined;
	return {
		sketch: recordedSketchName(entry.sketch, project),
		conditions: entry.conditions,
		list: /** @type {PipelineList} */ (entry.list),
	};
}
