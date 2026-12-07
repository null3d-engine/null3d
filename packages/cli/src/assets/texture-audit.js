// null3d assets texture-audit: finds the UV islands of each texture of a model, as the texture
// padding does, and measures the space between them, which no triangle samples but which texture
// filtering and mip levels blend into the islands' edges. It gives the space's black share, each
// island's nearest other island, the share of the texture that the islands' colors cover before
// and after the padding's fill, and the islands that a color between them would give seams.
// Nothing is written but the report.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { readArguments, readShare, UsageError } from '../args.js';
import { counted, imageTypeName, percent, shownPath } from '../text.js';
import { defaultJobs, workerPool } from './encoder-pool.js';
import { transformOf, uvTriangles } from './mesh-reader.js';
import {
	DARK_LIMIT,
	DEFAULT_TEXTURE_PADDING,
	ENCODE_NOISE,
	NORMAL_NOISE,
	PAINTED_DARK,
} from './padding.js';
import { glTFIO, readModelToInspect } from './pipeline.js';
import { auditReach } from './texture-audit-image.js';
import { primitivesOf, textureCoverage, textureKinds, textureReaders } from './textures.js';

/** @import { Document, Mesh } from '@gltf-transform/core' */
/** @import { TextureKind } from './encoder.js' */
/** @import { IslandRecord, TextureAuditJob, TextureMeasure, TextureOwner } from './texture-audit-image.js' */
/** @import { AlphaRule } from './padding.js' */
/** @import { TextureReader } from './textures.js' */

