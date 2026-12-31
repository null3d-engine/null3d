// The bake: draws a mesh from every direction of an octahedral grid into the color atlas and the
// surface atlas that the cards read. The work runs on the CPU, so one bake gives the same two
// atlases on WebGPU and on WebGL2, and a picture test can hold both paths to one reference. The
// color atlas holds the unlit color, which the card material lights, and the surface atlas holds
// each point's normal in the picture's frame, its depth and its distance from the view's outline.
//
// The view of a cell looks from the cell's direction at the middle of the object's bounds, with the
// world's up kept upright. A point's normal comes from the mesh's own normals, and is stored in the
// picture's frame: across it, up it and toward the viewer. The card knows each view's direction, so
// it turns the normal back into the object's frame at draw time, and then by its own turn.
//
// A cell's picture fills a square atlas cell. The card stands on the object's origin and turns
// about the object's vertical axis, so every view centres on the middle of the bounds, which the
// card file stores as the middle's offset from the origin. The picture's width holds the object's
// widest horizontal reach from the middle's axis either way, and its height every point of the
// bounds from every view. `size` gives the width and the height of the object's top above its
// origin, and `room` how much taller the picture is than that height.

import { matchCover } from './cover';
import { frameDirection, type OctahedralAtlas } from './octahedral';
import { encodeImpostorSurface, normalByte, normalPart } from './surface';

export type { OctahedralAtlas } from './octahedral';
// A caller that measures a view's own figures, or picks a grid for a bake, reads the atlas's grid
// and its directions through this module, as the bake does, so the two agree on every cell.
export { frameDirection, octahedralAtlas } from './octahedral';

/**
 * A map that a bake samples: its pixels, four bytes a texel in the first row first, and the cell
 * that a part draws.
 *
 * @category api/impostors
 */
export interface ImpostorBakeMap {
	/** Texels across. */
	readonly width: number;
	/** Rows down. The first row is the texture's row at v = 0. */
	readonly height: number;
	/** Four bytes a texel, the first row first. */
	readonly data: Uint8Array | Uint8ClampedArray;
	/** The cell that the part samples, counted from the top left. The default is (0, 0). */
	readonly cell?: readonly [number, number];
	/** The cells across and down. The default is one by one. */
	readonly cells?: readonly [number, number];
	/** How many times the map repeats over the part's texture coordinates. The default is 1. */
	readonly tiles?: number;
	/** How a place past the map reads: clamp by default, or repeat. */
	readonly wrap?: 'clamp' | 'repeat';
}

/**
 * One part that a bake draws: its mesh arrays and what colors its surface.
 *
 * @category api/impostors
 */
export interface ImpostorBakePart {
	/** The vertices' positions, three numbers each, in the object's frame. */
	readonly positions: ArrayLike<number>;
	/** The vertices' normals, three numbers each. They are made where the part leaves them out. */
	readonly normals?: ArrayLike<number>;
	/** The vertices' texture coordinates, two numbers each, where a map is drawn. */
	readonly uvs?: ArrayLike<number>;
	/**
	 * The vertices' colors, three or four numbers each, linear. A fourth number is the vertex's
	 * coverage.
	 */
	readonly colors?: ArrayLike<number>;
	/** The triangles' vertices, three each. */
	readonly indices: ArrayLike<number>;
	/** The color map, in sRGB, that the part samples. Its alpha is not the coverage. */
	readonly color?: ImpostorBakeMap;
	/** The coverage map, linear: its blue holds the coverage. */
	readonly coverage?: ImpostorBakeMap;
	/** A linear color that multiplies the part's own color. The default is white. */
	readonly tint?: readonly [number, number, number];
	/** The coverage under which nothing draws. The default is 0.5. */
	readonly alphaCutoff?: number;
	/** True to draw both sides of the part's triangles and light the back ones. */
	readonly doubleSided?: boolean;
	/**
	 * The part's roughness, from 0 (a mirror) to 1 (fully matte), as its material's. The default
	 * is 1.
	 */
	readonly roughness?: number;
	/**
	 * The share of the part's diffuse light that passes through to its other side, from 0 to 1, as
	 * its material's `diffuseTransmission`. The default, 0, lets no light through.
	 */
	readonly diffuseTransmission?: number;
	/**
	 * The linear color of the light that passes through the part, as its material's. The default is
	 * white.
	 */
	readonly diffuseTransmissionColor?: readonly [number, number, number];
	/**
	 * The part's leaf-card records, four numbers each as the engine's plan gives them: the point
	 * that the vertex's card grows about, then the card's rank in the crown's card area, in parts
	 * of 65536. A bake with a `keep` share thins the cards exactly as the engine does, so the card
	 * shows the crown that the mesh shows at that share. A part without records draws whole.
	 */
	readonly records?: ArrayLike<number>;
	/**
	 * The smaller texture level that the part's maps are read at, 0 or more; the default is 0.
	 * The bake filters the color map in linear light and the coverage map in its own values, as
	 * the mesh's mipmapped maps are filtered. Bake at the level that the mesh's maps reach where
	 * it hands over to the card, so the card loses the thin leaves and the color detail that the
	 * small mesh has lost, rather than drawing the full-resolution crown. Each level of the coverage
	 * map is scaled up so that its cut keeps the share that the full map's cut keeps, as the asset tool
	 * scales the levels of a cut-out map; a plain average would lose the leaves.
	 */
	readonly mip?: number;
}

/**
 * What `bakeImpostorAtlas` takes: the grid, its cells' size, and the object.
 *
 * @category api/impostors
 */
export interface ImpostorBakeOptions {
	/** The cells across and down. A bake draws a view in every cell. */
	readonly atlas: OctahedralAtlas;
	/** The texels on each side of a cell, a whole number from 1. */
	readonly texels: number;
	/** The parts that the bake draws, in any order: the depth decides what shows. */
	readonly parts: readonly ImpostorBakePart[];
	/** The object's bounds in its own frame: the smallest corner. */
	readonly min: readonly [number, number, number];
	/** The object's bounds in its own frame: the largest corner. */
	readonly max: readonly [number, number, number];
	/**
	 * The samples on each side of a texel, a whole number from 1 to 8; the default is 1. Each texel
	 * keeps the mean color, normal and depth of the samples that the object covers, and the share of
	 * all its samples that the object covers as its coverage, so thin leaves and twigs smaller than a
	 * texel keep their share of the picture instead of showing or vanishing whole. A sample that a
	 * part's map covers past its cutoff counts whole, as the cut-out mesh draws it. At any number of
	 * samples, each view's texels then turn whole or empty, so that each part of the view keeps the
	 * object's cover there (`spreadCover`). An empty texel near the object takes the color, normal
	 * and depth of the nearest covered one with no coverage, so the card's edge keeps the object's
	 * color.
	 */
	readonly samples?: number;
	/**
	 * The share of the leaf cards to keep, from 0 to 1; the default is 1. A part with records
	 * thins by the engine's rule: the cards ranked under the share draw whole, the next ones
	 * shrink away over the band past it, and the kept cards grow about their anchors, so the
	 * crown keeps its cover. Bake at the share that the mesh shows where it hands over to the
	 * card, so the picture shows the same crown that the hand-over replaces. The bake draws the
	 * grown cards within the bounds that the caller gives.
	 */
	readonly keep?: number;
	/**
	 * How strongly the crown's own shading darkens the picture, from 0 (off) to 1; the default is 0.
	 * A texel darkens by the share of the hemisphere above its surface that the object itself blocks,
	 * so a leaf in the crown's middle darkens and one at its outside stays bright, as the mesh's own
	 * shading shows. A flat card otherwise reads its middle as bright as its rim.
	 */
	readonly occlusion?: number;
	/**
	 * How far each occlusion ray reaches, as a share of the radius of the sphere about the bounds'
	 * middle that holds the object; the default is 0.5. A shorter reach shades only the tight gaps,
	 * and a longer one shades a leaf that a neighbour far away covers.
	 */
	readonly occlusionReach?: number;
}

/**
 * The two atlases that a bake writes: the color in sRGB, with the normal's part toward the viewer in
 * alpha, and the
 * surface in linear color, as `createImpostors` takes them.
 *
 * @category api/impostors
 */
export interface ImpostorBake {
	/** The grid that the bake drew. */
	readonly atlas: OctahedralAtlas;
	/** The color atlas: its texels, and their grid. */
	readonly color: { width: number; height: number; data: Uint8Array };
	/** The surface atlas: its texels, and their grid. */
	readonly surface: { width: number; height: number; data: Uint8Array };
	/**
	 * The world size of one card's quad at scale 1: the width that holds the object's widest
	 * horizontal reach from the bounds' middle either way, and the height of its top above its
	 * origin. The card stands on the object's origin, where the mesh stands, and its picture's
	 * middle lies at `offset`.
	 */
	readonly size: readonly [number, number];
	/**
	 * How many times taller a view's picture is than `size`'s height, which holds the object from
	 * every view: `createImpostors` takes it as `room`.
	 */
	readonly room: number;
	/**
	 * The middle of the object's bounds in its own frame, where every view centres its picture.
	 * `createImpostors` takes it as `offset`, so a card whose mesh stands on its origin shows the
	 * picture where the mesh is, also when the crown leans off its trunk or reaches below the
	 * origin.
	 */
	readonly offset: readonly [number, number, number];
	/**
	 * The object's depth along a view, in world units: twice the farthest reach of its bounds from
	 * the view's middle. The surface atlas stores each point's depth over this distance in every
	 * view, with the card's plane at one half, and a card that receives shadows reads them where the
	 * depth puts the surface it shows.
	 */
	readonly depth: number;
	/**
	 * The roughness that the cards light with: the parts' roughness, each weighted by the share of
	 * the views that it covers. `createImpostors` takes it as `roughness`, so a crown of glossy
	 * leaves keeps their highlights on its card.
	 */
	readonly roughness: number;
	/**
	 * The light that the object's leaves let through, or undefined where no part lets any through.
	 * `createImpostors` takes it as `leafLight`, so a card seen against the sun glows as its mesh does.
	 */
	readonly leafLight?: ImpostorLeafLight;
}

