// null3d assets uv-audit: measures one set of a model's texture coordinates, mesh by mesh, as a
// light map reads them: their bounds, the triangles past 0 to 1, the triangles that have no area,
// the triangles that lie over another triangle of the same mesh, and the area that they cover.
// With --page it measures every model of a page against the page's other charts. The command prints
// the report, and writes the repaired model and the JSON when asked. Nothing else is written.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { readArguments, UsageError } from '../args.js';
import { counted, shownPath, whole } from '../text.js';
import { glTFIO, readModelToInspect } from './pipeline.js';
import { auditUvs } from './uv-overlap.js';
import { auditPage, repairOverlaps } from './uv-page.js';

/** @import { Document } from '@gltf-transform/core' */
/** @import { UvAuditReport } from './uv-page.js' */

const OPTIONS = /** @type {const} */ ({
	set: { type: 'string', default: '1' },
	strict: { type: 'boolean', default: false },
	report: { type: 'string' },
	page: { type: 'boolean', default: false },
	'page-size': { type: 'string', default: '2048' },
	'direction-size': { type: 'string', default: '0' },
	margin: { type: 'string', default: '4' },
	'max-pairs': { type: 'string', default: '50' },
	repair: { type: 'boolean', default: false },
	out: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets uv-audit <model.glb|model.gltf>... [options]

Measures one set of a model's texture coordinates, mesh by mesh, as a light map reads them: as the
file stores them, with no texture transform. For each mesh it gives the set's bounds, the
triangles with a corner outside 0 to 1, the triangles whose coordinates have no area, the
triangles that overlap another triangle, the share of corners that lie inside one, and the area
that the triangles cover. A fault is localised: the report gives the indices of the collapsed and
outside triangles, and each overlapping pair's indices, the shared area and its texel bounds.

A triangle has no area when the cross product of its edges is at most 1e-5 of its longest edge,
squared: the engine's light map check, on the values as the file stores them. A triangle overlaps
another by a shared area above a billionth of the unit square. Points and lines are left out. A
crossing pair whose shared sliver is thinner than the inside margin, about one step of a 16-bit
set, is not found, so give such charts a wider gutter.

Give the command once for each model on a page, or add --page for a model whose meshes share one.
It then checks the whole page: the pairs whose triangles lie in different meshes or models, the
meshes that two nodes draw at one place, which collide by construction, and the least gap between
charts. The gap is measured in texels at --page-size, and a gap below --margin is a fault. So a
bake's margin of four texels at 2048 lies at two texels when the page ships at 1024.

Options:
  --set <0|1>            The set of texture coordinates: 1, the set that a bake usually gives
                         its light map, or 0 (1)
  --strict               Exit with 1 when a triangle has no area, overlaps, or, for set 1, lies
                         outside 0 to 1, when the page has a cross-mesh overlap or a stacked
                         copy, or when a chart's gap is below --margin
  --page                 Check one model's meshes as one shared page, not each alone
  --page-size <texels>   The shipped radiance page's size on each side, for the margin and the
                         texel bounds (2048)
  --direction-size <texels>  The shipped direction page's size, when it differs, such as 1024
                         for a 2048 radiance page (0, the radiance size). The margin is judged at
                         the coarser of the two, because a gap that clears at 2048 can share a
                         texel at 1024
  --margin <texels>      The least gap between charts at the coarser shipped size, in texels (4)
  --max-pairs <n>        The most pairs or indices that the report lists for each mesh (50)
  --repair               Nudge one triangle of each overlapping pair in a mesh, up to
                         --max-pairs pairs for each mesh, and write the repaired model. It
                         needs --out, and one model
  --out <file.glb>       The repaired model's file
  --report <file.json>   Also write the report as a JSON file`;

/**
 * @typedef {object} UvAuditArgs
 * @property {string[]} inputs The model files, one for each model on the page.
 * @property {0 | 1} set
 * @property {boolean} strict
 * @property {boolean} page True to check one model's meshes as one shared page.
 * @property {number} pageSize The shipped radiance page's size on each side, in texels.
 * @property {number} directionSize The shipped direction page's size, or 0 for the radiance's.
 * @property {number} margin The least gap between charts, in texels at the coarser shipped size.
 * @property {number} maxPairs The most pairs or indices that the report lists for each mesh.
 * @property {boolean} repair True to nudge overlapping triangles.
 * @property {string} [out] The repaired model's file.
 * @property {string} [report]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {UvAuditArgs}
 */
export function parseUvAuditArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help)
		return {
			inputs: [],
			set: 1,
			strict: false,
			page: false,
			pageSize: 2048,
			directionSize: 0,
			margin: 4,
			maxPairs: 50,
			repair: false,
			help: true,
		};
	if (positionals.length < 1)
		throw new UsageError(`it takes one model file, not ${counted(positionals.length, 'argument')}`);
	const inputs = positionals.map((positional) => resolve(/** @type {string} */ (positional)));
	for (const input of inputs) {
		const ext = extname(input).toLowerCase();
		if (ext !== '.glb' && ext !== '.gltf')
			throw new UsageError(
				`it reads .glb and .gltf models, not "${basename(input)}". Run bunx @null3d/cli assets convert first`,
			);
	}
	if (values.set !== '0' && values.set !== '1')
		throw new UsageError(`--set takes 0 or 1, not "${values.set}"`);
	if (values.report !== undefined && !/\.json$/i.test(values.report))
		throw new UsageError(`--report must name a .json file, not "${values.report}"`);
	const wholeNumber = (/** @type {string} */ text, /** @type {string} */ name) => {
		const value = Number(text);
		if (text.trim() === '' || !Number.isSafeInteger(value) || value < 0)
			throw new UsageError(`${name} takes a whole number of 0 or more, not "${text}"`);
		return value;
	};
	const pageSize = wholeNumber(values['page-size'], '--page-size');
	if (pageSize < 1)
		throw new UsageError(
			`--page-size takes a whole number of 1 or more, not "${values['page-size']}"`,
		);
	const directionSize = wholeNumber(values['direction-size'], '--direction-size');
	const margin = Number(values.margin);
	if (values.margin.trim() === '' || !Number.isFinite(margin) || margin < 0)
		throw new UsageError(`--margin takes a number of texels of 0 or more, not "${values.margin}"`);
	const out = values.out === undefined ? undefined : resolve(values.out);
	if (values.repair && out === undefined)
		throw new UsageError('--repair needs --out, the file that the repaired model takes');
	if (!values.repair && out !== undefined)
		throw new UsageError('--out needs --repair, which writes the repaired model');
	if (values.repair && inputs.length !== 1)
		throw new UsageError('--repair takes one model, not a page of models');
	return {
		inputs,
		set: values.set === '0' ? 0 : 1,
		strict: values.strict,
		page: values.page,
		pageSize,
		directionSize,
		margin,
		maxPairs: wholeNumber(values['max-pairs'], '--max-pairs'),
		repair: values.repair,
		...(out !== undefined && { out }),
		...(values.report !== undefined && { report: resolve(values.report) }),
		help: false,
	};
}

/** @param {number} part @param {number} whole */
const percent = (part, whole) => `${whole === 0 ? '0.0' : ((100 * part) / whole).toFixed(1)}%`;

/** @param {number} value */
const shown = (value) => String(Number(value.toPrecision(4)));

/** @param {number} n */
const triangleCount = (n) => `${whole(n)} triangle${n === 1 ? '' : 's'}`;

/**
 * The printed lines of the report.
 *
 * @param {UvAuditReport} report
 * @returns {string[]}
 */
export function uvAuditLines(report) {
	const set = `TEXCOORD_${report.set}`;
	const models = 'models' in report ? report.models : [report];
	const totals = { triangles: 0, outside: 0, collapsed: 0, overlapping: 0 };
	for (const model of models) {
		totals.triangles += model.totals.triangles;
		totals.outside += model.totals.outside;
		totals.collapsed += model.totals.collapsed;
		totals.overlapping += model.totals.overlapping;
	}
	/** @param {number[]} values */
	const indices = (values) =>
		values.length === 0
			? ''
			: `: ${values.slice(0, 20).join(', ')}${values.length > 20 ? `, and ${whole(values.length - 20)} more` : ''}`;
	/** @type {string[]} */
	const lines = [];
	/** @param {import('./uv-overlap.js').UvMesh} mesh */
	const meshLines = (mesh) => {
		// The nodes that draw a mesh name it when their names differ from the mesh's.
		const nodes = mesh.nodes.every((node) => node === mesh.name)
			? ''
			: ` (${mesh.nodes.slice(0, 3).join(', ')}${mesh.nodes.length > 3 ? ', ...' : ''})`;
		const density =
			mesh.triangles === 0 ? 0 : (mesh.area * report.pageSize * report.pageSize) / mesh.triangles;
		lines.push(
			`  ${mesh.name}${nodes}: ${triangleCount(mesh.triangles)}, u ${shown(mesh.bounds.min[0])} to ${shown(mesh.bounds.max[0])}, v ${shown(mesh.bounds.min[1])} to ${shown(mesh.bounds.max[1])}; ${whole(mesh.collapsed)} without area (${percent(mesh.collapsed, mesh.triangles)}); ${whole(mesh.overlapping)} overlapping, ${percent(mesh.cornersInside, mesh.corners)} of corners inside another triangle; ${whole(mesh.outside)} outside 0 to 1; area ${shown(mesh.area)} of the unit square, ${shown(density)} texels for each triangle at ${report.pageSize}`,
		);
		if (mesh.collapsedTriangles.length > 0)
			lines.push(`    without area, by triangle${indices(mesh.collapsedTriangles)}`);
		if (mesh.outsideTriangles.length > 0)
			lines.push(`    outside 0 to 1, by triangle${indices(mesh.outsideTriangles)}`);
		if (mesh.overlapPairs.length > 0) {
			lines.push(
				`    overlapping pairs, worst first: ${mesh.overlapPairs.length} of ${whole(mesh.overlapPairsTotal)}${mesh.overlapPairsCut ? ', and the rest not listed' : ''}${mesh.overlapPairsCapped ? ', and a crowded chart left more uncounted' : ''}`,
			);
			for (const pair of mesh.overlapPairs)
				lines.push(
					`      triangles ${pair.a} and ${pair.b} share ${shown(pair.area * report.pageSize * report.pageSize)} texels over columns ${Math.floor(pair.bounds[0] * report.pageSize)} to ${Math.ceil(pair.bounds[2] * report.pageSize)}, rows ${Math.floor(pair.bounds[1] * report.pageSize)} to ${Math.ceil(pair.bounds[3] * report.pageSize)}`,
				);
		}
		if (mesh.worstMargin !== null)
			lines.push(
				`    worst gap to another chart: ${shown(mesh.worstMargin)} texels at ${report.page.marginSize}`,
			);
	};
	for (const model of models) {
		lines.push(
			`${shownPath(model.model)}: ${set} of ${counted(model.meshes.length, 'mesh', 'meshes')}, ${triangleCount(model.totals.triangles)}: ${whole(model.totals.collapsed)} without area, ${whole(model.totals.overlapping)} overlapping, ${whole(model.totals.outside)} with a corner outside 0 to 1`,
		);
		for (const mesh of model.meshes) meshLines(mesh);
		if (model.missing.length > 0) lines.push(`  without ${set}: ${model.missing.join(', ')}`);
	}
	const page = report.page;
	if (page && (page.modelCount > 1 || page.triangles > 0 || page.stacked.length > 0)) {
		const size =
			page.directionSize > 0
				? `${page.pageSize} radiance, ${page.directionSize} direction`
				: `${page.pageSize}`;
		lines.push(
			`page: ${counted(page.modelCount, 'model')}, ${triangleCount(page.triangles)}; ${size}; margin ${page.margin} texels at the coarser ${page.marginSize}`,
		);
		if (page.crossPairsTotal > 0) {
			lines.push(
				`  cross-mesh or cross-model overlap pairs: ${whole(page.crossPairsTotal)}${page.crossPairsCut ? ', listed worst first' : ''}${page.crossPairsCapped ? ', and a crowded page left more uncounted' : ''}`,
			);
			for (const pair of page.crossPairs)
				lines.push(
					`    ${shownPath(pair.a.model)} ${pair.a.mesh} triangle ${pair.a.triangle} and ${shownPath(pair.b.model)} ${pair.b.mesh} triangle ${pair.b.triangle}: ${shown(pair.sharedTexels)} texels over columns ${pair.texelBounds[0]} to ${pair.texelBounds[2]}, rows ${pair.texelBounds[1]} to ${pair.texelBounds[3]}`,
				);
		}
		for (const stacked of page.stacked)
			lines.push(
				`  stacked: ${shownPath(stacked.model)} ${stacked.mesh} drawn ${whole(stacked.copies)} times at one place, ${triangleCount(stacked.triangles)} each`,
			);
		if (page.weldsTotal !== undefined && page.weldsTotal > 0) {
			lines.push(
				`  welded UV corners, at different 3D places: ${whole(page.weldsTotal)}${page.weldsCut ? ', listed first' : ''}${page.weldsCapped ? ', and a crowded page left more uncounted' : ''}`,
			);
			for (const weld of page.welds ?? [])
				lines.push(
					`    ${shownPath(weld.a.model)} ${weld.a.mesh} triangle ${weld.a.triangle} and ${shownPath(weld.b.model)} ${weld.b.mesh} triangle ${weld.b.triangle}`,
				);
		}
		if (page.worstMargin !== null)
			lines.push(
				`  worst gap between charts: ${shown(page.worstMargin)} texels at ${page.marginSize}; ${whole(page.marginViolations)} ${page.marginViolations === 1 ? 'pair' : 'pairs'} below ${page.margin}${page.marginCapped ? ', and a large page left some untested' : ''}`,
			);
		else if (page.marginCapped) lines.push('  margin: a large page left some pairs untested');
	}
	if (report.repair)
		lines.push(
			`repair: moved ${counted(report.repair.moved.length, 'triangle')} by the least axis-aligned move, and left ${counted(report.repair.skipped, 'triangle')} whose vertices another triangle shares`,
		);
	if (report.strict) {
		const pageFails = page ? /** @type {string[]} */ (page.fails) : [];
		lines.push(
			report.pass
				? 'strict: passes'
				: `strict: fails, ${[
						totals.collapsed > 0 && `${triangleCount(totals.collapsed)} without area`,
						totals.overlapping > 0 && `${whole(totals.overlapping)} overlapping`,
						report.set === 1 &&
							totals.outside > 0 &&
							`${whole(totals.outside)} with a corner outside 0 to 1`,
						...pageFails,
					]
						.filter(Boolean)
						.join(', ')}`,
		);
	}
	return lines;
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const {
		inputs,
		set,
		strict,
		page,
		pageSize,
		directionSize,
		margin,
		maxPairs,
		repair,
		out,
		report,
		help,
	} = parseUvAuditArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const io = await glTFIO();
	/** @type {{ path: string, doc: Document }[]} */
	const docs = [];
	/** @type {string | undefined} */
	let current;
	try {
		for (const input of inputs) {
			current = input;
			docs.push({ path: input, doc: await readModelToInspect(io, input) });
		}
	} catch (error) {
		console.error(
			`${shownPath(current ?? inputs[0] ?? '')}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return 1;
	}
	const result = auditPage(docs, set, {
		strict,
		page,
		pageSize,
		directionSize,
		margin,
		maxPairs,
	});
	if (repair && out) {
		const done = repairOverlaps(
			/** @type {{ path: string, doc: Document }} */ (docs[0]).doc,
			set,
			pageSize,
			margin,
			maxPairs,
		);
		await io.write(out, /** @type {{ path: string, doc: Document }} */ (docs[0]).doc);
		const remaining = auditUvs(
			/** @type {{ path: string, doc: Document }} */ (docs[0]).doc,
			out,
			set,
			false,
			maxPairs,
		);
		result.repair = {
			file: out,
			moved: done.moved,
			skipped: done.skipped,
			remaining: remaining.totals,
		};
	}
	console.log(uvAuditLines(result).join('\n'));
	if (out && repair) console.log(`repaired model written to ${shownPath(out)}`);
	if (report) {
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(report, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`report written to ${shownPath(report)}`);
	}
	return result.pass ? 0 : 1;
}
