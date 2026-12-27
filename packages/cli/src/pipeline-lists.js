// The list file of a project's first-frame pipelines: the pipelines that each start's first frame
// built, keyed by the conditions that make a list apply (GPU path, fixed shader bits, preset and
// canvas format). A build can ship it with the page, so a first visit builds those pipelines ahead
// of their commands. `bunx @null3d/cli shaders record --pipelines <file>` writes it from the pages it
// records. A stale, broken or missing list never stops a scene: unknown entries are skipped and
// missing ones build as today.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** The most commands that a list may hold, as the engine's pipeline list reads them. */
export const PIPELINE_LIST_LIMIT = 512;

const RENDER = 7;
const COMPUTE = 8;
const OPERANDS = { [RENDER]: 8, [COMPUTE]: 1 };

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
 * True when `value` is a pipeline list: up to the limit of whole create commands, and the soft-sun
 * mark when the start's sun drew soft edges.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPipelineList(value) {
	if (typeof value !== 'object' || value === null) return false;
	const list = /** @type {{ commands?: unknown, softSun?: unknown }} */ (value);
	if (!Array.isArray(list.commands) || list.commands.length > PIPELINE_LIST_LIMIT) return false;
	if (list.softSun !== undefined && list.softSun !== true) return false;
	return list.commands.every(isCommand);
}

/**
 * The pipeline list file whose text is `text`, or throws with its file's name and the reason.
 *
 * @param {string} text
 * @param {string} file
 * @returns {{ version: 1, lists: { conditions: string, list: { commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true } }[] }}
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
		const item = /** @type {{ conditions?: unknown, list?: unknown }} */ (entry);
		if (typeof item?.conditions !== 'string' || !isPipelineList(item.list))
			throw new Error(`${file} list ${index + 1} is not a pipeline list with its conditions.`);
		return {
			conditions: item.conditions,
			list: /** @type {{ commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true }} */ (
				item.list
			),
		};
	});
	return { version: /** @type {const} */ (1), lists };
}

/**
 * The pipeline list file at `file`, or an empty file when none exists yet. A broken file throws, so
 * a recording never writes over one that it cannot read.
 *
 * @param {string} file
 * @returns {{ version: 1, lists: { conditions: string, list: { commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true } }[] }}
 */
export function readPipelineListFile(file) {
	return existsSync(file)
		? parsePipelineListFile(readFileSync(file, 'utf8'), file)
		: { version: /** @type {const} */ (1), lists: [] };
}

/**
 * The key of a command, which keeps equal commands once when lists are joined.
 *
 * @param {{ op: number, template: number | { key: string, place: number }, operands: number[] }} command
 */
function commandKey(command) {
	const name =
		typeof command.template === 'number'
			? `${command.template}`
			: `k:${command.template.key}:${command.template.place}`;
	return `${command.op}|${name}|${command.operands.join(',')}`;
}

/**
 * Joins `list` into the entry of `file` with `conditions`, adding every command that the entry
 * lacks. Gives how many commands were new. A list past the limit keeps the first commands.
 *
 * @param {{ version: 1, lists: { conditions: string, list: { commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true } }[] }} file
 * @param {string} conditions
 * @param {{ commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true }} list
 * @returns {number}
 */
export function addPipelineListEntry(file, conditions, list) {
	let entry = file.lists.find((item) => item.conditions === conditions);
	if (!entry) {
		entry = { conditions, list: { commands: [] } };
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
	if (list.softSun === true) entry.list.softSun = true;
	return added;
}

/**
 * Writes the pipeline list file's text: the version, then each list with its conditions, the list's
 * commands on one line.
 *
 * @param {{ version: 1, lists: { conditions: string, list: { commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true } }[] }} file
 */
export function pipelineListText(file) {
	const lines = file.lists.map(
		(entry) =>
			`    {\n      "conditions": ${JSON.stringify(entry.conditions)},\n      "list": ${JSON.stringify(entry.list)}\n    }`,
	);
	return `{\n  "version": 1,\n  "lists": [${lines.length > 0 ? `\n${lines.join(',\n')}\n  ` : ''}]\n}\n`;
}

/**
 * Writes the recorded pipeline lists to `file`. Each entry joins the lists that the file holds for
 * its conditions, unless `replace` writes the recorded lists alone. Gives the lists, the commands
 * and how many commands were new.
 *
 * @param {string} file
 * @param {readonly { conditions: string, list: { commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true } }[]} entries
 * @param {{ replace?: boolean }} [options]
 * @returns {{ lists: number, commands: number, added: number }}
 */
export function writePipelineLists(file, entries, { replace = false } = {}) {
	const out = replace
		? {
				version: /** @type {const} */ (1),
				lists:
					/** @type {{ conditions: string, list: { commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true } }[]} */ ([]),
			}
		: readPipelineListFile(file);
	let added = 0;
	for (const { conditions, list } of entries) added += addPipelineListEntry(out, conditions, list);
	writeFileSync(file, pipelineListText(out));
	return {
		lists: out.lists.length,
		commands: out.lists.reduce((sum, entry) => sum + entry.list.commands.length, 0),
		added,
	};
}

/**
 * The pipeline list that the page published with its words, or undefined when it published none.
 * The list holds the sketch, the start conditions and the first frame's pipeline list.
 *
 * @param {{ evaluate(fn: () => unknown): Promise<unknown> }} page
 * @returns {Promise<{ sketch: string, conditions: string, list: { commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true } } | undefined>}
 */
export async function recordedPipelineList(page) {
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
		sketch: entry.sketch,
		conditions: entry.conditions,
		list: /** @type {{ commands: { op: number, template: number | { key: string, place: number }, operands: number[] }[], softSun?: true }} */ (
			entry.list
		),
	};
}