/**
 * The light that passes through an object's leaves on its card, as a bake finds it from the parts.
 *
 * @category api/impostors
 */
export interface ImpostorLeafLight {
	/** The share of the leaves' diffuse light that passes through them, from 0 to 1. */
	readonly share: number;
	/** The linear color of the light that passes through. */
	readonly color: readonly [number, number, number];
	/**
	 * What tells the leaves from the wood by their color alone: the leaves' part of a point is this
	 * vector's dot product with the point's linear color over the sum of that color's channels, held
	 * within 0 to 1.
	 */
	readonly mask: readonly [number, number, number];
}

/** A part ready to draw: its arrays, its normals and its color's stride. */
interface Work {
	positions: ArrayLike<number>;
	normals: Float32Array;
	uvs: ArrayLike<number> | undefined;
	colors: ArrayLike<number> | undefined;
	colorStride: number;
	indices: ArrayLike<number>;
	color: ImpostorBakeMap | undefined;
	coverage: ImpostorBakeMap | undefined;
	tint: readonly [number, number, number];
	alphaCutoff: number;
	doubleSided: boolean;
	/** The roughness in 255ths, as each sample that the part covers stores it. */
	roughness: number;
	/** The share of the diffuse light that passes through the part, and its linear color. */
	through: number;
	throughColor: readonly [number, number, number];
}

/** The least variance of a color share within a group of texels, so flat colors have a spread. */
const LEAST_SPREAD = 1e-5;
/** The longest side of the atlas, checked before the bake allocates it. */
const MAX_SIDE = 4096;
/** The most samples on each side of a texel. */
const MAX_SAMPLES = 8;
/** The band past the keep share over which the cards that it drops shrink away, as its share. */
const CARD_BAND = 0.3;
/** The share of the band's cards' cover that the kept cards grow to hold, from the engine's rule. */
const CARD_BAND_COVER = 0.3714;
/** A card record's rank counts in parts of this many, so a 16-bit integer holds it. */
const CARD_RANK_SCALE = 65536;

/** The smoothstep of the shaders: smooth from 0 at `edge0` to 1 at `edge1`. */
function smoothstep(edge0: number, edge1: number, x: number): number {
	if (!(edge1 > edge0)) return x < edge0 ? 0 : 1;
	const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
	return t * t * (3 - 2 * t);
}

/**
 * The engine's leaf-card thinning, on the CPU: each card's rank against the keep share, then the
 * kept cards grown about their anchors by the root of the cover that the share drops. The result
 * is the mesh that the engine draws at that share, so a bake of it shows the same crown.
 */
function thinnedPositions(
	positions: ArrayLike<number>,
	records: ArrayLike<number>,
	keep: number,
): Float32Array {
	const vertices = positions.length / 3;
	const out = Float32Array.from(positions);
	const gone = keep / (1 - CARD_BAND);
	const cover = Math.min(1, keep + CARD_BAND_COVER * (Math.min(gone, 1) - keep));
	const grow = 1 / Math.sqrt(Math.max(cover, 1e-4));
	for (let i = 0; i < vertices; i++) {
		const at = i * 4;
		const rank = (records[at + 3] as number) / CARD_RANK_SCALE;
		const scale = (1 - smoothstep(keep, gone, rank)) * grow;
		for (let k = 0; k < 3; k++) {
			const anchor = records[at + k] as number;
			out[i * 3 + k] = anchor + ((positions[i * 3 + k] as number) - anchor) * scale;
		}
	}
	return out;
}

/** Scratch for one bake, so the loops allocate nothing. */
interface Scratch {
	readonly x: Float32Array;
	readonly y: Float32Array;
	readonly z: Float32Array;
	readonly sample: Uint8Array;
	readonly rgb: [number, number, number];
}

/**
 * Draws `parts` from every cell of `atlas` into the color and surface atlases, which it returns.
 *
 * The bake is arithmetic over the arrays. It gives the same pixels on every device, so both GPU
 * paths draw one card.
 *
 * @param options The grid, the cells' size and the parts.
 * @returns The two atlases and the size of a card.
 * @category api/impostors
 */
export function bakeImpostorAtlas(options: ImpostorBakeOptions): ImpostorBake {
	const {
		atlas,
		texels,
		parts,
		min,
		max,
		samples = 1,
		keep = 1,
		occlusion = 0,
		occlusionReach = 0.5,
	} = options;
	if (!(Number.isInteger(atlas.columns) && atlas.columns >= 1))
		throw new RangeError(
			`bakeImpostorAtlas() got ${atlas.columns} columns, not a whole number from 1.`,
		);
	if (!(Number.isInteger(atlas.rows) && atlas.rows >= 1))
		throw new RangeError(`bakeImpostorAtlas() got ${atlas.rows} rows, not a whole number from 1.`);
	if (!(Number.isInteger(texels) && texels >= 1))
		throw new RangeError(
			`bakeImpostorAtlas() got ${texels} texels a cell, not a whole number from 1.`,
		);
	if (!(Number.isInteger(samples) && samples >= 1 && samples <= MAX_SAMPLES))
		throw new RangeError(
			`bakeImpostorAtlas() got ${samples} samples a side, not a whole number from 1 to ${MAX_SAMPLES}.`,
		);
	if (!(keep > 0 && keep <= 1))
		throw new RangeError(
			`bakeImpostorAtlas() got a keep of ${keep}. Give the share of the leaf cards to keep, past 0 and up to 1.`,
		);
	if (!(occlusion >= 0 && occlusion <= 1))
		throw new RangeError(
			`bakeImpostorAtlas() got an occlusion of ${occlusion}. Give the strength of the crown's shading, from 0 to 1.`,
		);
	if (!(Number.isFinite(occlusionReach) && occlusionReach > 0))
		throw new RangeError(
			`bakeImpostorAtlas() got an occlusion reach of ${occlusionReach}. Give a length past 0, as a share of the object's radius.`,
		);
	if (parts.length === 0)
		throw new RangeError('bakeImpostorAtlas() got no parts. Give at least one.');
	for (let axis = 0; axis < 3; axis++)
		if (!((max[axis] as number) >= (min[axis] as number)))
			throw new RangeError(
				`bakeImpostorAtlas() got a max below the min on axis ${axis}. Give a max at or above the min.`,
			);
	if (!(max[1] > min[1]))
		throw new RangeError(
			'bakeImpostorAtlas() got bounds of no height. A card stands on the object, so give it a height.',
		);
	const width = atlas.columns * texels;
	const height = atlas.rows * texels;
	if (width > MAX_SIDE || height > MAX_SIDE)
		throw new RangeError(
			`bakeImpostorAtlas() would write a ${width} by ${height} atlas, past ${MAX_SIDE} texels a side.`,
		);
	if (!(max[1] > 0))
		throw new RangeError(
			'bakeImpostorAtlas() got bounds that lie below the object’s origin. A card stands on the origin, as its mesh does, so give an object that reaches above it.',
		);
	// The card stands on the object's origin and turns about its vertical axis, as the mesh does, so
	// every view centres on the middle of the bounds, which the card places by its offset.
	const top = max[1];
	const center: [number, number, number] = [
		(min[0] + max[0]) / 2,
		(min[1] + max[1]) / 2,
		(min[2] + max[2]) / 2,
	];
	// The widest horizontal reach of the bounds from the middle's vertical axis, which the card's
	// width holds.
	const reach = Math.max(Math.hypot((max[0] - min[0]) / 2, (max[2] - min[2]) / 2), 1e-6);
	// The radius of the sphere about the view's middle that holds the bounds. Every view's picture
	// is that sphere's height, so no view cuts the object, and every view stores depth over its
	// width, so a stored depth of one half lies on the card's plane in every view and one figure
	// turns the stored depth back into world units.
	const radius = Math.hypot(reach, (max[1] - min[1]) / 2);
	const works = parts.map((part) => work(part, keep));
	// The views draw at the samples' grid, which `resolve` then folds into the atlas's texels.
	const fine = texels * samples;
	const fineWidth = width * samples;
	const fineHeight = height * samples;
	const color = new Uint8Array(fineWidth * fineHeight * 4);
	const surface = new Uint8Array(fineWidth * fineHeight * 4);
	// The bytes of the normals' parts toward the viewer, which go into the color atlas's alpha once
	// the coverage that the alpha holds until then is stored as the outline.
	const facing = new Uint8Array(fineWidth * fineHeight);
	const depth = new Float32Array(fineWidth * fineHeight);
	const roughness = new Uint8Array(fineWidth * fineHeight);
	/** The part that each covered sample shows, as its index and one. */
	const shown = new Uint16Array(fineWidth * fineHeight);
	const direction: [number, number, number] = [0, 0, 0];
	const right: [number, number, number] = [0, 0, 0];
	const up: [number, number, number] = [0, 0, 0];
	const scratch: Scratch = {
		x: new Float32Array(3),
		y: new Float32Array(3),
		z: new Float32Array(3),
		sample: new Uint8Array(4),
		rgb: [0, 0, 0],
	};
	for (let frame = 0; frame < atlas.columns * atlas.rows; frame++) {
		frameDirection(frame, atlas, direction);
		viewFrame(direction, right, up);
		const left = (frame % atlas.columns) * fine;
		// The first cell is the top left, and the atlas's first row of texels is at v = 0.
		const bottom = (atlas.rows - 1 - Math.floor(frame / atlas.columns)) * fine;
		for (let row = 0; row < fine; row++)
			depth.fill(
				-Number.POSITIVE_INFINITY,
				(bottom + row) * fineWidth + left,
				(bottom + row) * fineWidth + left + fine,
			);
		const cell: Cell = {
			width: fineWidth,
			left,
			bottom,
			texels: fine,
			center,
			reach,
			pictureHeight: 2 * radius,
			near: radius,
			span: 2 * radius,
		};
		for (const [index, part] of works.entries())
			draw(
				part,
				index + 1,
				cell,
				direction,
				right,
				up,
				depth,
				color,
				surface,
				facing,
				roughness,
				shown,
				scratch,
			);
	}
	const resolved =
		samples === 1
			? { color, surface, facing }
			: resolve(color, surface, facing, depth, width, height, samples);
	if (occlusion > 0)
		occlude(
			resolved.color,
			resolved.surface,
			resolved.facing,
			width,
			atlas,
			texels,
			center,
			reach,
			2 * radius,
			radius,
			2 * radius,
			buildOccluders(works),
			occlusion,
			occlusionReach * radius,
			radius * OCCLUSION_BIAS,
		);
	const leafLight = leafLightOf(works, shown, resolved.color, width, height, samples);
	for (let bottom = 0; bottom < height; bottom += texels)
		for (let left = 0; left < width; left += texels) {
			spreadCover(resolved.color, resolved.surface, width, left, bottom, texels);
			storeOutline(resolved.color, resolved.surface, resolved.facing, width, left, bottom, texels);
		}
	matchCover(resolved.surface, atlas, texels, outlineRange(texels), reach / radius);
	return {
		atlas,
		color: { width, height, data: resolved.color },
		surface: { width, height, data: resolved.surface },
		size: [2 * reach, top],
		room: (2 * radius) / top,
		depth: 2 * radius,
		offset: center,
		roughness: meanRoughness(roughness, depth),
		...(leafLight && { leafLight }),
	};
}