const OPTIONS = /** @type {const} */ ({
	'texture-padding': { type: 'string', default: String(DEFAULT_TEXTURE_PADDING) },
	'fail-dark-share': { type: 'string' },
	report: { type: 'string' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets texture-audit <model.glb|model.gltf> [options]

Finds the UV islands of each texture of a model, as --texture-padding finds them, and measures the
space between them. No triangle samples that space, but texture filtering and mip levels blend it
into the islands' edges, so a color there that differs from an island's shows as a seam on it, as
black does. Nothing is written but the report.

For each texture it gives the share of its texels between islands, and the share of those that are
pure black and near black. Near black is what the fill counts as dark: each channel at most ${DARK_LIMIT.png}
of 255 in a PNG, and at most the encode noise below in a JPEG or KTX2 image. It gives each
island's nearest other island and the texels between them. It gives the share of the texture that
the islands' colors cover: the islands, and the texels of the padding's ring around them that are
not stray. It gives that share now and after --texture-padding, and it names the islands at risk
of seams.

The audit judges each texel between islands by its block at the first mip level whose samples of
an island read it, or by its 4 x 4 block in a JPEG or KTX2 image when that is larger. The texel is
stray when the padding's fill would move the block's mean color by more than the encode noise,
and the mean lies outside the colors of the island texels that the level could blend with it,
widened by that noise, in a channel or in the sum of the three. So the fill's own output passes,
and so does a gutter that another tool padded by copying the islands' edges, but black or white
between islands of pure red, green and blue does not. The noise is ${ENCODE_NOISE.png} steps of 255 for PNG,
${ENCODE_NOISE.jpeg} for JPEG, ${ENCODE_NOISE.etc1s} for ETC1S and ${ENCODE_NOISE.uastc} for UASTC. A normal map takes
${NORMAL_NOISE.uastc} in UASTC, since the fill renormalizes its gutter. An island is at risk when its nearest stray
texel lies within the reach of its samples, and that texel's block differs from the island's
color by more than the noise.

Each mip level halves the padding's ring, so the audit checks the levels at which the ring is still
a texel wide: levels 0 to ${auditReach(DEFAULT_TEXTURE_PADDING, Infinity).level} for a ring of ${DEFAULT_TEXTURE_PADDING}, whose bilinear samples read up to ${auditReach(DEFAULT_TEXTURE_PADDING, Infinity).texels} texels from an
island. A KTX2 file with fewer levels has fewer to check. Past a narrower ring, assets optimize
leaves averages of farther islands, which those levels blend in, so audit its output at its own
--texture-padding. Anisotropic filtering reads farther along a slanted surface, which the audit
does not check. For each island, the report gives its nearest stray texel of another color and
the first mip level whose samples read it.

It reads PNG, JPEG and Basis Universal KTX2 images, as an optimized model holds them. For another
image type, such as WebP, it gives the islands and their distances alone, and names the texture as
not read.

For a texture that a material reads as its base color, it gives the share of the island texels
whose brightest stored channel is below ${PAINTED_DARK} of 255: shading that a bake painted into the
map, which darkens the surface twice under a light map. A texel that its material hides, below a
mask's cutoff or at alpha 0 in a blend, does not count. Above a share of 0.2 the line says that
shading may be painted into the map.

Options:
  --texture-padding <texels>   The ring of texels around each island that the fill would copy the
                               island's edge into, as in assets optimize and assets pad (${DEFAULT_TEXTURE_PADDING})
  --fail-dark-share <share>    Exit with 1 when a base color map paints more than this share of
                               its island texels dark, as 0.2
  --report <file.json>         Also write the report as a JSON file

It exits with 1 when an island is at risk, when it cannot read the pixels of a texture that
triangles read, or when the model cannot be read.`;

/**
 * @typedef {object} TextureAuditArgs
 * @property {string} input
 * @property {number} padding
 * @property {number} [failDarkShare]
 * @property {string} [report]
 * @property {boolean} help
 */

/**
 * The arguments that `args` gives the command.
 *
 * @param {readonly string[]} args
 * @returns {TextureAuditArgs}
 */
export function parseTextureAuditArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help) return { input: '', padding: 0, help: true };
	if (positionals.length !== 1)
		throw new UsageError(`it takes one model file, not ${counted(positionals.length, 'argument')}`);
	const input = resolve(/** @type {string} */ (positionals[0]));
	const ext = extname(input).toLowerCase();
	if (ext !== '.glb' && ext !== '.gltf')
		throw new UsageError(
			`it reads .glb and .gltf models, not "${basename(input)}". Run bunx @null3d/cli assets convert first`,
		);
	const padding = Number(values['texture-padding']);
	if (!Number.isInteger(padding) || padding < 1)
		throw new UsageError(
			`--texture-padding takes a whole number of texels from 1, such as 8, not "${values['texture-padding']}"`,
		);
	if (values.report !== undefined && !/\.json$/i.test(values.report))
		throw new UsageError(`--report must name a .json file, not "${values.report}"`);
	return {
		input,
		padding,
		...(values['fail-dark-share'] !== undefined && {
			failDarkShare: readShare('--fail-dark-share', values['fail-dark-share'], '0.2'),
		}),
		...(values.report !== undefined && { report: resolve(values.report) }),
		help: false,
	};
}

/**
 * A material slot that reads a texture, in the report.
 *
 * @typedef {object} ReaderRecord
 * @property {string} material The material's name, or `material <index>`.
 * @property {string} slot Such as `baseColorTexture`.
 * @property {number} set The texture coordinate set that it reads.
 * @property {boolean} transform True when it reads the set through a texture transform.
 */

/**
 * The audit of one texture.
 *
 * @typedef {TextureMeasure & {
 *   index: number,
 *   name: string,
 *   mimeType: string,
 *   kind: TextureKind,
 *   readers: ReaderRecord[],
 *   atRisk: number,
 *   unread: boolean,
 * }} TextureAudit
 */

/**
 * The audit of a model.
 *
 * @typedef {object} TextureAuditReport
 * @property {string} model The model's path.
 * @property {number} texturePadding
 * @property {TextureAudit[]} textures
 * @property {Record<string, string[]>} meshes The nodes that draw each mesh that names an island.
 * @property {number} atRisk The islands at risk, over every texture.
 * @property {number} unread The textures that triangles read but whose pixels the tool did not
 *   read, so that it cannot say whether their islands are at risk.
 * @property {boolean} pass False when an island is at risk, or a texture is unread.
 * @property {number | null} [failDarkShare] The limit that `--fail-dark-share` set, or null.
 */

/**
 * The triangles of each mesh that the readers of a texture draw, by their middles, each through
 * its slot's set, texture transform and wrap modes.
 *
 * @param {TextureReader[]} readers
 * @param {Map<Mesh, string>} names
 * @returns {TextureOwner[]}
 */
function ownersOf(readers, names) {
	/** @type {TextureOwner[]} */
	const owners = [];
	for (const { material, set, transform, wrapS, wrapT } of readers) {
		const move = transformOf(transform);
		for (const primitive of primitivesOf(material)) {
			const uvs = uvTriangles(primitive, set, move);
			if (uvs.length === 0) continue;
			const middles = new Float32Array(uvs.length / 3);
			for (let t = 0, k = 0; t + 5 < uvs.length; t += 6, k += 2) {
				const at = (/** @type {number} */ i) => /** @type {number} */ (uvs[t + i]);
				middles[k] = (at(0) + at(2) + at(4)) / 3;
				middles[k + 1] = (at(1) + at(3) + at(5)) / 3;
			}
			for (const parent of primitive.listParents()) {
				const mesh = names.get(/** @type {Mesh} */ (parent));
				if (mesh !== undefined) owners.push({ mesh, wrapS, wrapT, middles });
			}
		}
	}
	return owners;
}

/**
 * True when a slot reads its set through a texture transform that moves it.
 *
 * @param {TextureReader} reader
 */
const transformed = ({ transform: { offset, rotation, scale } }) =>
	offset[0] !== 0 || offset[1] !== 0 || rotation !== 0 || scale[0] !== 1 || scale[1] !== 1;

/**
 * The order of the islands at risk: the earliest mip level first, then the nearest stray texel, the
 * nearest other island and the island's number.
 *
 * @param {IslandRecord} a
 * @param {IslandRecord} b
 */
const riskOrder = (a, b) =>
	(a.seam?.level ?? 0) - (b.seam?.level ?? 0) ||
	(a.seam?.distance ?? 0) - (b.seam?.distance ?? 0) ||
	(a.nearest?.gap ?? Infinity) - (b.nearest?.gap ?? Infinity) ||
	a.island - b.island;

/**
 * Audits the textures of a model.
 *
 * @param {Document} doc
 * @param {string} model The model's path, for the report.
 * @param {number} padding
 * @param {(job: TextureAuditJob) => Promise<TextureMeasure>} measure Audits one texture, such as
 *   on a worker thread.
 * @returns {Promise<TextureAuditReport>}
 */
export async function auditTextures(doc, model, padding, measure) {
	// A texture that slots of two kinds read gets a copy for each further kind, which those slots
	// then read, as the padding fills it: so the kinds come first.
	const kinds = textureKinds(doc);
	const root = doc.getRoot();
	const textures = root.listTextures();
	const materials = root.listMaterials();
	const meshes = root.listMeshes();
	/** @type {Map<Mesh, string>} */
	const names = new Map(meshes.map((mesh, index) => [mesh, mesh.getName() || `mesh ${index}`]));
	const readers = textureReaders(doc);
	const coverage = textureCoverage(doc);
	const audits = await Promise.all(
		textures.map(async (texture, index) => {
			const found = readers.get(texture) ?? [];
			const kind = kinds.get(texture) ?? 'data';
			const image = texture.getImage();
			const groups = coverage.get(texture);
			/** @type {AlphaRule[] | null} */
			const alpha = (() => {
				const base = found.filter((reader) => reader.slot === 'baseColorTexture');
				return base.length === 0
					? null
					: base.map(({ material }) => ({
							mode: material.getAlphaMode(),
							cutoff: material.getAlphaCutoff(),
						}));
			})();
			/** @type {TextureMeasure} */
			const measured =
				image && groups
					? await measure({
							bytes: image,
							mimeType: texture.getMimeType(),
							kind,
							padding,
							coverage: groups,
							owners: ownersOf(found, names),
							alpha,
						})
					: {
							width: 0,
							height: 0,
							levels: 0,
							unmeasured: image ? 'no triangle reads it' : 'the model holds no image for it',
							gutter: null,
							gutterBlack: null,
							gutterNearBlack: null,
							dark: null,
							covered: null,
							reach: { level: 0, texels: 0 },
							islands: [],
						};
			/** @type {TextureAudit} */
			const audit = {
				index,
				name: texture.getName() || texture.getURI() || `texture ${index}`,
				mimeType: texture.getMimeType(),
				kind,
				readers: found.map((reader) => ({
					material: reader.material.getName() || `material ${materials.indexOf(reader.material)}`,
					slot: reader.slot,
					set: reader.set,
					transform: transformed(reader),
				})),
				...measured,
				atRisk: measured.islands.filter((island) => island.atRisk).length,
				unread: groups !== undefined && measured.unmeasured !== undefined,
			};
			return audit;
		}),
	);
	/** @type {Record<string, string[]>} */
	const meshNodes = {};
	const named = new Set(
		audits.flatMap((audit) => audit.islands.flatMap((island) => island.meshes)),
	);
	for (const [mesh, name] of names)
		if (named.has(name))
			meshNodes[name] = mesh
				.listParents()
				.filter((parent) => parent.propertyType === 'Node')
				.map((node) => /** @type {any} */ (node).getName());
	const atRisk = audits.reduce((sum, audit) => sum + audit.atRisk, 0);
	const unread = audits.filter((audit) => audit.unread).length;
	return {
		model,
		texturePadding: padding,
		textures: audits,
		meshes: meshNodes,
		atRisk,
		unread,
		pass: atRisk === 0 && unread === 0,
	};
}

/** The islands at risk that the printed report names for each texture. */
const SHOWN_AT_RISK = 10;

/** The pairs of closest islands that the printed report gives for each texture. */
const SHOWN_CLOSEST = 3;

/** @param {number} n */
const whole = (n) => n.toLocaleString('en-US');

/** @param {number} value */
const shown = (value) => String(Number(value.toPrecision(4)));

/**
 * The name of an island in the printed report: its number and the meshes that name it, with
 * their nodes where those differ.
 *
 * @param {IslandRecord} island
 * @param {Record<string, string[]>} meshes
 */
function islandName(island, meshes) {
	const owners = island.meshes.map((mesh) => {
		const nodes = meshes[mesh] ?? [];
		return nodes.length === 0 || nodes.every((node) => node === mesh)
			? mesh
			: `${mesh} (${nodes.slice(0, 3).join(', ')}${nodes.length > 3 ? ', ...' : ''})`;
	});
	return `island ${island.island}${owners.length > 0 ? ` of ${owners.join(', ')}` : ''}`;
}

/**
 * The printed line of an island at risk.
 *
 * @param {IslandRecord} island
 * @param {TextureAudit} audit
 * @param {Record<string, string[]>} meshes
 */
function riskLine(island, audit, meshes) {
	const { min, max } = island.box;
	const facts = [
		`${whole(island.texels)} texels`,
		`u ${shown(min[0] / audit.width)} to ${shown((max[0] + 1) / audit.width)}, v ${shown(min[1] / audit.height)} to ${shown((max[1] + 1) / audit.height)}`,
	];
	if (island.seam)
		facts.push(
			`other color ${counted(island.seam.distance, 'texel')} away, from mip level ${island.seam.level}`,
		);
	if (island.nearest)
		facts.push(`island ${island.nearest.island} ${counted(island.nearest.gap, 'texel')} apart`);
	return `    ${islandName(island, meshes)}: ${facts.join('; ')}`;
}

/**
 * The printed lines of one texture.
 *
 * @param {TextureAudit} audit
 * @param {Record<string, string[]>} meshes
 * @param {number} padding
 * @returns {string[]}
 */
function textureLines(audit, meshes, padding) {
	const type = imageTypeName(audit.mimeType);
	const size =
		audit.width > 0
			? `, ${audit.width} x ${audit.height}, ${counted(audit.levels, 'mip level')}`
			: '';
	const read = audit.readers
		.map(
			(reader) =>
				`${reader.material} ${reader.slot}, set ${reader.set}${reader.transform ? ' through a transform' : ''}`,
		)
		.join('; ');
	const head = `  ${audit.name} (${audit.kind} map, ${type}${size}${read ? `; ${read}` : ''})`;
	if (audit.islands.length === 0)
		return [`${head}: ${audit.unmeasured ?? 'no island texel lies in it'}`];
	const facts = [counted(audit.islands.length, 'island')];
	if (audit.gutter !== null) {
		const black =
			audit.gutterBlack === null || audit.gutterNearBlack === null
				? ''
				: `, ${percent(audit.gutterBlack)} of them pure black and ${percent(audit.gutterNearBlack)} near black`;
		facts.push(`${percent(audit.gutter)} of its texels between islands${black}`);
	}
	if (audit.covered)
		facts.push(
			`${percent(audit.covered.now)} covered by the islands' colors, ${percent(audit.covered.padded)} after --texture-padding ${padding}`,
		);
	if (audit.dark !== null)
		facts.push(
			`${percent(audit.dark)} of its island texels dark${audit.dark > 0.2 ? '; shading may be painted into the color map, so under baked light the surface darkens twice' : ''}`,
		);
	if (audit.unmeasured) facts.push(`pixels not read, since ${audit.unmeasured}`);
	else
		facts.push(
			audit.atRisk === 0
				? 'no island at risk'
				: `${counted(audit.atRisk, 'island')} at risk through mip level ${audit.reach.level}`,
		);
	const lines = [`${head}: ${facts.join('; ')}`];
	const risky = audit.islands.filter((island) => island.atRisk).sort(riskOrder);
	for (const island of risky.slice(0, SHOWN_AT_RISK)) lines.push(riskLine(island, audit, meshes));
	if (risky.length > SHOWN_AT_RISK)
		lines.push(
			`    and ${counted(risky.length - SHOWN_AT_RISK, 'more island')} at risk, which --report lists`,
		);
	const pairs = audit.islands
		.filter(
			(island) =>
				island.nearest &&
				(island.island < island.nearest.island ||
					audit.islands[island.nearest.island - 1]?.nearest?.island !== island.island),
		)
		.sort((a, b) => (a.nearest?.gap ?? 0) - (b.nearest?.gap ?? 0) || a.island - b.island)
		.slice(0, SHOWN_CLOSEST)
		.map(
			(island) =>
				`${island.island} and ${island.nearest?.island}, ${counted(island.nearest?.gap ?? 0, 'texel')} apart`,
		);
	if (pairs.length > 0) lines.push(`    closest islands: ${pairs.join('; ')}`);
	return lines;
}

/**
 * The printed lines of the report.
 *
 * @param {TextureAuditReport} report
 * @returns {string[]}
 */
export function textureAuditLines(report) {
	return [
		`${shownPath(report.model)}: ${counted(report.textures.length, 'texture')}${report.unread > 0 ? ` (${report.unread} not read)` : ''}, ${report.atRisk === 0 ? 'no island' : counted(report.atRisk, 'island')} at risk of seams, with --texture-padding ${report.texturePadding}`,
		...report.textures.flatMap((audit) =>
			textureLines(audit, report.meshes, report.texturePadding),
		),
	];
}

/**
 * Runs the command, and returns its exit code. The textures are audited at once, one on each
 * worker thread.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { input, padding, failDarkShare, report, help } = parseTextureAuditArgs(args);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const pool = /** @type {ReturnType<typeof workerPool<TextureAuditJob, TextureMeasure>>} */ (
		workerPool(defaultJobs(), new URL('./texture-audit-worker.js', import.meta.url))
	);
	let result;
	try {
		const doc = await readModelToInspect(await glTFIO(), input);
		result = await auditTextures(doc, input, padding, (job) => pool.encode(job));
		result.failDarkShare = failDarkShare ?? null;
	} catch (error) {
		console.error(`${shownPath(input)}: ${error instanceof Error ? error.message : String(error)}`);
		return 1;
	} finally {
		await pool.close();
	}
	console.log(textureAuditLines(result).join('\n'));
	if (report) {
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(report, `${JSON.stringify(result, null, '\t')}\n`);
		console.log(`report written to ${shownPath(report)}`);
	}
	const over =
		failDarkShare === undefined
			? []
			: result.textures.filter((audit) => audit.dark !== null && audit.dark > failDarkShare);
	for (const audit of over)
		console.error(
			`${shownPath(input)}: ${audit.name} paints ${percent(audit.dark ?? 0)} of its island texels darker than ${PAINTED_DARK} of 255, more than the ${percent(failDarkShare ?? 0)} allowed; the surface darkens twice under baked light`,
		);
	if (over.length > 0) console.error(`${counted(over.length, 'image')} over the dark share limit`);
	return result.pass && over.length === 0 ? 0 : 1;
}
