// null3d lighting-report: reads the scene's lighting report from the project's page in a headless
// browser, and fails the run for the faults that the engine's lighting check names. The page runs
// in a development build, whose inspector answers the report's call after the scene settles, so no
// renderer and no visible window are needed. The check's modes are the engine's own: 'warn' prints
// the faults and passes, 'error' fails on a fault, and 'off' judges nothing.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { readOptions, readSeconds, UsageError } from './args.js';
import { defaultEnvironment } from './browser.js';
import { failure, pollPage, startRunner, visitPage, within } from './runner.js';
import { counted, shownPath } from './text.js';

/** @import { Environment } from './browser.js' */
/** @import { HoldFailure } from './page.js' */
/** @import { VisitedPage } from './runner.js' */

/** The warning codes that the engine's lighting check raises. */
export const LIGHTING_CODES = /** @type {const} */ (['W1443', 'W1446', 'W1447']);
/** The codes that an allowlist may suppress: a surface that is intentionally unlit. */
const ALLOWED_CODES = new Set(['W1446']);

const OPTIONS = /** @type {const} */ ({
	page: { type: 'string', default: '/' },
	timeout: { type: 'string', default: '60' },
	check: { type: 'string', default: 'error' },
	allow: { type: 'string' },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli lighting-report [options]

Reads the scene's lighting report from the project's page in a headless browser, after the scene
settles, and reports the faults that the engine's lighting check names:
  W1446  a visible mesh that no light path reaches, so it draws black;
  W1443  a mesh whose light map reads a set of texture coordinates that the mesh lacks;
  W1447  a shadow-casting spot or point light that stands within 1 world unit of a large shadow receiver.
It starts the project's own Vite dev server in the current folder, so the page must start the
engine as it loads, with no click.

--check takes the modes that the engine's lightingCheck option takes: 'error' fails the run for a
fault, 'warn' prints the faults and passes, and 'off' judges nothing. It is 'error' by default,
so CI fails on a fault.

--allow names a JSON file that lists the surfaces that are intentionally unlit, so W1446 does not
fail them. It holds { "meshes": ["Name", ...] }, and each name is the name that the report gives
the mesh. It suppresses nothing else: W1443 and W1447 stay faults, because a missing light map's
coordinates and a shadow light too close to geometry are not a choice.

Options:
  --page <path>        The page to open, from the server's root (/)
  --timeout <seconds>  How long the page may take to settle and give its report (60)
  --check <mode>       error, warn or off: what a fault does (error)
  --allow <file.json>  The meshes that are intentionally unlit, which W1446 does not fail
  --report <file.json> Also write the report as a JSON file`;

/**
 * @typedef {object} AllowFile
 * @property {Set<string>} meshes The mesh names that are intentionally unlit.
 */

/**
 * Reads the allowlist, or throws a UsageError that names the fault.
 *
 * @param {string} file
 * @returns {AllowFile}
 */
export function readAllowList(file) {
	let text;
	try {
		text = readFileSync(file, 'utf8');
	} catch (error) {
		throw new UsageError(
			`--allow ${shownPath(file)} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new UsageError(`--allow ${shownPath(file)} is not JSON`);
	}
	const list = Array.isArray(value) ? value : value?.meshes;
	if (!Array.isArray(list) || !list.every((name) => typeof name === 'string'))
		throw new UsageError(`--allow ${shownPath(file)} holds no list of mesh names`);
	return { meshes: new Set(list) };
}

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 */
export function parseLightingReportArgs(args) {
	const values = readOptions(args, OPTIONS);
	const mode = values.check;
	if (mode !== 'warn' && mode !== 'error' && mode !== 'off')
		throw new UsageError(`--check takes warn, error or off, not "${mode}"`);
	if (values.report !== undefined && !/\.json$/i.test(values.report))
		throw new UsageError(`--report must name a .json file, not "${values.report}"`);
	return {
		page: values.page,
		timeoutMs: readSeconds('--timeout', values.timeout) * 1000,
		check: /** @type {'warn' | 'error' | 'off'} */ (mode),
		...(values.allow !== undefined && { allow: resolve(values.allow) }),
		...(values.report !== undefined && { report: resolve(values.report) }),
		help: values.help,
	};
}