/** How many samples each part covers in every view, the first part first. */
function partCovers(shown: Uint16Array, parts: number): Float64Array {
	const covers = new Float64Array(parts + 1);
	for (const part of shown) covers[part] = (covers[part] as number) + 1;
	return covers.subarray(1);
}

/**
 * The light that the parts let through, each weighted by the share of the views that it covers, and
 * the vector that tells their texels from the other parts' by color.
 *
 * The vector is Fisher's linear discriminant between the two groups of texels, over the red and green
 * shares of each texel's linear color. The shares leave the brightness out, so the crown's own
 * shading does not move a leaf toward the wood. A texel that shows both groups takes no side.
 */
function leafLightOf(
	works: readonly Work[],
	shown: Uint16Array,
	color: Uint8Array,
	width: number,
	height: number,
	samples: number,
): ImpostorLeafLight | undefined {
	const covers = partCovers(shown, works.length);
	let covered = 0;
	let share = 0;
	const tint: [number, number, number] = [0, 0, 0];
	works.forEach((part, index) => {
		if (part.through === 0) return;
		const cover = covers[index] as number;
		covered += cover;
		share += cover * part.through;
		for (let k = 0; k < 3; k++)
			tint[k] = (tint[k] as number) + cover * part.through * (part.throughColor[k] as number);
	});
	if (share === 0) return undefined;
	// The groups' counts, their sums of the red and green shares, the sums' products, and the sums of
	// what the color bytes' rounding may move a share by.
	const groups = [new Float64Array(7), new Float64Array(7)] as const;
	const fineWidth = width * samples;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			let leaves = 0;
			let wood = 0;
			for (let sy = 0; sy < samples; sy++)
				for (let sx = 0; sx < samples; sx++) {
					const part = shown[(y * samples + sy) * fineWidth + x * samples + sx] as number;
					if (part === 0) continue;
					if ((works[part - 1] as Work).through > 0) leaves++;
					else wood++;
				}
			if (leaves > 0 === wood > 0) continue;
			const at = (y * width + x) * 4;
			const [red8, green8, blue8] = [color[at], color[at + 1], color[at + 2]] as [
				number,
				number,
				number,
			];
			const r = srgbToLinear(red8 / 255);
			const g = srgbToLinear(green8 / 255);
			const sum = r + g + srgbToLinear(blue8 / 255);
			if (sum === 0) continue;
			const rounding = (halfByte(red8) + halfByte(green8) + halfByte(blue8)) / sum;
			const red = r / sum;
			const green = g / sum;
			const group = groups[leaves > 0 ? 0 : 1];
			[1, red, green, red * red, red * green, green * green, rounding].forEach((value, k) => {
				group[k] = (group[k] as number) + value;
			});
		}
	return {
		share: share / covered,
		color: [tint[0] / share, tint[1] / share, tint[2] / share],
		mask: colorMask(groups[0], groups[1]),
	};
}

/** The linear light by which the rounding of an sRGB byte may move its color. */
function halfByte(value: number): number {
	return srgbToLinear((value + 0.5) / 255) - srgbToLinear(value / 255);
}

/**
 * The mask of `leafLightOf` from the two groups' sums. Groups whose mean colors lie closer than the
 * color bytes' rounding may move them have one color, so every texel counts as a leaf.
 */
function colorMask(leaves: Float64Array, wood: Float64Array): [number, number, number] {
	const [n = 0, red = 0, green = 0, rr = 0, rg = 0, gg = 0, off = 0] = leaves;
	const [m = 0, woodRed = 0, woodGreen = 0, wrr = 0, wrg = 0, wgg = 0, woodOff = 0] = wood;
	if (n === 0 || m === 0) return [1, 1, 1];
	const [ar, ag] = [red / n, green / n];
	const [br, bg] = [woodRed / m, woodGreen / m];
	if (Math.hypot(ar - br, ag - bg) <= off / n + woodOff / m) return [1, 1, 1];
	// The spread within the groups, each group weighted alike. The floor keeps two flat colors apart.
	const a = (rr / n - ar * ar + wrr / m - br * br) / 2 + LEAST_SPREAD;
	const b = (rg / n - ar * ag + wrg / m - br * bg) / 2;
	const c = (gg / n - ag * ag + wgg / m - bg * bg) / 2 + LEAST_SPREAD;
	const det = a * c - b * b;
	const x = (c * (ar - br) - b * (ag - bg)) / det;
	const y = (a * (ag - bg) - b * (ar - br)) / det;
	const apart = x * (ar - br) + y * (ag - bg);
	if (!(apart > 0)) return [1, 1, 1];
	// The mask rises from the wood's colors to the leaves' between points one spread from each mean,
	// or nearer the means where the groups lie close together.
	const margin = Math.min(Math.sqrt(apart), apart / 4);
	const from = x * br + y * bg + margin;
	const scale = 1 / (apart - 2 * margin);
	return [(x - from) * scale, (y - from) * scale, -from * scale];
}

/** The atlases as the bake works on them, with the coverage in the color's alpha. */
interface Texels {
	color: Uint8Array;
	surface: Uint8Array;
	/** The byte of each texel's normal toward the viewer. */
	facing: Uint8Array;
}

/** Reads the normal of texel `texel`, in its picture's frame, into `out`. */
function readNormal(
	surface: Uint8Array,
	facing: Uint8Array,
	texel: number,
	out: [number, number, number],
): void {
	out[0] = normalPart(surface[texel * 4] as number);
	out[1] = normalPart(surface[texel * 4 + 1] as number);
	out[2] = normalPart(facing[texel] as number);
}

/** The mean roughness of the samples that the object covers in every view, or 1 for none. */
function meanRoughness(roughness: Uint8Array, depth: Float32Array): number {
	let sum = 0;
	let covered = 0;
	for (let at = 0; at < depth.length; at++)
		if ((depth[at] as number) > Number.NEGATIVE_INFINITY) {
			sum += roughness[at] as number;
			covered++;
		}
	return covered === 0 ? 1 : sum / (covered * 255);
}

/**
 * Folds each square of `samples` by `samples` drawn texels into one texel of the atlas. A texel
 * keeps the linear mean color, the mean normal and the mean depth of the samples that the object
 * covers, and the share of all its samples that the object covers as its coverage. The mean normal
 * is shorter the more the samples' normals differ.
 */
