// The tool's step for textures: each PNG and JPEG image of a model becomes a KTX2 file beside the
// model, encoded for what the materials read from it. The files take their names from their
// contents, so models that share a texture share its file, and a host may keep them for good.
import { createHash } from 'node:crypto';
import { BAKE_KEY, keyValue, ktx2Size, paddingMark } from './encoder.js';
import { encodeOnce, groupHash } from './encoder-pool.js';
import { roundedTexcoords } from './geometry.js';
import { pixelsKey } from './images.js';
import { slotCoordinates, transformOf, uvTriangles } from './mesh-reader.js';
import { WRAP } from './padding.js';

/** @import { Accessor, Document, Material, Primitive, Property, Texture, TextureInfo } from '@gltf-transform/core' */
/** @import { Codec, EncodedTexture, TextureKind } from './encoder.js' */
/** @import { CoverageGroup, AlphaRule, WrapCode } from './padding.js' */

/** The folder of the texture files, beside the models, unless a command names another. */
export const TEXTURE_FOLDER = 'textures';

/** Material slots whose textures hold sRGB colors. Every other slot holds linear values. */
const COLOR_SLOTS = new Set([
	'baseColorTexture',
	'emissiveTexture',
	'sheenColorTexture',
	'specularColorTexture',
	'diffuseTexture',
	'specularGlossinessTexture',
]);

/** Images that the encoder reads. */
const ENCODED_TYPES = new Set(['image/png', 'image/jpeg']);

/** glTF's repeat wrap mode, by its WebGL number: the wrap of a texture whose sampler names none. */
const REPEAT = 10497;

/**
 * How the tool chooses texture formats: `size` encodes color and data maps in ETC1S, and `high`
 * in UASTC. Normal maps take UASTC either way, since ETC1S blurs their detail.
 *
 * @typedef {'size' | 'high'} TextureQuality
 */

/**
 * A texture as the tool wrote it.
 *
 * @typedef {object} TextureRecord
 * @property {string} name The texture's name in the model, or its image's address.
 * @property {string} uri The file's address from the model.
 * @property {TextureKind | 'kept'} kind What the texture holds, or `kept` for a KTX2 image that
 *   the model had already.
 * @property {Codec} codec The format: for a kept image, `etc1s` when it has BasisLZ
 *   supercompression, as ETC1S data does, and `uastc` otherwise.
 * @property {number} width
 * @property {number} height
 * @property {number} sourceWidth
 * @property {number} sourceHeight
 * @property {boolean} alpha
 * @property {boolean} baked True when the roughness levels carry a normal map's detail.
 * @property {number} padding The texels of ring that its UV islands got, or 0 when its gutter
 *   kept its texels.
 * @property {number | null} gutter The share of its source image outside every UV island, or null
 *   when the tool did not look: no triangle reads it, padding is off, or it is a KTX2 file that
 *   the tool keeps.
 * @property {number} bytes The file's size.
 * @property {number} ms The encode's time, or 0 for a texture that took none.
 * @property {boolean} [painted] True for a texture that the card step painted, which fills its own
 *   empty texels.
 */

/**
 * The extras field that marks a texture that the tool's card step painted. The step fills each
 * one's empty texels with the values beside them, so they take no padding. The base color map's
 * mark holds `cutoff`, the alpha from which a texel counts as covered, and its mip levels keep that
 * cover. The field stays in the file between runs of the tool, and the encode takes it off.
 */
export const PAINTED_FIELD = 'NULL3D_painted';

/**
 * Marks a texture as one that the card step painted, with the cutoff whose cover its mip levels
 * keep, if any.
 *
 * @param {Texture} texture
 * @param {number} [cutoff]
 */
export function markPainted(texture, cutoff) {
	texture.setExtras({
		...texture.getExtras(),
		[PAINTED_FIELD]: cutoff === undefined ? {} : { cutoff },
	});
}

/**
 * Takes the card step's marks off the textures, and gives each painted texture's cutoff, or null
 * for one whose mip levels keep no cover.
 *
 * @param {Iterable<Texture>} textures
 * @returns {Map<Texture, number | null>}
 */