/**
 * Opens the page and reads the scene's lighting report once it settles.
 *
 * @param {import('playwright-core').Page} page
 * @param {readonly string[]} errors The page's errors so far.
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<{ ok: true, report: any } | HoldFailure>}
 */
export async function visitLighting(page, errors, url, timeoutMs) {
	const seconds = timeoutMs / 1000;
	const started = await pollPage(page, url, timeoutMs, async (overdue) => {
		const found = await page.evaluate(() => '__null3dInspector' in globalThis).catch(() => false);
		if (found) return true;
		if (overdue)
			return failure(
				errors.length > 0
					? `the page failed before it started the engine: ${errors[0]}`
					: `the page did not start the engine within ${seconds} s. lighting-report needs a page that starts the engine as it loads, with no click`,
			);
		return undefined;
	});
	if (started !== true) return started;
	const answer = await within(
		page.evaluate(async () => {
			const inspector = /** @type {any} */ (globalThis).__null3dInspector;
			await inspector.engine.settled.catch(() => {});
			return await inspector.inspect('lighting');
		}),
		timeoutMs,
		`the scene did not settle and give its lighting report within ${seconds} s`,
	);
	if (answer && typeof answer === 'object' && 'ok' in answer && answer.ok === false) return answer;
	return { ok: true, report: answer };
}

/**
 * A warning of the scene's lighting report.
 *
 * @typedef {object} SceneWarning
 * @property {unknown} [code]
 * @property {unknown} [message]
 */

/**
 * A mesh of the scene's lighting report.
 *
 * @typedef {object} SceneMesh
 * @property {string} [name] The name that the report gives the mesh.
 * @property {boolean} [visible]
 * @property {string[]} [paths] The light paths that reach it.
 */

/**
 * The parts of the scene's lighting report that this command reads.
 *
 * @typedef {object} SceneLightingReport
 * @property {SceneWarning[]} [warnings]
 * @property {SceneMesh[]} [meshes]
 * @property {{ on: boolean, intensity: number }} [environment]
 * @property {{ on: boolean, intensity: number, environmentWeight: number }} [probeGrid]
 * @property {number} [reflectionProbes]
 * @property {unknown[]} [materials]
 */

/**
 * A warning split into its code and message.
 *
 * @param {SceneWarning} warning
 */
const codeOf = (warning) =>
	typeof warning.code === 'string' ? warning.code : String(warning.code ?? '');
/** @param {SceneWarning} warning */
const messageOf = (warning) =>
	typeof warning.message === 'string' ? warning.message : String(warning.message ?? '');

/**
 * The report that the command makes from the scene's lighting report.
 *
 * @param {SceneLightingReport} scene
 * @param {{ check: 'warn' | 'error' | 'off', allow: AllowFile }} options
 */
export function judgeLighting(scene, { check, allow }) {
	// The engine's lighting check raises exactly these codes, so the filter matches it.
	const warnings = (Array.isArray(scene?.warnings) ? scene.warnings : [])
		.map((warning) => ({ code: codeOf(warning), message: messageOf(warning) }))
		.filter((warning) => /** @type {readonly string[]} */ (LIGHTING_CODES).includes(warning.code));
	const meshes = Array.isArray(scene?.meshes) ? scene.meshes : [];
	const visible = meshes.filter((mesh) => mesh?.visible === true);
	// A mesh is genuinely black when its own entry says no light path reaches it. The allowlist
	// names mesh names only, so a material name can never excuse a black mesh.
	const blackMeshes = new Set(
		visible
			.filter((mesh) => Array.isArray(mesh?.paths) && mesh.paths.length === 0)
			.map((mesh) => mesh?.name)
			.filter((name) => typeof name === 'string'),
	);
	/** @param {string} message @param {string} name */
	const namesMesh = (message, name) =>
		message.includes(`the mesh "${name}"`) ||
		message.includes(`the mesh ${name}`) ||
		// An instance batch's part name begins its message, without the "the mesh" lead.
		message.startsWith(`${name} with the material`);
	const suppressed = [];
	const faults = [];
	for (const warning of warnings) {
		const allowed =
			ALLOWED_CODES.has(warning.code) &&
			[...allow.meshes].some((name) => blackMeshes.has(name) && namesMesh(warning.message, name));
		if (allowed) suppressed.push(warning);
		else faults.push(warning);
	}
	const black = warnings.filter((warning) => warning.code === 'W1446').length;
	return {
		check,
		environment: scene?.environment ?? { on: false, intensity: 0 },
		reflectionProbes: scene?.reflectionProbes ?? 0,
		probeGrid: scene?.probeGrid ?? { on: false, intensity: 0, environmentWeight: 0 },
		materials: Array.isArray(scene?.materials) ? scene.materials.length : 0,
		meshes: { total: meshes.length, visible, black },
		warnings,
		suppressed,
		faults,
		pass: check !== 'error' || faults.length === 0,
	};
}