function resolve(
	color: Uint8Array,
	surface: Uint8Array,
	facing: Uint8Array,
	depth: Float32Array,
	width: number,
	height: number,
	samples: number,
): Texels {
	const outColor = new Uint8Array(width * height * 4);
	const outSurface = new Uint8Array(width * height * 4);
	const outFacing = new Uint8Array(width * height);
	const fineWidth = width * samples;
	const all = samples * samples;
	const normal: [number, number, number] = [0, 0, 0];
	const sum: [number, number, number] = [0, 0, 0];
	const out = new Uint8Array(4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			let covered = 0;
			let r = 0;
			let g = 0;
			let b = 0;
			let far = 0;
			sum[0] = 0;
			sum[1] = 0;
			sum[2] = 0;
			for (let sy = 0; sy < samples; sy++)
				for (let sx = 0; sx < samples; sx++) {
					const at = (y * samples + sy) * fineWidth + x * samples + sx;
					if (!((depth[at] as number) > Number.NEGATIVE_INFINITY)) continue;
					const t4 = at * 4;
					covered++;
					r += srgbToLinear((color[t4] as number) / 255);
					g += srgbToLinear((color[t4 + 1] as number) / 255);
					b += srgbToLinear((color[t4 + 2] as number) / 255);
					readNormal(surface, facing, at, normal);
					sum[0] += normal[0];
					sum[1] += normal[1];
					sum[2] += normal[2];
					far += (surface[t4 + 2] as number) / 255;
				}
			if (covered === 0) continue;
			const t4 = (y * width + x) * 4;
			outColor[t4] = linearToSrgb(r / covered);
			outColor[t4 + 1] = linearToSrgb(g / covered);
			outColor[t4 + 2] = linearToSrgb(b / covered);
			outColor[t4 + 3] = Math.round((covered / all) * 255);
			encodeImpostorSurface(
				[sum[0] / covered, sum[1] / covered, sum[2] / covered],
				far / covered,
				covered / all,
				out,
			);
			outSurface.set(out, t4);
			outFacing[y * width + x] = normalByte(sum[2] / covered);
		}
	return { color: outColor, surface: outSurface, facing: outFacing };
}

/** The rays that one texel casts, spread evenly over the hemisphere about its normal. */
const OCCLUSION_SAMPLES = 8;
/** The golden angle, which spaces the rays' headings around the normal. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/**
 * The shelf that a ray starts beyond the surface, as a share of the object's radius. The surface
 * atlas stores depth in a byte, so a rebuilt point can sit just behind its triangle; the shelf and
 * the nearest hit that counts clear the point's own surface.
 */
const OCCLUSION_BIAS = 2 / 255;
/** The most triangles in one leaf of the occluders' tree. */
const OCCLUDER_LEAF = 4;

/**
 * The rays that a texel casts, in the frame about its normal: a cosine-weighted spread over the
 * hemisphere, so a ray that stands more upright counts for more of the sky that it samples.
 */
const OCCLUSION_RAYS = Array.from({ length: OCCLUSION_SAMPLES }, (_, i) => {
	const u = (i + 0.5) / OCCLUSION_SAMPLES;
	const across = Math.sqrt(u);
	const angle = i * GOLDEN_ANGLE;
	return [Math.cos(angle) * across, Math.sin(angle) * across, Math.sqrt(1 - u)] as const;
});

/** The stack that one ray's walk through the tree uses, so a texel's rays allocate nothing. */
const RAY_STACK = new Int32Array(64);

/** The parts' triangles in one tree: a leaf holds a few triangles, and a branch the box around it. */
interface Occluders {
	/** The parts that the triangles come from, so a hit reads a cut-out leaf's coverage. */
	readonly parts: readonly Work[];
	/** Nine numbers a triangle: its three corners. */
	readonly triangles: Float32Array;
	/** The part of each triangle. */
	readonly partOf: Int32Array;
	/** The three vertices of each triangle, in its part's arrays. */
	readonly vertices: Int32Array;
	/** The triangle each leaf's run names, so a branch's and a leaf's runs stay disjoint. */
	readonly order: Int32Array;
	/** Six numbers a node: its box's smallest and largest corner. */
	readonly boxes: Float32Array;
	/** The right child of a branch, or -1 for a leaf. */
	readonly left: Int32Array;
	/** The other child of a branch, or -1 for a leaf. */
	readonly right: Int32Array;
	/** The first triangle of a leaf's run in `order`, or -1 for a branch. */
	readonly first: Int32Array;
	/** How many triangles a leaf's run holds. */
	readonly counts: Int32Array;
}

/**
 * Gathers every part's triangles into one tree, so an occlusion ray tests the few that its segment
 * can meet instead of every triangle of the crown. The build splits each range at the median of the
 * triangles' middles along its longest side, which keeps the tree shallow for a crown of scattered
 * leaves as well as for a solid trunk.
 */
function buildOccluders(works: readonly Work[]): Occluders {
	let total = 0;
	for (const part of works) total += part.indices.length / 3;
	const triangles = new Float32Array(total * 9);
	const middles = new Float32Array(total * 3);
	const partOf = new Int32Array(total);
	const vertices = new Int32Array(total * 3);
	const order = new Int32Array(total);
	let at = 0;
	for (let p = 0; p < works.length; p++) {
		const part = works[p] as Work;
		const { positions, indices } = part;
		for (let t = 0; t < indices.length; t += 3) {
			partOf[at] = p;
			for (let k = 0; k < 3; k++) {
				const index = indices[t + k] as number;
				const vertex = index * 3;
				const corner = at * 9 + k * 3;
				vertices[at * 3 + k] = index;
				for (let axis = 0; axis < 3; axis++) {
					const value = positions[vertex + axis] as number;
					triangles[corner + axis] = value;
					middles[at * 3 + axis] = (middles[at * 3 + axis] as number) + value / 3;
				}
			}
			order[at] = at;
			at++;
		}
	}
	const nodes = total * 2 + 1;
	const boxes = new Float32Array(nodes * 6);
	const left = new Int32Array(nodes).fill(-1);
	const right = new Int32Array(nodes).fill(-1);
	const first = new Int32Array(nodes).fill(-1);
	const counts = new Int32Array(nodes);
	let used = 0;
	const build = (start: number, end: number): number => {
		const node = used++;
		const box = node * 6;
		if (start === end) {
			boxes[box] = 0;
			boxes[box + 1] = 0;
			boxes[box + 2] = 0;
			boxes[box + 3] = 0;
			boxes[box + 4] = 0;
			boxes[box + 5] = 0;
			first[node] = start;
			return node;
		}
		let minX = Number.POSITIVE_INFINITY;
		let minY = Number.POSITIVE_INFINITY;
		let minZ = Number.POSITIVE_INFINITY;
		let maxX = Number.NEGATIVE_INFINITY;
		let maxY = Number.NEGATIVE_INFINITY;
		let maxZ = Number.NEGATIVE_INFINITY;
		for (let i = start; i < end; i++) {
			const corner = (order[i] as number) * 9;
			for (let k = 0; k < 3; k++) {
				const x = triangles[corner + k * 3] as number;
				const y = triangles[corner + k * 3 + 1] as number;
				const z = triangles[corner + k * 3 + 2] as number;
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (z < minZ) minZ = z;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
				if (z > maxZ) maxZ = z;
			}
		}
		boxes[box] = minX;
		boxes[box + 1] = minY;
		boxes[box + 2] = minZ;
		boxes[box + 3] = maxX;
		boxes[box + 4] = maxY;
		boxes[box + 5] = maxZ;
		if (end - start <= OCCLUDER_LEAF) {
			first[node] = start;
			counts[node] = end - start;
			return node;
		}
		const ex = maxX - minX;
		const ey = maxY - minY;
		const ez = maxZ - minZ;
		const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
		order
			.subarray(start, end)
			.sort((a, b) => (middles[a * 3 + axis] as number) - (middles[b * 3 + axis] as number));
		const middle = (start + end) >> 1;
		left[node] = build(start, middle);
		right[node] = build(middle, end);
		return node;
	};
	build(0, total);
	return { parts: works, triangles, partOf, vertices, order, boxes, left, right, first, counts };
}

/**
 * True when the segment from `origin` along `direction` of length `reach` meets one of the tree's
 * triangles past `bias`. A hit at the segment's own start is the surface itself, not shelter.
 */
function occluded(
	occluders: Occluders,
	origin: readonly [number, number, number],
	direction: readonly [number, number, number],
	reach: number,
	bias: number,
): boolean {
	const { parts, triangles, partOf, vertices, order, boxes, left, right, first, counts } =
		occluders;
	const ox = origin[0];
	const oy = origin[1];
	const oz = origin[2];
	const dx = direction[0];
	const dy = direction[1];
	const dz = direction[2];
	const stack = RAY_STACK;
	let top = 0;
	stack[top++] = 0;
	while (top > 0) {
		const node = stack[--top] as number;
		const box = node * 6;
		let near = 0;
		let far = reach;
		let missed = false;
		for (let axis = 0; axis < 3; axis++) {
			const d = direction[axis] as number;
			const low = (boxes[box + axis] as number) - (origin[axis] as number);
			const high = (boxes[box + 3 + axis] as number) - (origin[axis] as number);
			if (Math.abs(d) < 1e-12) {
				if (low > 0 || high < 0) {
					missed = true;
					break;
				}
				continue;
			}
			let a = low / d;
			let b = high / d;
			if (a > b) {
				const swap = a;
				a = b;
				b = swap;
			}
			if (a > near) near = a;
			if (b < far) far = b;
			if (near > far) {
				missed = true;
				break;
			}
		}
		if (missed) continue;
		const start = first[node] as number;
		if (start >= 0) {
			const end = start + (counts[node] as number);
			for (let i = start; i < end; i++) {
				const triangle = order[i] as number;
				const at = triangle * 9;
				const ax = triangles[at] as number;
				const ay = triangles[at + 1] as number;
				const az = triangles[at + 2] as number;
				const e1x = (triangles[at + 3] as number) - ax;
				const e1y = (triangles[at + 4] as number) - ay;
				const e1z = (triangles[at + 5] as number) - az;
				const e2x = (triangles[at + 6] as number) - ax;
				const e2y = (triangles[at + 7] as number) - ay;
				const e2z = (triangles[at + 8] as number) - az;
				const px = dy * e2z - dz * e2y;
				const py = dz * e2x - dx * e2z;
				const pz = dx * e2y - dy * e2x;
				const det = e1x * px + e1y * py + e1z * pz;
				if (Math.abs(det) < 1e-12) continue;
				const inverse = 1 / det;
				const tx = ox - ax;
				const ty = oy - ay;
				const tz = oz - az;
				const u = (tx * px + ty * py + tz * pz) * inverse;
				if (u < 0 || u > 1) continue;
				const qx = ty * e1z - tz * e1y;
				const qy = tz * e1x - tx * e1z;
				const qz = tx * e1y - ty * e1x;
				const v = (dx * qx + dy * qy + dz * qz) * inverse;
				if (v < 0 || u + v > 1) continue;
				const t = (e2x * qx + e2y * qy + e2z * qz) * inverse;
				if (!(t > bias && t <= reach)) continue;
				// A cut-out leaf lets the ray through its clear texels, as the mesh's own leaves do.
				const part = parts[partOf[triangle] as number] as Work;
				const ia = vertices[triangle * 3] as number;
				const ib = vertices[triangle * 3 + 1] as number;
				const ic = vertices[triangle * 3 + 2] as number;
				const w0 = 1 - u - v;
				let coverage = 1;
				if (part.colors !== undefined && part.colorStride === 4)
					coverage =
						(part.colors[ia * 4 + 3] as number) * w0 +
						(part.colors[ib * 4 + 3] as number) * u +
						(part.colors[ic * 4 + 3] as number) * v;
				if (part.color !== undefined && part.coverage !== undefined && part.uvs !== undefined)
					coverage = sampleMapBlue(
						part.coverage,
						(part.uvs[ia * 2] as number) * w0 +
							(part.uvs[ib * 2] as number) * u +
							(part.uvs[ic * 2] as number) * v,
						(part.uvs[ia * 2 + 1] as number) * w0 +
							(part.uvs[ib * 2 + 1] as number) * u +
							(part.uvs[ic * 2 + 1] as number) * v,
					);
				if (coverage >= part.alphaCutoff) return true;
			}
		} else {
			stack[top++] = left[node] as number;
			stack[top++] = right[node] as number;
		}
	}
	return false;
}