function takePainted(textures) {
	/** @type {Map<Texture, number | null>} */
	const marks = new Map();
	for (const texture of textures) {
		const { [PAINTED_FIELD]: mark, ...rest } = /** @type {Record<string, any>} */ (
			texture.getExtras()
		);
		if (mark === undefined) continue;
		marks.set(texture, typeof mark?.cutoff === 'number' ? mark.cutoff : null);
		texture.setExtras(rest);
	}
	return marks;
}

/**
 * The wrap modes with which the first material that reads a texture as its base color samples it,
 * as glTF's numbers for them: repeat when none does.
 *
 * @param {Document} doc
 * @param {Texture} texture
 */
function baseColorWrap(doc, texture) {
	const material = doc
		.getRoot()
		.listMaterials()
		.find((m) => m.getBaseColorTexture() === texture);
	const info = material?.getBaseColorTextureInfo();
	return { wrapS: info?.getWrapS() ?? REPEAT, wrapT: info?.getWrapT() ?? REPEAT };
}

/**
 * What a material slot's texture holds: a tangent-space normal map, sRGB colors, or any other
 * linear values.
 *
 * @param {string} slot
 * @returns {TextureKind}
 */
export const slotKind = (slot) =>
	/normal/i.test(slot) ? 'normal' : COLOR_SLOTS.has(slot) ? 'color' : 'data';

/**
 * The slot kind of each place that reads a texture.
 *
 * @param {Document} doc
 * @param {Texture} texture
 * @returns {{ parent: import('@gltf-transform/core').Property, kind: TextureKind }[]}
 */
function usesOf(doc, texture) {
	return doc
		.getGraph()
		.listParentEdges(texture)
		.filter((edge) => edge.getName() !== 'textures')
		.map((edge) => ({ parent: edge.getParent(), kind: slotKind(edge.getName()) }));
}

/**
 * Gives each texture one kind. A texture that slots of two kinds read, such as a base color map
 * that a material also reads as its occlusion map, gets a copy for each other kind, which the
 * materials of that kind then read. A material that reads one image in two kinds keeps it in the
 * first kind. A copy keeps the triangles that read its source, if `coverage` holds them.
 *
 * @param {Document} doc
 * @param {Map<Texture, CoverageGroup[]>} [coverage]
 * @returns {Map<Texture, TextureKind>}
 */
export function textureKinds(doc, coverage) {
	/** @type {Map<Texture, TextureKind>} */
	const kinds = new Map();
	const order = /** @type {TextureKind[]} */ (['normal', 'color', 'data']);
	for (const texture of doc.getRoot().listTextures()) {
		const uses = usesOf(doc, texture);
		const found = order.filter((kind) => uses.some((use) => use.kind === kind));
		const [first, ...rest] = found.length > 0 ? found : /** @type {TextureKind[]} */ (['data']);
		kinds.set(texture, /** @type {TextureKind} */ (first));
		for (const kind of rest) {
			const parents = new Set(
				uses
					.filter((use) => use.kind === kind)
					.map((use) => use.parent)
					.filter((parent) => uses.every((use) => use.parent !== parent || use.kind === kind)),
			);
			if (parents.size === 0) continue;
			const copy = texture.clone();
			for (const parent of parents) parent.swap(texture, copy);
			kinds.set(copy, kind);
			copyCoverage(coverage, texture, copy);
		}
	}
	return kinds;
}

/**
 * True for a KTX2 metal-rough map whose levels took the roughness bake on an earlier run: it
 * needs no plan, and no reason why it has none.
 *
 * @param {Texture} texture
 */
function isBaked(texture) {
	const image = texture.getImage();
	return texture.getMimeType() === 'image/ktx2' && !!image && keyValue(image, BAKE_KEY) === '1';
}

/**
 * The codec of a texture of a kind.
 *
 * @param {TextureKind} kind
 * @param {TextureQuality} quality
 * @returns {Codec}
 */
export const codecFor = (kind, quality) =>
	kind === 'normal' || quality === 'high' ? 'uastc' : 'etc1s';

/**
 * A metal-rough map's bake: the normal map whose detail its roughness levels take, and the
 * material's values that the shader applies.
 *
 * @typedef {object} BakePlan
 * @property {Texture} normal
 * @property {number} scale The material's normal scale.
 * @property {number} factor The material's roughness factor.
 * @property {string[]} [materials] The names of the materials that read the map with this bake.
 */