/**
 * The printed lines of the report.
 *
 * @param {ReturnType<typeof judgeLighting>} report
 * @returns {string[]}
 */
export function lightingReportLines(report) {
	/** @param {number} value */
	const intensity = (value) => `${Number((value ?? 0).toPrecision(3))}`;
	const lines = [
		`environment ${report.environment.on ? `on at ${intensity(report.environment.intensity)}` : 'off'}, ${counted(report.reflectionProbes, 'reflection probe')}, probe grid ${report.probeGrid.on ? `on at ${intensity(report.probeGrid.intensity)}` : 'off'}; ${counted(report.meshes.total, 'mesh', 'meshes')}, ${report.meshes.visible.length} visible, ${report.meshes.black} with no light path; ${counted(report.materials, 'material')}`,
	];
	// Under 'off' the check judges nothing, so it prints no fault and no allowed line.
	if (report.check !== 'off') {
		for (const code of LIGHTING_CODES) {
			const held = report.faults.filter((warning) => warning.code === code);
			if (held.length === 0) continue;
			for (const warning of held) lines.push(`  fault ${warning.code}: ${warning.message}`);
		}
		for (const warning of report.suppressed)
			lines.push(`  allowed as intentionally unlit, ${warning.code}: ${warning.message}`);
	}
	if (report.check === 'off') lines.push('check: off, so no fault fails the run');
	else
		lines.push(
			report.pass
				? `passes: no ${report.check === 'warn' ? 'unallowed ' : ''}fault under --check ${report.check}`
				: `fails: ${counted(report.faults.length, 'lighting fault')} under --check error`,
		);
	return lines;
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const parsed = parseLightingReportArgs(args);
	if (parsed.help) {
		console.log(HELP);
		return 0;
	}
	const allow = parsed.allow === undefined ? { meshes: new Set() } : readAllowList(parsed.allow);
	/** @type {Environment} */
	const environment = defaultEnvironment();
	let runner;
	try {
		runner = await startRunner({ environment });
	} catch (error) {
		console.error(
			`lighting-report could not start the project: ${error instanceof Error ? error.message : String(error)}`,
		);
		return 1;
	}
	let visited;
	try {
		visited = await visitPage(
			runner,
			{ path: parsed.page, size: [1280, 720], timeoutMs: parsed.timeoutMs },
			visitLighting,
		);
	} finally {
		await runner.close();
	}
	if (!visited.result.ok) {
		const page = parsed.page === '/' ? 'the page' : shownPath(basename(parsed.page));
		console.error(`${page}: ${visited.result.error}`);
		for (const error of visited.errors) console.error(`  ${error}`);
		return 1;
	}
	const report = judgeLighting(visited.result.report, { check: parsed.check, allow });
	console.log(lightingReportLines(report).join('\n'));
	if (parsed.report) {
		mkdirSync(dirname(parsed.report), { recursive: true });
		writeFileSync(
			parsed.report,
			`${JSON.stringify({ ...report, path: visited.path }, null, '\t')}\n`,
		);
		console.log(`report written to ${shownPath(parsed.report)}`);
	}
	return report.pass ? 0 : 1;
}