/**
 * Darkens each covered texel of every view by the share of the hemisphere above its surface that
 * the object blocks, so the crown's middle falls away from its rim as the mesh's own shading shows.
 * A texel's surface point and normal come from the cell's frame and the surface atlas, and a fixed
 * spread of rays about the normal tests the parts' triangles. The colour is stored in sRGB, so the
 * shading multiplies it in linear light. Coverage stays as it was.
 */
function occlude(
	color: Uint8Array,
	surface: Uint8Array,
	facing: Uint8Array,
	width: number,
	atlas: OctahedralAtlas,
	texels: number,
	center: readonly [number, number, number],
	reach: number,
	pictureHeight: number,
	near: number,
	span: number,
	occluders: Occluders,
	strength: number,
	rayLength: number,
	bias: number,
): void {
	const direction: [number, number, number] = [0, 0, 0];
	const right: [number, number, number] = [0, 0, 0];
	const up: [number, number, number] = [0, 0, 0];
	const normal: [number, number, number] = [0, 0, 0];
	const stored: [number, number, number] = [0, 0, 0];
	const point: [number, number, number] = [0, 0, 0];
	const ray: [number, number, number] = [0, 0, 0];
	for (let frame = 0; frame < atlas.columns * atlas.rows; frame++) {
		frameDirection(frame, atlas, direction);
		viewFrame(direction, right, up);
		const left = (frame % atlas.columns) * texels;
		const bottom = (atlas.rows - 1 - Math.floor(frame / atlas.columns)) * texels;
		for (let y = bottom; y < bottom + texels; y++) {
			const upPlace = (y - bottom + 0.5) / texels;
			for (let x = left; x < left + texels; x++) {
				const at = (y * width + x) * 4;
				if ((color[at + 3] as number) === 0) continue;
				const across = ((x - left + 0.5) / texels) * 2 - 1;
				const depth = (surface[at + 2] as number) / 255;
				const z = near - depth * span;
				for (let axis = 0; axis < 3; axis++)
					point[axis] =
						(center[axis] as number) +
						(right[axis] as number) * across * reach +
						(up[axis] as number) * (upPlace - 0.5) * pictureHeight +
						(direction[axis] as number) * z;
				readNormal(surface, facing, y * width + x, stored);
				const length = Math.hypot(stored[0], stored[1], stored[2]) || 1;
				for (let axis = 0; axis < 3; axis++)
					normal[axis] =
						((right[axis] as number) * stored[0] +
							(up[axis] as number) * stored[1] +
							(direction[axis] as number) * stored[2]) /
						length;
				// Start the rays beyond the stored surface, whose depth rounds to a byte.
				for (let axis = 0; axis < 3; axis++)
					point[axis] = (point[axis] as number) + (normal[axis] as number) * bias;
				// An orthonormal frame about the normal, from Duff and others' branchless build.
				const sign = normal[2] >= 0 ? 1 : -1;
				const a = -1 / (sign + normal[2]);
				const diagonal = normal[0] * normal[1] * a;
				const tanX = 1 + sign * normal[0] * normal[0] * a;
				const tanY = sign * diagonal;
				const tanZ = -sign * normal[0];
				const bitX = diagonal;
				const bitY = sign + normal[1] * normal[1] * a;
				const bitZ = -normal[1];
				let hits = 0;
				for (let k = 0; k < OCCLUSION_SAMPLES; k++) {
					const [acrossRay, upRay, outRay] = OCCLUSION_RAYS[k] as readonly [number, number, number];
					ray[0] = tanX * acrossRay + bitX * upRay + normal[0] * outRay;
					ray[1] = tanY * acrossRay + bitY * upRay + normal[1] * outRay;
					ray[2] = tanZ * acrossRay + bitZ * upRay + normal[2] * outRay;
					if (occluded(occluders, point, ray, rayLength, bias)) hits++;
				}
				if (hits === 0) continue;
				const shade = 1 - strength * (hits / OCCLUSION_SAMPLES);
				for (let channel = 0; channel < 3; channel++)
					color[at + channel] = linearToSrgb(
						srgbToLinear((color[at + channel] as number) / 255) * shade,
					);
			}
		}
	}
}

/**
 * How far from the outline a view stores distances, as a share of the view's side. The card blends
 * the distances of its views, so an outline can move this far from one view to the next.
 */
const OUTLINE_REACH = 1 / 8;

/** The texels each way from the outline over which a view stores distances. */
function outlineRange(texels: number): number {
	return Math.max(texels * OUTLINE_REACH, 2);
}

/**
 * The steps of the plastic number's two-dimensional sequence (Roberts' R2), which spreads the
 * thresholds of neighbouring texels evenly from 0 to 1.
 */
const SPREAD_X = 0.7548776662466927;
const SPREAD_Y = 0.5698402909980532;

/**
 * Turns one view's coverage into whole texels. A texel stays covered when its coverage passes a
 * threshold that an even sequence spreads over the view, and is empty otherwise, with its color
 * kept. So each part of the view keeps the object's cover there: a sparse rim stays a scatter of
 * texels as wide as the object, and a dense core keeps its gaps. A card that cuts out at one half
 * or fades by alpha to coverage then covers the share of each part that the object does, where a
 * texel the object covers only in part would draw whole or not at all. Every view takes the same
 * thresholds, so a texel that two views cover alike draws alike in both.
 */
export function spreadCover(
	color: Uint8Array,
	surface: Uint8Array,
	width: number,
	left: number,
	bottom: number,
	texels: number,
): void {
	for (let y = 0; y < texels; y++)
		for (let x = 0; x < texels; x++) {
			const t4 = ((bottom + y) * width + left + x) * 4 + 3;
			const coverage = color[t4] as number;
			if (coverage === 0 || coverage === 255) continue;
			const threshold = 255 * ((0.5 + x * SPREAD_X + y * SPREAD_Y) % 1);
			const kept = coverage > threshold ? 255 : 0;
			color[t4] = kept;
			surface[t4] = kept;
		}
}

/**
 * The nearest covered texel of each texel of one view, as an index into the view, or -1 for a view
 * with none. It walks each column for the nearest covered row, then takes the lower envelope of
 * the squared distances along each row (Felzenszwalb and Huttenlocher, 2012), so its time grows
 * with the texels alone.
 */
function nearestCovered(covered: (x: number, y: number) => boolean, texels: number): Int32Array {
	const rows = new Int32Array(texels * texels).fill(-1);
	for (let x = 0; x < texels; x++) {
		for (let y = 0; y < texels; y++)
			rows[y * texels + x] = covered(x, y)
				? y
				: y > 0
					? (rows[(y - 1) * texels + x] as number)
					: -1;
		for (let y = texels - 2; y >= 0; y--) {
			const here = rows[y * texels + x] as number;
			const below = rows[(y + 1) * texels + x] as number;
			if (below >= 0 && (here < 0 || below - y < y - here)) rows[y * texels + x] = below;
		}
	}
	const nearest = new Int32Array(texels * texels).fill(-1);
	/** The columns whose parabolas make the envelope, and where each one starts to be the lowest. */
	const columns = new Int32Array(texels);
	const starts = new Float64Array(texels);
	for (let y = 0; y < texels; y++) {
		const row = y * texels;
		const height = (x: number) => ((rows[row + x] as number) - y) ** 2 + x * x;
		let count = 0;
		for (let x = 0; x < texels; x++) {
			if ((rows[row + x] as number) < 0) continue;
			let start = Number.NEGATIVE_INFINITY;
			while (count > 0) {
				const last = columns[count - 1] as number;
				start = (height(x) - height(last)) / (2 * (x - last));
				if (start > (starts[count - 1] as number)) break;
				count--;
				start = Number.NEGATIVE_INFINITY;
			}
			columns[count] = x;
			starts[count] = start;
			count++;
		}
		for (let x = 0, at = 0; count > 0 && x < texels; x++) {
			while (at + 1 < count && (starts[at + 1] as number) <= x) at++;
			const column = columns[at] as number;
			nearest[row + x] = (rows[row + column] as number) * texels + column;
		}
	}
	return nearest;
}