/**
 * A material without a roughness bake, and why.
 *
 * @typedef {object} BakeSkip
 * @property {string} material The material's name.
 * @property {string} reason
 */

/**
 * The texture coordinates that a material slot reads, as a key: its set and its
 * KHR_texture_transform.
 *
 * @param {TextureInfo | null} info
 */
function coordinates(info) {
	if (!info) return '';
	const { set, offset, rotation, scale } = slotCoordinates(info);
	return JSON.stringify([set, offset, rotation, scale]);
}

/**
 * True when the tool reads the texture's pixels: a PNG or JPEG image, or, when `ktx2` is true, a
 * KTX2 file of Basis Universal data.
 *
 * @param {Texture} texture
 * @param {boolean} ktx2
 */
function readable(texture, ktx2) {
	const type = texture.getMimeType();
	if (ENCODED_TYPES.has(type)) return true;
	const image = texture.getImage();
	return ktx2 && type === 'image/ktx2' && image !== null && basisCodec(image) !== undefined;
}

/**
 * The bake of a material's metal-rough map, or why it has none. A material without a normal map
 * needs none.
 *
 * @param {Material} material
 * @param {boolean} ktx2 True when the tool encodes KTX2 maps again, and so can bake them.
 * @returns {BakePlan | string | undefined}
 */
function bakeOf(material, ktx2) {
	const normal = material.getNormalTexture();
	const texture = /** @type {Texture} */ (material.getMetallicRoughnessTexture());
	if (!normal) return undefined;
	if (!readable(normal, ktx2) || !readable(texture, ktx2))
		return ktx2
			? 'the tool bakes only PNG, JPEG and Basis Universal KTX2 maps'
			: 'the tool bakes only PNG and JPEG maps';
	if (
		coordinates(material.getNormalTextureInfo()) !==
		coordinates(material.getMetallicRoughnessTextureInfo())
	)
		return 'its normal map and metal-rough map read different texture coordinates';
	const factor = material.getRoughnessFactor();
	if (!(factor > 0)) return 'its roughness factor is 0';
	return { normal, scale: material.getNormalScale(), factor };
}

/**
 * Plans the roughness bake of each metal-rough map. A map that materials read with different
 * bakes, or with a bake and without, gets a copy for each other bake, which those materials then
 * read. A copy is a data map, as its source is, and keeps the triangles that read its source.
 *
 * @param {Document} doc
 * @param {Map<Texture, TextureKind>} kinds Each texture's kind, which takes the copies.
 * @param {object} [options]
 * @param {boolean} [options.ktx2] Bake KTX2 maps too, since the tool encodes them again.
 * @param {Map<Texture, CoverageGroup[]>} [options.coverage]
 * @returns {{ bakes: Map<Texture, BakePlan>, skipped: BakeSkip[] }}
 */
export function planBakes(doc, kinds, { ktx2 = false, coverage } = {}) {
	/** @type {Map<Texture, Map<string, { plan: BakePlan | undefined, materials: Material[] }>>} */
	const uses = new Map();
	/** @type {Map<Texture, number>} */
	const normalIds = new Map();
	/** @type {BakeSkip[]} */
	const skipped = [];
	for (const material of doc.getRoot().listMaterials()) {
		const texture = material.getMetallicRoughnessTexture();
		if (!texture || isBaked(texture)) continue;
		const bake = bakeOf(material, ktx2);
		if (typeof bake === 'string') skipped.push({ material: material.getName(), reason: bake });
		const plan = typeof bake === 'object' ? bake : undefined;
		if (plan && !normalIds.has(plan.normal)) normalIds.set(plan.normal, normalIds.size);
		const key = plan ? `${normalIds.get(plan.normal)} ${plan.scale} ${plan.factor}` : '';
		const groups = uses.get(texture) ?? new Map();
		uses.set(texture, groups);
		const group = groups.get(key) ?? { plan, materials: [] };
		groups.set(key, group);
		group.materials.push(material);
	}
	/** @type {Map<Texture, BakePlan>} */
	const bakes = new Map();
	for (const [texture, groups] of uses) {
		[...groups.values()].forEach(({ plan, materials }, i) => {
			const target = i === 0 ? texture : texture.clone();
			if (i > 0) {
				for (const material of materials) material.swap(texture, target);
				kinds.set(target, 'data');
				copyCoverage(coverage, texture, target);
			}
			if (plan) bakes.set(target, { ...plan, materials: materials.map((m) => m.getName()) });
		});
	}
	return { bakes, skipped };
}

