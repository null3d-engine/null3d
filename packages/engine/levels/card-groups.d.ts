// The types of the group-card step that the asset tool and the sample builds share
// (card-groups.js). The step is plain JavaScript, so that Node runs it as it stands in the asset
// tool.

/** The cells of each level in the generated texture: four rows of four. */
export declare const CARD_GROUP_CELLS: 16;

/**
 * The most texture rectangles whose patches keep cells of their own. A list of more rectangles
 * mixes them all in every cell.
 */
export declare const CARD_GROUP_CLASSES: 4;

/**
 * The most texture rectangles that the cards of the lists may show. Lists that show more take no
 * group levels.
 */
export declare const CARD_GROUP_RECTANGLES: 64;

/** The most texels that the step keeps as copies of the texture rectangles, over every map. */
export declare const CARD_GROUP_SOURCE_TEXELS: number;

/** The fewest texels on the side of a cell. */
export declare const CARD_GROUP_MIN_CELL: 32;

/** The most texels on the side of a cell. */
export declare const CARD_GROUP_MAX_CELL: 512;

/** The most texels of a generated texture. Levels whose grids would take more get smaller cells. */
export declare const CARD_GROUP_TEXELS: number;

/**
 * The most that a level's cover from the side, or from above, may differ from the full lists', as a
 * share of theirs. Lists with a level past it take no group levels.
 */
export declare const CARD_GROUP_COVER_TOLERANCE: 0.1;

/**
 * The most that a level's cover at a distance where it draws may fall short of the full lists' own
 * area, or of their cover at that distance where it is less, as a share of it. Read at a distance,
 * through the mip levels that the GPU picks there, a cut-out texture covers less than its own
 * texels, even with mip levels that keep its cover: the full lists, read so, keep as little as
 * seven tenths of their own area from some views.
 */
export declare const CARD_GROUP_DISTANT_TOLERANCE: 0.25;

/**
 * The error of card lists that take no group levels, such as a fence's pickets, whose group cards
 * cannot keep their cover. The lists keep the planner's thinning.
 */
export declare class CardGroupRefusal extends RangeError {
	/** @param reason Why the lists take no group levels. */
	constructor(reason: string);
	/** Why the lists take no group levels. */
	readonly reason: string;
}

/** A card list's vertices as floats, and its cards as the level planner finds them. */
export interface CardList {
	/** Three values for each vertex. */
	positions: Float32Array;
	/** Three values for each vertex, or null. */
	normals: Float32Array | null;
	/** The first set of texture coordinates: two values for each vertex. */
	uvs: Float32Array;
	/** The first vertex colors, or null. */
	color: { values: Float32Array; size: number } | null;
	/** Four values for each vertex, or null. */
	tangents: Float32Array | null;
	/** Each card's vertices and its triangles, in threes, by vertex number. */
	cards: readonly { vertices: readonly number[]; triangles: readonly number[] }[];
}

/** A texture of the card list's material, as 8-bit RGBA texels with rows from the top. */
export interface CardMap {
	width: number;
	height: number;
	data: Uint8Array;
	/** `color` for sRGB colors, `normal` for a tangent-space normal map, `data` for any other linear values. */
	kind: 'color' | 'normal' | 'data';
	/** The wrap mode across, as glTF's number for it: repeat by default. */
	wrapS?: number;
	/** The wrap mode down. */
	wrapT?: number;
}

/** A generated texture: 8-bit RGBA texels with rows from the top. */
export interface CardImage {
	width: number;
	height: number;
	data: Uint8Array;
}

/**
 * Where the levels' cells lie in the generated texture: each level's grid of four by four cells,
 * as the grid's corner and its cells' side, in texels.
 */
export interface CardGroupLayout {
	width: number;
	height: number;
	levels: { x: number; y: number; side: number }[];
}

/** A level to make as group cards. */
export interface CardLevel {
	/** The list's cards for each group card, 1 or more. */
	every: number;
	/**
	 * The level's surface error, in the list's units: the size of a pixel where the level starts to
	 * draw. Zero or less gives the level the largest cells.
	 */
	error: number;
}

/** The cells of a level that each class of cards draws, by their number in the level's grid. */
export interface LevelCells {
	/** Each class's own cell, which holds its texture rectangle alone, for its patches of one card; or -1. */
	own: number[];
	/** Each class's group cells: the first and the count. */
	groups: [number, number][];
	/** Whether the group cells mix every class. */
	mixed: boolean;
}

/**
 * The area that a crown covers in the pictures of the step's cover measure, in its units squared:
 * the mean over eight views round it from the side, and over eight from thirty degrees above.
 */
export interface Cover {
	side: number;
	above: number;
}

/** How much a level covers of the pictures that measure it, summed over the lists. */
export interface LevelCover {
	/** The full card lists' cover. */
	full: Cover;
	/** The level's cover with the lean that it keeps, and its cells painted to the share that the texture rectangles cover. */
	before: Cover;
	/** The level's cover as it stays. */
	after: Cover;
	/** The scale of the group cards' lean that the level keeps. */
	lean: number;
	/** The scale of the group cells' coverage that the level keeps. */
	factor: number;
	/** The times that the level's cells were painted. */
	paintings: number;
	/**
	 * The level's cover at one, one and a half and two times its switch distance, or at the next
	 * level's switch distance where that comes first.
	 */
	distant: DistantCover[];
}