/**
 * How thick the object is at each covered texel of one view: the radius of the largest circle that
 * holds the texel and fits inside the outline, up to `reach`. `distances` holds how far each texel
 * lies inside the outline, and 0 or less outside it.
 */
function thicknesses(distances: Float32Array, texels: number, reach: number): Float32Array {
	const thick = new Float32Array(texels * texels);
	const deep = (x: number, y: number) =>
		x >= 0 && y >= 0 && x < texels && y < texels && (distances[y * texels + x] as number) >= reach;
	for (let y = 0; y < texels; y++)
		for (let x = 0; x < texels; x++) {
			const radius = Math.min(distances[y * texels + x] as number, reach);
			if (radius <= 0) continue;
			thick[y * texels + x] = Math.max(thick[y * texels + x] as number, radius);
			// A point deep inside a thick part has neighbours that cover all that its circle does.
			if (deep(x - 1, y) && deep(x + 1, y) && deep(x, y - 1) && deep(x, y + 1)) continue;
			const span = Math.ceil(radius);
			for (let v = Math.max(y - span, 0); v <= Math.min(y + span, texels - 1); v++)
				for (let u = Math.max(x - span, 0); u <= Math.min(x + span, texels - 1); u++)
					if ((u - x) ** 2 + (v - y) ** 2 < (radius + 0.5) ** 2)
						thick[v * texels + u] = Math.max(thick[v * texels + u] as number, radius);
		}
	return thick;
}

/**
 * Stores one view's outline in the surface atlas's alpha: how far each texel lies from it, with one
 * half on the outline, more inside the object and less outside. Outside, the scale reaches 0 at
 * `OUTLINE_REACH` of the view's side. Inside, it reaches 1 at the middle of the part that holds the
 * texel, or at that reach in a thicker part. So a trunk a few texels wide weighs as much as a crown
 * where the card blends its views, and it does not fade between two of them. The texels past the
 * view's edge count as empty. An empty texel inside that reach takes the color, normal and depth of
 * the nearest covered one, since the card's outline between two views can pass there. A texel farther
 * out takes a normal of no length. The outline replaces the coverage in the color atlas's alpha,
 * which then takes `facing`, the bytes of the normals' parts toward the viewer.
 */
export function storeOutline(
	color: Uint8Array,
	surface: Uint8Array,
	facing: Uint8Array,
	width: number,
	left: number,
	bottom: number,
	texels: number,
): void {
	const place = (x: number, y: number) => ((bottom + y) * width + left + x) * 4;
	const covers = (x: number, y: number) => (color[place(x, y) + 3] as number) > 127;
	const inside = nearestCovered(covers, texels);
	const outside = nearestCovered((x, y) => !covers(x, y), texels);
	const reach = outlineRange(texels);
	const away = (x: number, y: number, to: number) =>
		to < 0 ? Number.POSITIVE_INFINITY : Math.hypot((to % texels) - x, Math.floor(to / texels) - y);
	const distances = new Float32Array(texels * texels);
	for (let y = 0; y < texels; y++)
		for (let x = 0; x < texels; x++) {
			const cell = y * texels + x;
			const from = inside[cell] as number;
			const edge = Math.min(x + 1, y + 1, texels - x, texels - y);
			// The outline runs between a covered texel's middle and an empty one's, half a texel from each.
			const distance = covers(x, y)
				? Math.min(away(x, y, outside[cell] as number), edge) - 0.5
				: 0.5 - away(x, y, from);
			distances[cell] = distance;
			if (covers(x, y)) continue;
			const to = place(x, y);
			if (from < 0 || distance < -reach - 1) {
				surface[to] = surface[to + 1] = facing[to / 4] = normalByte(0);
				continue;
			}
			const near = place(from % texels, Math.floor(from / texels));
			for (let channel = 0; channel < 3; channel++) {
				color[to + channel] = color[near + channel] as number;
				surface[to + channel] = surface[near + channel] as number;
			}
			facing[to / 4] = facing[near / 4] as number;
		}
	const thick = thicknesses(distances, texels, reach);
	for (let y = 0; y < texels; y++)
		for (let x = 0; x < texels; x++) {
			const cell = y * texels + x;
			const distance = distances[cell] as number;
			const share = distance / (distance > 0 ? (thick[cell] as number) : reach);
			const at = place(x, y);
			surface[at + 3] = Math.round(255 * (0.5 + 0.5 * Math.min(1, Math.max(-1, share))));
			color[at + 3] = facing[at / 4] as number;
		}
}

/** The values that one cell's draw needs. */
interface Cell {
	width: number;
	left: number;
	bottom: number;
	texels: number;
	center: readonly [number, number, number];
	reach: number;
	pictureHeight: number;
	near: number;
	span: number;
}

/**
 * A map's smaller level, box-filtered as the GPU filters a mipmapped texture: a color map in
 * linear light, a coverage or other data map in its own values. The level rounds to a whole level,
 * and a map smaller than the level stays at its smallest level.
 */
function mipMap(map: ImpostorBakeMap, level: number, srgb: boolean): ImpostorBakeMap {
	let current = map;
	const count = levelCount(map, level);
	for (let k = 0; k < count; k++) current = halfMap(current, srgb);
	return current;
}

/** The halvings that reach a level: a whole number, no more than the map's smallest level. */
function levelCount(map: ImpostorBakeMap, level: number): number {
	const smallest = Math.floor(Math.log2(Math.max(1, Math.min(map.width, map.height))));
	return Math.min(Math.round(level), smallest);
}

/**
 * The coverage map that a part is cut by: its smaller level, scaled so that the cut keeps the share
 * of the map that it keeps at the full size, or the last level before it that can hold at least half
 * of that share. The smaller levels of a leaf map average the leaves with the gaps around them, to a
 * coverage under the cutoff, and a cut by those would drop the leaves.
 */
function coverageMip(map: ImpostorBakeMap, level: number, cutoff: number): ImpostorBakeMap {
	const share = keptShare(map, cutoff);
	let current = map;
	let plain = map;
	const count = levelCount(map, level);
	for (let k = 0; k < count; k++) {
		plain = halfMap(plain, false);
		const next = withShare(plain, cutoff, share);
		if (keptShare(next, cutoff) < share / 2) break;
		current = next;
	}
	return current;
}

/** The most that a level's coverage grows, and the halvings that find how much it takes. */
const MOST_GROWTH = 8;
const HALVINGS = 12;

/**
 * The map with its coverage scaled up so that the cut keeps the share of it nearest to `share`. The
 * coverage never falls, so an even map that the cut keeps whole stays clear of the cutoff.
 */
function withShare(map: ImpostorBakeMap, cutoff: number, share: number): ImpostorBakeMap {
	let low = 1;
	let high = MOST_GROWTH;
	if (keptShare(map, cutoff) >= share) return map;
	for (let k = 0; k < HALVINGS; k++) {
		const middle = (low + high) / 2;
		if (keptShare(grown(map, middle), cutoff) < share) low = middle;
		else high = middle;
	}
	const [under, over] = [grown(map, low), grown(map, high)];
	return share - keptShare(under, cutoff) < keptShare(over, cutoff) - share ? under : over;
}

/** The map with its coverage scaled by `scale`, in the whole numbers that a map holds. */
function grown(map: ImpostorBakeMap, scale: number): ImpostorBakeMap {
	const data = Uint8Array.from(map.data);
	for (let at = 2; at < data.length; at += 4)
		data[at] = Math.min(255, Math.round((data[at] as number) * scale));
	return { ...map, data };
}

/** The points of each texel, on a side, where the share that a cut keeps is read. */
const SHARE_POINTS = 4;

/**
 * The share of a coverage map that the cut keeps, read between the texels as the bake and a GPU read
 * it.
 */
function keptShare(map: ImpostorBakeMap, cutoff: number): number {
	const read = (x: number, y: number) => (map.data[mapTexel(map, x, y) + 2] as number) / 255;
	let kept = 0;
	for (let y = 0; y < map.height; y++)
		for (let x = 0; x < map.width; x++) {
			const a = read(x, y);
			const b = read(x + 1, y);
			const c = read(x, y + 1);
			const d = read(x + 1, y + 1);
			if (Math.max(a, b, c, d) < cutoff) continue;
			for (let v = 0.5; v < SHARE_POINTS; v++)
				for (let u = 0.5; u < SHARE_POINTS; u++) {
					const fx = u / SHARE_POINTS;
					const fy = v / SHARE_POINTS;
					const mixed = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
					if (mixed >= cutoff) kept++;
				}
		}
	return kept / (map.width * map.height * SHARE_POINTS * SHARE_POINTS);
}

/**
 * One level down: each texel is the mean of the 2 by 2 block at it, with the edge held. A colour
 * map's light is weighted by its alpha, so the surface's colour survives the levels that average
 * it with the transparent space around it, as the GPU's own filtered maps keep it; a map of values,
 * such as the coverage, takes a plain mean. The level keeps the map's cell, its repeats and its wrap.
 */