/** @param {Uint8Array} bytes */
const bytesHash = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * The file name of a texture: its content's hash, so equal files share a name.
 *
 * @param {Uint8Array} bytes
 */
const fileName = (bytes) => `${bytesHash(bytes).slice(0, 16)}.ktx2`;

/**
 * Encodes every PNG and JPEG texture of a model as a KTX2 file, and gives the model each file's
 * address in place of its image. KTX2 images that the model had move to files too. Other images
 * stay as they are. The same image read in the same way encodes once. Unless told not to, the
 * metal-rough maps of materials with normal maps take the roughness bake, in UASTC. A base color
 * map that the card step painted takes mip levels that keep its cut-out cover, in UASTC too.
 *
 * With padding, each texture's gutter takes its islands' colors before the encode makes its mip
 * levels. A KTX2 image of Basis Universal data whose gutter the fill changes encodes again from
 * its top level, in its own format. Any other KTX2 image stays as it is, and a metal-rough map
 * among them keeps its levels without the bake, which the skipped bakes name.
 *
 * @param {Document} doc
 * @param {object} options
 * @param {(job: import('./encoder.js').TextureJob) => Promise<EncodedTexture>} options.encode
 * @param {number} options.maxSide
 * @param {string} options.folder The texture folder's address from the model, such as `textures`.
 * @param {TextureQuality} options.quality
 * @param {boolean} options.roughnessBake Bake normal maps' detail into roughness levels.
 * @param {number} [options.padding] The texels of ring around each UV island, or 0 for none.
 * @param {Map<Texture, CoverageGroup[]>} [options.coverage] The triangles that read each
 *   texture, as `textureCoverage` gives them.
 * @param {RunImages} [options.images] The images of the whole run, whose keys name equal pictures
 *   alike, so their encodes run once.
 * @returns {Promise<{ files: Map<string, Uint8Array>, records: TextureRecord[], uris: Map<Texture, string>, skipped: BakeSkip[] }>}
 *   The texture files by name, a record of each texture, each texture's file address, and the
 *   materials whose maps could take the bake but did not.
 */