/**
 * A level's cover at a distance, through the mip levels of the generated texture that the GPU reads
 * there, as {@link cardCoverMips} makes them. A screen pixel at the level's switch distance spans
 * the level's error.
 */
export interface DistantCover {
	/** The distance, as times the level's switch distance. */
	times: number;
	/** The level's cover there. */
	level: Cover;
}

/** One level of a card list as group cards: four vertices and two triangles for each patch. */
export interface GroupLevel {
	/** The group cards. */
	cards: number;
	positions: Float32Array;
	/** A group card's patch's mean vertex normal, or a card of its own's nearest vertex normals. */
	normals: Float32Array | null;
	/** A group card's patch's mean color, or a card of its own's nearest vertex colors. */
	colors: Float32Array | null;
	/**
	 * A group card's texture u direction, with the handedness that most of the patch's cards give, of
	 * those that face the card's way first, or a card of its own's nearest vertex tangents.
	 */
	tangents: Float32Array | null;
	/** The card's cell in the generated texture. */
	uvs: Float32Array;
	/** For each vertex, the nearest vertex of the patch's cards, whose values the other streams take. */
	sources: Uint32Array;
	indices: Uint32Array;
}

/** The generated levels of a group of card lists that share a material. */
export interface CardGroups {
	/** Each list's levels, from the finest down. */
	levels: GroupLevel[][];
	/** The generated textures, in the order of the maps given. */
	maps: CardImage[];
	layout: CardGroupLayout;
	/** Each level's cover. */
	cover: LevelCover[];
	/** The texels of the copies of the texture rectangles that the step held, over every map. */
	sourceTexels: number;
}

/** Options of the painting: the coverage that counts as covered, and the seed of every choice. */
export interface CardGroupOptions {
	/** The material's alpha cutoff over its base color's alpha: 0.5 by default. */
	cutoff?: number;
	/** The seed of every random choice: 1 by default. */
	seed?: number;
}

/** A stream of numbers from 0 to below 1, from a seed, which every JavaScript engine gives alike. */
export declare function randomStream(seed: number): () => number;

/**
 * The side of each level's cells, in texels: the power of two at or above twice the pixels that a
 * group card covers where the level starts to draw, kept within the least and the most cell and at
 * most the level above's.
 */
export declare function cardGroupSides(
	largest: number,
	size: number,
	levels: readonly CardLevel[],
): number[];

/** Where each level's grid of cells lies in the generated texture, from each level's cell side. */
export declare function cardGroupLayout(sides: readonly number[]): CardGroupLayout;

/** The cells of a level that each class's patches draw, as its own cell and its group cells. */
export declare function levelCells(classes: number, singles: boolean, groups: boolean): LevelCells;

/**
 * Each point's patch, of `count` patches of neighbours of about equal size. With the points'
 * facings, the patches follow the surface that the points face out of.
 */
export declare function cardPatches(
	points: ArrayLike<number>,
	count: number,
	facings?: ArrayLike<number> | null,
	rounds?: number,
): Int32Array;

/**
 * The group-card levels of one or more card lists that share a material, one generated texture for
 * each of its maps, and each level's cover against the full lists'. Each level leans its group cards
 * and scales its cells' coverage until its cover from the side and from above meets the full lists'.
 * It throws a {@link CardGroupRefusal} for lists that take no group levels: a position that is not a
 * finite number, a card that repeats its texture, more texture rectangles than
 * {@link CARD_GROUP_RECTANGLES}, a level whose cover from the side or from above stays more than
 * {@link CARD_GROUP_COVER_TOLERANCE} of the full lists' from theirs, or a level whose cover, read
 * through the generated texture's mip levels at a distance where it draws, falls short of the full
 * lists' cover there by more than {@link CARD_GROUP_DISTANT_TOLERANCE}.
 */
export declare function cardGroupLevels(
	lists: readonly CardList[],
	maps: readonly CardMap[],
	levels: readonly CardLevel[],
	options?: CardGroupOptions,
): CardGroups;

/**
 * The mip levels of a cut-out texture below its own, each half the size of the one above down to
 * one texel, that keep its cut-out cover. Each level starts as a box filter's, with colors weighed
 * by their alpha, in linear light for sRGB colors. Then its alpha is scaled block by block, as
 * Castaño's coverage-preserving mipmaps scale it, so that the area where the bilinear filtered
 * alpha reaches the cutoff covers the same share of each block of four texels on a side as the
 * texture's own texels do under it.
 *
 * @param image With the wrap modes that the texture samples with, as glTF's numbers for them:
 *   repeat by default.
 * @param cutoff The alpha from which a texel counts as covered, from 0 to 1.
 * @param srgb True, by default, when the texture holds sRGB colors.
 */
export declare function cardCoverMips(
	image: CardImage & { wrapS?: number; wrapT?: number },
	cutoff: number,
	srgb?: boolean,
): CardImage[];