function halfMap(map: ImpostorBakeMap, srgb: boolean): ImpostorBakeMap {
	const width = Math.max(1, map.width >> 1);
	const height = Math.max(1, map.height >> 1);
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const sums = [0, 0, 0, 0];
			let weight = 0;
			for (let dy = 0; dy < 2; dy++)
				for (let dx = 0; dx < 2; dx++) {
					const sx = Math.min(map.width - 1, x * 2 + dx);
					const sy = Math.min(map.height - 1, y * 2 + dy);
					const at = (sy * map.width + sx) * 4;
					const alpha = (map.data[at + 3] as number) / 255;
					for (let k = 0; k < 3; k++) {
						const value = (map.data[at + k] as number) / 255;
						sums[k] = (sums[k] as number) + (srgb ? srgbToLinear(value) * alpha : value);
					}
					sums[3] = (sums[3] as number) + alpha;
					weight += srgb ? alpha : 1;
				}
			const out = (y * width + x) * 4;
			for (let k = 0; k < 3; k++) {
				const mean = weight > 0 ? (sums[k] as number) / weight : 0;
				// `linearToSrgb` gives the stored byte itself; a value map's mean scales to bytes.
				data[out + k] = srgb ? linearToSrgb(mean) : Math.round(mean * 255);
			}
			data[out + 3] = Math.round(((sums[3] as number) / 4) * 255);
		}
	return { ...map, width, height, data };
}

/** Makes a part's normals and reads its color's stride. */
function work(part: ImpostorBakePart, keep: number): Work {
	const vertices = part.positions.length / 3;
	const colorStride = part.colors === undefined ? 0 : part.colors.length === vertices * 4 ? 4 : 3;
	if (colorStride === 0 && part.color === undefined)
		throw new RangeError(
			'bakeImpostorAtlas() got a part with neither vertex colours nor a colour map. Give one.',
		);
	if ((part.color !== undefined || part.coverage !== undefined) && part.uvs === undefined)
		throw new RangeError(
			'bakeImpostorAtlas() got a part with a map but no texture coordinates. Give `uvs`.',
		);
	const roughness = part.roughness ?? 1;
	if (!(roughness >= 0 && roughness <= 1))
		throw new RangeError(
			`bakeImpostorAtlas() got a part with a roughness of ${roughness}. Give one from 0 to 1.`,
		);
	const through = part.diffuseTransmission ?? 0;
	if (!(through >= 0 && through <= 1))
		throw new RangeError(
			`bakeImpostorAtlas() got a part with a diffuse transmission of ${through}. Give one from 0 to 1.`,
		);
	const throughColor = part.diffuseTransmissionColor ?? [1, 1, 1];
	if (!(throughColor.length === 3 && throughColor.every((value) => value >= 0 && value <= 1)))
		throw new RangeError(
			`bakeImpostorAtlas() got a part with a diffuse transmission color of ${throughColor}. Give three numbers from 0 to 1.`,
		);
	if (part.records !== undefined && part.records.length !== vertices * 4)
		throw new RangeError(
			`bakeImpostorAtlas() got ${part.records.length} card record numbers for ${vertices} vertices. Give four for each, or none.`,
		);
	const mip = part.mip ?? 0;
	if (!(mip >= 0 && Number.isFinite(mip)))
		throw new RangeError(
			`bakeImpostorAtlas() got a part with a mip of ${mip}. Give a level from 0 up, or none.`,
		);
	const alphaCutoff = part.alphaCutoff ?? 0.5;
	const positions =
		keep < 1 && part.records !== undefined
			? thinnedPositions(part.positions, part.records, keep)
			: part.positions;
	return {
		positions,
		normals: part.normals
			? Float32Array.from(part.normals)
			: vertexNormals(part.positions, part.indices, vertices),
		uvs: part.uvs,
		colors: part.colors,
		colorStride,
		indices: part.indices,
		color: part.color !== undefined && mip > 0 ? mipMap(part.color, mip, true) : part.color,
		coverage:
			part.coverage !== undefined && mip > 0
				? coverageMip(part.coverage, mip, alphaCutoff)
				: part.coverage,
		tint: part.tint ?? [1, 1, 1],
		alphaCutoff,
		doubleSided: part.doubleSided ?? false,
		roughness: Math.round(roughness * 255),
		through,
		throughColor,
	};
}

/** The area-weighted normal of each vertex, for a part that names none. */
function vertexNormals(
	positions: ArrayLike<number>,
	indices: ArrayLike<number>,
	vertices: number,
): Float32Array {
	const normals = new Float32Array(vertices * 3);
	for (let t = 0; t < indices.length; t += 3) {
		const a = (indices[t] as number) * 3;
		const b = (indices[t + 1] as number) * 3;
		const c = (indices[t + 2] as number) * 3;
		const abx = (positions[b] as number) - (positions[a] as number);
		const aby = (positions[b + 1] as number) - (positions[a + 1] as number);
		const abz = (positions[b + 2] as number) - (positions[a + 2] as number);
		const acx = (positions[c] as number) - (positions[a] as number);
		const acy = (positions[c + 1] as number) - (positions[a + 1] as number);
		const acz = (positions[c + 2] as number) - (positions[a + 2] as number);
		// The cross product's length weighs the two triangles that share the edge alike.
		const nx = aby * acz - abz * acy;
		const ny = abz * acx - abx * acz;
		const nz = abx * acy - aby * acx;
		for (const v of [a, b, c]) {
			normals[v] = (normals[v] as number) + nx;
			normals[v + 1] = (normals[v + 1] as number) + ny;
			normals[v + 2] = (normals[v + 2] as number) + nz;
		}
	}
	return normals;
}

/** The view's right and up for a direction toward the eye, with the world's up kept upright. */
export function viewFrame(
	direction: readonly [number, number, number],
	right: [number, number, number],
	up: [number, number, number],
): void {
	// The world's up less its part along the view, so the picture keeps the world upright.
	let ux = -direction[1] * direction[0];
	let uy = 1 - direction[1] * direction[1];
	let uz = -direction[1] * direction[2];
	let length = Math.hypot(ux, uy, uz);
	if (length < 1e-4) {
		// A view straight up or down has no upright part; its picture turns to the world's forward.
		ux = 1 - direction[0] * direction[0];
		uy = -direction[0] * direction[1];
		uz = -direction[0] * direction[2];
		length = Math.hypot(ux, uy, uz) || 1;
	}
	up[0] = ux / length;
	up[1] = uy / length;
	up[2] = uz / length;
	// right = up x direction, so the picture's x runs to the right as an eye looking opposite the
	// direction sees it.
	right[0] = up[1] * direction[2] - up[2] * direction[1];
	right[1] = up[2] * direction[0] - up[0] * direction[2];
	right[2] = up[0] * direction[1] - up[1] * direction[0];
}