export async function encodeTextures(
	doc,
	{ encode, maxSide, quality, folder, roughnessBake, padding = 0, coverage = new Map(), images },
) {
	const kinds = textureKinds(doc, coverage);
	const painted = takePainted(kinds.keys());
	/** @type {{ bakes: Map<Texture, BakePlan>, skipped: BakeSkip[] }} */
	const { bakes, skipped } = roughnessBake
		? planBakes(doc, kinds, { ktx2: padding > 0, coverage })
		: { bakes: new Map(), skipped: [] };
	const encodeImage = encodeOnce(encode);
	const results = await Promise.all(
		[...kinds].map(async ([texture, kind]) => {
			const image = texture.getImage();
			const mimeType = texture.getMimeType();
			if (!image) return undefined;
			const name = texture.getName() || texture.getURI();
			const plan = bakes.get(texture);
			/** @param {string | undefined} why */
			const unbaked = (why) =>
				why ? (plan?.materials ?? []).map((material) => ({ material, reason: why })) : [];
			/** @param {string} why */
			const kept = (why) => {
				const record = keptRecord(name, image);
				const reason = `the tool keeps its KTX2 metal-rough map as it is, since ${why}`;
				return {
					texture,
					record,
					ktx2: image,
					unbaked: unbaked(record.baked ? undefined : reason),
				};
			};
			const groups = padding > 0 ? coverage.get(texture) : undefined;
			const inputCodec = mimeType === 'image/ktx2' ? basisCodec(image) : undefined;
			if (mimeType === 'image/ktx2' && !(groups && inputCodec))
				return kept(
					!inputCodec
						? 'it holds no Basis Universal data'
						: padding > 0
							? 'no triangle reads it'
							: 'texture padding is off',
				);
			if (mimeType !== 'image/ktx2' && !ENCODED_TYPES.has(mimeType)) return undefined;
			const cutoff = painted.get(texture);
			const keepCover =
				typeof cutoff === 'number' && mimeType !== 'image/ktx2'
					? { cutoff, ...baseColorWrap(doc, texture) }
					: undefined;
			// A KTX2 input keeps its own format, so a second encode neither grows nor shrinks it.
			const codec = plan || keepCover ? 'uastc' : (inputCodec ?? codecFor(kind, quality));
			const bake = plan && {
				bytes: /** @type {Uint8Array} */ (plan.normal.getImage()),
				mimeType: plan.normal.getMimeType(),
				scale: plan.scale,
				factor: plan.factor,
				...(images && {
					imageKey: images.keyOf(/** @type {Uint8Array} */ (plan.normal.getImage())),
				}),
			};
			const encoded = await encodeImage({
				bytes: image,
				mimeType,
				kind,
				codec,
				maxSide,
				bake,
				...(plan && { unbakedCodec: inputCodec ?? codecFor(kind, quality) }),
				...(groups && { padding, coverage: groups }),
				...(images && { imageKey: images.keyOf(image) }),
				...(keepCover && { keepCover }),
			});
			if (encoded.kept) return kept(encoded.kept);
			/** @type {TextureRecord} */
			const record = {
				name,
				uri: '',
				kind,
				codec: encoded.unbaked ? (inputCodec ?? codecFor(kind, quality)) : codec,
				width: encoded.width,
				height: encoded.height,
				sourceWidth: encoded.sourceWidth,
				sourceHeight: encoded.sourceHeight,
				alpha: encoded.alpha,
				baked: plan !== undefined && !encoded.unbaked,
				padding: encoded.padding,
				gutter: encoded.gutter,
				bytes: encoded.ktx2.byteLength,
				ms: encoded.ms,
				...(painted.has(texture) && { painted: true }),
			};
			return { texture, record, ktx2: encoded.ktx2, unbaked: unbaked(encoded.unbaked) };
		}),
	);
	for (const result of results) if (result) skipped.push(...result.unbaked);
	/** @type {Map<string, Uint8Array>} */
	const files = new Map();
	/** @type {Map<Texture, string>} */
	const uris = new Map();
	/** @type {TextureRecord[]} */
	const records = [];
	for (const result of results) {
		if (!result) continue;
		const name = fileName(result.ktx2);
		const uri = `${folder}/${name}`;
		files.set(name, result.ktx2);
		uris.set(result.texture, uri);
		result.texture
			.setMimeType('image/ktx2')
			.setURI(uri)
			.setImage(/** @type {any} */ (null));
		records.push({ ...result.record, uri });
	}
	return { files, records, uris, skipped };
}

/**
 * The images that the models of one run read, each under a key of its content, with the triangles
 * that read it in every model.
 *
 * @typedef {object} RunImages
 * @property {(doc: Document) => void} add Takes a model's images and the triangles that read them,
 *   and starts the key of each image that no model added before.
 * @property {() => Promise<void>} ready Waits for the keys, and joins the triangles of each
 *   picture. The keys and the triangles below hold once it resolves.
 * @property {(image: Uint8Array) => string} keyOf The key of an image's content: equal pictures
 *   that a model added share one.
 * @property {(image: Uint8Array) => CoverageGroup[] | undefined} coverageOf The triangles that read
 *   the image in every model added, or undefined for an image that no added triangle reads.
 */

/**
 * The images of one run. Models that read one picture then pad it around the islands of all of
 * them, so they share one texture file: a model's own islands keep their texels, and only texels
 * that no model reads take the fill. A PNG's key is the hash of its decoded pixels, so models that
 * each hold their own PNG file of one picture share it too. A JPEG or KTX2 image's key is the hash
 * of its file, since two encodes of a lossy picture differ in their pixels as well. A PNG that
 * does not decode keys by its file too, and the model's own encode reports it.
 *
 * @param {(png: Uint8Array) => Promise<string>} [pngKey] Gives a PNG file's picture key, as
 *   `pixelsKey` does, such as on the encoder's threads. It runs on this thread by default.
 * @returns {RunImages}
 */
export function runImages(pngKey = async (png) => pixelsKey(png)) {
	/** @type {Map<string, string>} The content key of each file's hash. */
	const keys = new Map();
	/** @type {Map<string, CoverageGroup[]>} */
	const coverage = new Map();
	/**
	 * Each file's key as it comes, and the triangles that read the file, in the order that the
	 * models added them.
	 *
	 * @type {Map<string, { key: Promise<string>, groups: CoverageGroup[] }>}
	 */
	const files = new Map();
	/** @param {Uint8Array} image */
	const keyOf = (image) => {
		const hash = bytesHash(image);
		return keys.get(hash) ?? hash;
	};
	return {
		add(doc) {
			for (const [texture, groups] of storedCoverage(doc)) {
				const image = texture.getImage();
				if (!image) continue;
				const hash = bytesHash(image);
				let file = files.get(hash);
				if (!file) {
					const key =
						texture.getMimeType() === 'image/png'
							? pngKey(image).catch(() => hash)
							: Promise.resolve(hash);
					file = { key, groups: [] };
					files.set(hash, file);
				}
				file.groups.push(...groups);
			}
		},
		async ready() {
			const found = await Promise.all([...files.values()].map((file) => file.key));
			/** @type {Map<string, Set<string>>} The groups that each picture holds already. */
			const held = new Map();
			let k = 0;
			for (const [hash, file] of files) {
				const key = /** @type {string} */ (found[k++]);
				keys.set(hash, key);
				const all = coverage.get(key) ?? [];
				const seen = held.get(key) ?? new Set();
				coverage.set(key, all);
				held.set(key, seen);
				for (const group of file.groups) {
					const id = groupHash(group);
					if (seen.has(id)) continue;
					seen.add(id);
					all.push(group);
				}
			}
			files.clear();
		},
		keyOf,
		coverageOf: (image) => coverage.get(keyOf(image)),
	};
}

/** The bytes of a KTX2 file's header, up to its supercompression scheme. */
const KTX2_HEADER_BYTES = 48;

/** The color models of the data format descriptor that mark Basis Universal's ETC1S and UASTC. */
const BASIS_MODELS = new Map([
	[163, /** @type {Codec} */ ('etc1s')],
	[166, /** @type {Codec} */ ('uastc')],
]);

/**
 * The Basis Universal format of a KTX2 file, read from its header and its data format
 * descriptor, or undefined for any other KTX2 data, such as uncompressed texels.
 *
 * @param {Uint8Array} ktx2
 * @returns {Codec | undefined}
 */
export function basisCodec(ktx2) {
	if (ktx2.byteLength < KTX2_HEADER_BYTES + 8) return undefined;
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	if (view.getUint32(12, true) !== 0) return undefined;
	const dfd = view.getUint32(48, true);
	if (dfd + 13 > ktx2.byteLength) return undefined;
	return BASIS_MODELS.get(view.getUint8(dfd + 12));
}

/**
 * The record of a KTX2 image that the model had, with its size and format from the file's header.
 *
 * @param {string} name
 * @param {Uint8Array} ktx2
 * @returns {TextureRecord}
 */
function keptRecord(name, ktx2) {
	const [width, height] = ktx2Size(ktx2);
	return {
		name,
		uri: '',
		kind: 'kept',
		codec: basisCodec(ktx2) ?? 'uastc',
		width,
		height,
		sourceWidth: width,
		sourceHeight: height,
		alpha: false,
		baked: keyValue(ktx2, BAKE_KEY) === '1',
		padding: paddingMark(ktx2),
		gutter: null,
		bytes: ktx2.byteLength,
		ms: 0,
	};
}

/**
 * Gives a texture's copy the triangles that read its source.
 *
 * @param {Map<Texture, CoverageGroup[]> | undefined} coverage
 * @param {Texture} source
 * @param {Texture} copy
 */
function copyCoverage(coverage, source, copy) {
	const groups = coverage?.get(source);
	if (groups) coverage?.set(copy, groups);
}

/** glTF's wrap modes by their WebGL numbers. */
const WRAP_CODES = new Map([
	[33071, WRAP.clamp],
	[33648, WRAP.mirror],
	[REPEAT, WRAP.repeat],
]);