/** Draws one part into a cell, through the depth buffer. `id` is the part's index and one. */
function draw(
	part: Work,
	id: number,
	cell: Cell,
	direction: readonly [number, number, number],
	right: readonly [number, number, number],
	up: readonly [number, number, number],
	depth: Float32Array,
	color: Uint8Array,
	surface: Uint8Array,
	facing: Uint8Array,
	roughness: Uint8Array,
	shown: Uint16Array,
	scratch: Scratch,
): void {
	const { positions, normals, uvs, colors, colorStride, indices } = part;
	const [tintR, tintG, tintB] = part.tint;
	const { x: sx, y: sy, z: sz } = scratch;
	const sample = scratch.sample;
	const rgb = scratch.rgb;
	for (let t = 0; t < indices.length; t += 3) {
		const ia = indices[t] as number;
		const ib = indices[t + 1] as number;
		const ic = indices[t + 2] as number;
		for (let k = 0; k < 3; k++) {
			const index = k === 0 ? ia : k === 1 ? ib : ic;
			const px = (positions[index * 3] as number) - cell.center[0];
			const py = (positions[index * 3 + 1] as number) - cell.center[1];
			const pz = (positions[index * 3 + 2] as number) - cell.center[2];
			sx[k] = (px * right[0] + py * right[1] + pz * right[2]) / cell.reach;
			sy[k] = (px * up[0] + py * up[1] + pz * up[2]) / cell.pictureHeight + 0.5;
			sz[k] = px * direction[0] + py * direction[1] + pz * direction[2];
		}
		const area =
			((sx[1] as number) - (sx[0] as number)) * ((sy[2] as number) - (sy[0] as number)) -
			((sx[2] as number) - (sx[0] as number)) * ((sy[1] as number) - (sy[0] as number));
		if (area === 0) continue;
		// The eye looks along the opposite of the direction, so a triangle that faces it has a
		// positive area. A part that draws both sides draws the rest, and a back face's normal turns
		// toward the eye, as the engine's materials turn it, so the card lights it as the mesh does.
		const back = area < 0;
		if (back && !part.doubleSided) continue;
		const minX = Math.max(
			cell.left,
			cell.left +
				Math.floor(
					(Math.min(sx[0] as number, sx[1] as number, sx[2] as number) * 0.5 + 0.5) * cell.texels,
				),
		);
		const maxX = Math.min(
			cell.left + cell.texels - 1,
			cell.left +
				Math.ceil(
					(Math.max(sx[0] as number, sx[1] as number, sx[2] as number) * 0.5 + 0.5) * cell.texels,
				),
		);
		const minY = Math.max(
			cell.bottom,
			cell.bottom +
				Math.floor(Math.min(sy[0] as number, sy[1] as number, sy[2] as number) * cell.texels),
		);
		const maxY = Math.min(
			cell.bottom + cell.texels - 1,
			cell.bottom +
				Math.ceil(Math.max(sy[0] as number, sy[1] as number, sy[2] as number) * cell.texels),
		);
		if (maxX < minX || maxY < minY) continue;
		for (let y = minY; y <= maxY; y++) {
			const py = (y - cell.bottom + 0.5) / cell.texels;
			for (let x = minX; x <= maxX; x++) {
				const px = ((x - cell.left + 0.5) / cell.texels) * 2 - 1;
				// A back-facing triangle has the edge functions' signs turned, so turn them back and
				// test the same way. A point on an edge counts as inside, which closes the seams
				// between neighbouring triangles.
				const side = area < 0 ? -1 : 1;
				const b0 =
					(((sx[2] as number) - (sx[1] as number)) * (py - (sy[1] as number)) -
						((sy[2] as number) - (sy[1] as number)) * (px - (sx[1] as number))) *
					side;
				const b1 =
					(((sx[0] as number) - (sx[2] as number)) * (py - (sy[2] as number)) -
						((sy[0] as number) - (sy[2] as number)) * (px - (sx[2] as number))) *
					side;
				const b2 =
					(((sx[1] as number) - (sx[0] as number)) * (py - (sy[0] as number)) -
						((sy[1] as number) - (sy[0] as number)) * (px - (sx[0] as number))) *
					side;
				if (b0 < 0 || b1 < 0 || b2 < 0) continue;
				const sum = b0 + b1 + b2;
				if (sum === 0) continue;
				const w0 = b0 / sum;
				const w1 = b1 / sum;
				const w2 = b2 / sum;
				const z = (sz[0] as number) * w0 + (sz[1] as number) * w1 + (sz[2] as number) * w2;
				const at = y * cell.width + x;
				if (!(z > (depth[at] as number))) continue;
				// The point's normal in the object's frame, as the mesh's own normals give it.
				let nr =
					(normals[ia * 3] as number) * w0 +
					(normals[ib * 3] as number) * w1 +
					(normals[ic * 3] as number) * w2;
				let ng =
					(normals[ia * 3 + 1] as number) * w0 +
					(normals[ib * 3 + 1] as number) * w1 +
					(normals[ic * 3 + 1] as number) * w2;
				let nb =
					(normals[ia * 3 + 2] as number) * w0 +
					(normals[ib * 3 + 2] as number) * w1 +
					(normals[ic * 3 + 2] as number) * w2;
				const length = (back ? -1 : 1) * (Math.hypot(nr, ng, nb) || 1);
				nr /= length;
				ng /= length;
				nb /= length;
				// The part's own color: its vertex colors, its color map, and the tint.
				let r = 1;
				let g = 1;
				let b = 1;
				let coverage = 1;
				if (colorStride > 0 && colors !== undefined) {
					r =
						(colors[ia * colorStride] as number) * w0 +
						(colors[ib * colorStride] as number) * w1 +
						(colors[ic * colorStride] as number) * w2;
					g =
						(colors[ia * colorStride + 1] as number) * w0 +
						(colors[ib * colorStride + 1] as number) * w1 +
						(colors[ic * colorStride + 1] as number) * w2;
					b =
						(colors[ia * colorStride + 2] as number) * w0 +
						(colors[ib * colorStride + 2] as number) * w1 +
						(colors[ic * colorStride + 2] as number) * w2;
					if (colorStride === 4)
						coverage =
							(colors[ia * 4 + 3] as number) * w0 +
							(colors[ib * 4 + 3] as number) * w1 +
							(colors[ic * 4 + 3] as number) * w2;
				}
				if (part.color !== undefined && uvs !== undefined) {
					const u =
						(uvs[ia * 2] as number) * w0 +
						(uvs[ib * 2] as number) * w1 +
						(uvs[ic * 2] as number) * w2;
					const v =
						(uvs[ia * 2 + 1] as number) * w0 +
						(uvs[ib * 2 + 1] as number) * w1 +
						(uvs[ic * 2 + 1] as number) * w2;
					sampleMapColor(part.color, u, v, rgb);
					r *= rgb[0];
					g *= rgb[1];
					b *= rgb[2];
					if (part.coverage !== undefined) coverage = sampleMapBlue(part.coverage, u, v);
				}
				// A point that passes the part's cutoff draws whole on the mesh, so it covers its sample
				// whole.
				if (coverage < part.alphaCutoff) continue;
				depth[at] = z;
				roughness[at] = part.roughness;
				shown[at] = id;
				// The color is stored in sRGB; the tint is linear, so multiply it there.
				const t4 = at * 4;
				color[t4] = linearToSrgb(r * tintR);
				color[t4 + 1] = linearToSrgb(g * tintG);
				color[t4 + 2] = linearToSrgb(b * tintB);
				color[t4 + 3] = 255;
				// The depth runs from 0 at the view's front, the largest z, to 1 at its back.
				// The normal goes into the picture's own frame.
				const toward = nr * direction[0] + ng * direction[1] + nb * direction[2];
				facing[at] = normalByte(toward);
				encodeImpostorSurface(
					[
						nr * right[0] + ng * right[1] + nb * right[2],
						nr * up[0] + ng * up[1] + nb * up[2],
						toward,
					],
					Math.max(0, Math.min(1, (cell.near - z) / cell.span)),
					1,
					sample,
				);
				surface[t4] = sample[0] as number;
				surface[t4 + 1] = sample[1] as number;
				surface[t4 + 2] = sample[2] as number;
				surface[t4 + 3] = sample[3] as number;
			}
		}
	}
}

/** The place in a map that a texture coordinate names, as a texel coordinate. */
function mapPlace(map: ImpostorBakeMap, u: number, v: number): [number, number] {
	const cells = map.cells;
	const cell = map.cell;
	let x: number;
	let y: number;
	if (cells === undefined && map.tiles !== undefined) {
		x = u * map.tiles;
		y = v * map.tiles;
	} else {
		const columns = cells?.[0] ?? 1;
		const rows = cells?.[1] ?? 1;
		x = ((cell?.[0] ?? 0) + Math.max(0, Math.min(1, u))) / columns;
		y = ((cell?.[1] ?? 0) + Math.max(0, Math.min(1, v))) / rows;
	}
	const wrap = map.wrap ?? 'clamp';
	x = wrap === 'repeat' ? x - Math.floor(x) : Math.max(0, Math.min(1, x));
	y = wrap === 'repeat' ? y - Math.floor(y) : Math.max(0, Math.min(1, y));
	return [x * map.width - 0.5, y * map.height - 0.5];
}

/** One texel of a map at a whole coordinate, wrapped or clamped. */
function mapTexel(map: ImpostorBakeMap, x: number, y: number): number {
	const wrap = map.wrap ?? 'clamp';
	let tx: number;
	let ty: number;
	if (wrap === 'repeat') {
		tx = ((x % map.width) + map.width) % map.width;
		ty = ((y % map.height) + map.height) % map.height;
	} else {
		tx = Math.max(0, Math.min(map.width - 1, x));
		ty = Math.max(0, Math.min(map.height - 1, y));
	}
	return (ty * map.width + tx) * 4;
}

/** Samples a color map's sRGB texels, turns them linear and filters them, into `out`. */
function sampleMapColor(
	map: ImpostorBakeMap,
	u: number,
	v: number,
	out: [number, number, number],
): void {
	const [gx, gy] = mapPlace(map, u, v);
	const x0 = Math.floor(gx);
	const y0 = Math.floor(gy);
	const fx = gx - x0;
	const fy = gy - y0;
	const a = mapTexel(map, x0, y0);
	const b = mapTexel(map, x0 + 1, y0);
	const c = mapTexel(map, x0, y0 + 1);
	const d = mapTexel(map, x0 + 1, y0 + 1);
	for (let channel = 0; channel < 3; channel++) {
		const r0 = srgbToLinear((map.data[a + channel] as number) / 255);
		const r1 = srgbToLinear((map.data[b + channel] as number) / 255);
		const r2 = srgbToLinear((map.data[c + channel] as number) / 255);
		const r3 = srgbToLinear((map.data[d + channel] as number) / 255);
		out[channel] = (r0 * (1 - fx) + r1 * fx) * (1 - fy) + (r2 * (1 - fx) + r3 * fx) * fy;
	}
}

/** Samples a linear map's blue channel at a texture coordinate, from 0 to 1. */
function sampleMapBlue(map: ImpostorBakeMap, u: number, v: number): number {
	const [gx, gy] = mapPlace(map, u, v);
	const x0 = Math.floor(gx);
	const y0 = Math.floor(gy);
	const fx = gx - x0;
	const fy = gy - y0;
	const a = mapTexel(map, x0, y0) + 2;
	const b = mapTexel(map, x0 + 1, y0) + 2;
	const c = mapTexel(map, x0, y0 + 1) + 2;
	const d = mapTexel(map, x0 + 1, y0 + 1) + 2;
	const r0 = (map.data[a] as number) / 255;
	const r1 = (map.data[b] as number) / 255;
	const r2 = (map.data[c] as number) / 255;
	const r3 = (map.data[d] as number) / 255;
	return (r0 * (1 - fx) + r1 * fx) * (1 - fy) + (r2 * (1 - fx) + r3 * fx) * fy;
}

/** A number from a byte that a map stores as sRGB, as a linear value. */
function srgbToLinear(value: number): number {
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** A linear value as an sRGB byte's share. */
function linearToSrgb(value: number): number {
	const v = Math.max(0, Math.min(1, value));
	return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);
}