/**
 * The share of the unit square of texture coordinates past which two equal triangles count as
 * one: marking a large triangle costs a pass over its rows, and tiled walls repeat the same large
 * triangles many times. Small triangles cost little, and comparing them would cost more.
 */
const LARGE_TRIANGLE = 1 / 1024;

/**
 * The triangles of a group with each large triangle kept once, in a buffer that worker threads
 * share without a copy.
 *
 * @param {Float32Array[]} parts
 * @returns {Float32Array}
 */
function sharedTriangles(parts) {
	/** @type {Set<string>} */
	const seen = new Set();
	const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
	let length = 0;
	for (const part of parts)
		for (let t = 0; t < part.length; t += 6) {
			const ax = /** @type {number} */ (part[t + 0]);
			const ay = /** @type {number} */ (part[t + 1]);
			const bx = /** @type {number} */ (part[t + 2]);
			const by = /** @type {number} */ (part[t + 3]);
			const cx = /** @type {number} */ (part[t + 4]);
			const cy = /** @type {number} */ (part[t + 5]);
			const area = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
			if (area > LARGE_TRIANGLE) {
				const key = `${ax} ${ay} ${bx} ${by} ${cx} ${cy}`;
				if (seen.has(key)) continue;
				seen.add(key);
			}
			all.set(part.subarray(t, t + 6), length);
			length += 6;
		}
	const uvs = new Float32Array(new SharedArrayBuffer(length * 4));
	uvs.set(all.subarray(0, length));
	return uvs;
}

/**
 * A material slot that reads a texture: the material, the slot's texture coordinates and its
 * sampler's wrap modes.
 *
 * @typedef {object} TextureReader
 * @property {Material} material
 * @property {string} slot The slot's name, such as `baseColorTexture`.
 * @property {number} set The texture coordinate set that the slot reads, its texture transform's
 *   own where it names one.
 * @property {{ offset: number[], rotation: number, scale: number[] }} transform The slot's
 *   KHR_texture_transform, or none.
 * @property {WrapCode} wrapS
 * @property {WrapCode} wrapT
 */

/**
 * The material slots that read each texture, in the order of the textures' parents. A slot of a
 * material's extension, such as a clear coat map, reads for each material that holds the
 * extension. A texture that no material reads has no entry.
 *
 * @param {Document} doc
 * @returns {Map<Texture, TextureReader[]>}
 */
export function textureReaders(doc) {
	/** @type {Map<Texture, TextureReader[]>} */
	const readers = new Map();
	for (const texture of doc.getRoot().listTextures()) {
		/** @type {TextureReader[]} */
		const found = [];
		for (const edge of doc.getGraph().listParentEdges(texture)) {
			const slot = edge.getName();
			if (slot === 'textures') continue;
			const parent = /** @type {any} */ (edge.getParent());
			/** @type {TextureInfo | null} */
			const info = parent.getRef?.(`${slot}Info`) ?? null;
			if (!info) continue;
			/** @type {Property[]} */
			const owners = parent.propertyType === 'Material' ? [parent] : parent.listParents();
			const { set, ...transform } = slotCoordinates(info);
			const wrapS = /** @type {WrapCode} */ (WRAP_CODES.get(info.getWrapS()) ?? WRAP.repeat);
			const wrapT = /** @type {WrapCode} */ (WRAP_CODES.get(info.getWrapT()) ?? WRAP.repeat);
			for (const owner of owners)
				if (owner.propertyType === 'Material')
					found.push({
						material: /** @type {Material} */ (owner),
						slot,
						set,
						transform,
						wrapS,
						wrapT,
					});
		}
		if (found.length > 0) readers.set(texture, found);
	}
	return readers;
}

/**
 * The alpha rules of the materials that read each texture as their base color, or no entry for a
 * texture that no base color slot reads.
 *
 * @param {Document} doc
 * @returns {Map<Texture, AlphaRule[]>}
 */
export function baseColorAlpha(doc) {
	/** @type {Map<Texture, AlphaRule[]>} */
	const rules = new Map();
	for (const [texture, readers] of textureReaders(doc)) {
		const found = readers
			.filter((reader) => reader.slot === 'baseColorTexture')
			.map(({ material }) => ({
				mode: material.getAlphaMode(),
				cutoff: material.getAlphaCutoff(),
			}));
		if (found.length > 0) rules.set(texture, found);
	}
	return rules;
}

/**
 * The triangles that read each texture, by the sampler that reads them: for each material slot
 * that names the texture, the triangles of every primitive drawn with the material, through the
 * slot's texture coordinate set and texture transform. A texture that no triangle reads has no
 * entry. Read it before simplification and levels of detail cut or move triangles.
 *
 * @param {Document} doc
 * @param {ReadonlySet<Accessor>} [rounded] Streams to read as the 16-bit integers that the
 *   quantize step will store them in, as {@link storedCoverage} gives them. A group whose triangles
 *   rounding moves keeps their source values too.
 * @returns {Map<Texture, CoverageGroup[]>}
 */
export function textureCoverage(doc, rounded) {
	/** @type {Map<Material, Map<string, { uvs: Float32Array, unrounded?: Float32Array }>>} */
	const made = new Map();
	/**
	 * The triangles of a material's primitives through one set and transform, made once for all
	 * the maps that read them alike, and at the source's coordinates too when rounding moves them.
	 *
	 * @param {Material} material
	 * @param {number} set
	 * @param {{ offset: number[], rotation: number, scale: number[] }} t
	 */
	const trianglesOf = (material, set, t) => {
		const key = `${set} ${t.offset} ${t.rotation} ${t.scale}`;
		const byKey = made.get(material) ?? new Map();
		made.set(material, byKey);
		let found = byKey.get(key);
		if (!found) {
			const transform = transformOf(t);
			const primitives = primitivesOf(material);
			const uvs = sharedTriangles(primitives.map((p) => uvTriangles(p, set, transform, rounded)));
			const rounds = primitives.some((p) => {
				const uv = p.getAttribute(`TEXCOORD_${set}`);
				return uv !== null && rounded?.has(uv) === true;
			});
			const unrounded = rounds
				? sharedTriangles(primitives.map((p) => uvTriangles(p, set, transform)))
				: undefined;
			found = unrounded && !sameValues(unrounded, uvs) ? { uvs, unrounded } : { uvs };
			byKey.set(key, found);
		}
		return found;
	};
	/** @type {Map<Texture, CoverageGroup[]>} */
	const coverage = new Map();
	for (const [texture, readers] of textureReaders(doc)) {
		/** @type {CoverageGroup[]} */
		const groups = [];
		for (const { material, set, transform, wrapS, wrapT } of readers) {
			const triangles = trianglesOf(material, set, transform);
			if (triangles.uvs.length > 0) groups.push({ wrapS, wrapT, ...triangles });
		}
		if (groups.length > 0) coverage.set(texture, groups);
	}
	return coverage;
}

/**
 * True when two arrays hold the same values in the same order.
 *
 * @param {Float32Array} a
 * @param {Float32Array} b
 */
function sameValues(a, b) {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

/**
 * The triangles that read each texture, as {@link textureCoverage} gives them, at the texture
 * coordinates that the optimizer's output will store: the streams that the quantize step will
 * store in 16 bits are read rounded to them, and at their source values as well. Read it before
 * the optimizer changes the model.
 *
 * @param {Document} doc
 * @returns {Map<Texture, CoverageGroup[]>}
 */
export function storedCoverage(doc) {
	return textureCoverage(doc, roundedTexcoords(doc));
}

/** The properties between a material and a primitive that draws it as one of its variants. */
const VARIANT_LINKS = new Set(['Mapping', 'MappingList']);

/**
 * The primitives that draw a material: those that name it, and those that list it as one of
 * their material variants.
 *
 * @param {Material} material
 * @returns {Primitive[]}
 */
export function primitivesOf(material) {
	/** @type {Set<Primitive>} */
	const primitives = new Set();
	/** @type {Property[]} */
	let level = [material];
	const seen = new Set(level);
	while (level.length > 0) {
		/** @type {Property[]} */
		const next = [];
		for (const property of level)
			for (const parent of property.listParents()) {
				if (seen.has(parent)) continue;
				seen.add(parent);
				if (parent.propertyType === 'Primitive') primitives.add(/** @type {Primitive} */ (parent));
				else if (VARIANT_LINKS.has(parent.propertyType)) next.push(parent);
			}
		level = next;
	}
	return [...primitives];
}
