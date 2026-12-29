// The types of the leaf-card thinning plan that the asset tool and the engine share (cards.js).
// The plan is plain JavaScript, so that Node runs it as it stands in the asset tool.

/** The fewest cards that a mesh thins. */
export const CARD_MIN: number;
/** The least share of a mesh's triangles that its cards hold for the mesh to thin. */
export const CARD_TRIANGLE_SHARE: number;
/** The least keep share of any mesh. */
export const CARD_FLOOR: number;
/** The widest that a grown card may get against its crown's width. */
export const CARD_WIDTH_SHARE: number;
/** The share of its reach by which a card's growth point lies outward of its middle. */
export const CARD_PULL: number;
/** The band over which a card past the keep share shrinks away, as a share of the keep share. */
export const CARD_BAND: number;
/** The factor by which a level's switch lies past the share where its dropped cards are gone. */
export const CARD_MARGIN: number;
/** The shares of the cards that the lower levels keep, from the most detailed down. */
export const CARD_SHARES: readonly number[];
/** A rank in a card record counts in parts of this many. */
export const CARD_RANK_SCALE: number;
/** The size on the screen at which a median card starts to thin at the presets' default. */
export const CARD_PIXELS: number;

/** The median card size, in mesh units, at which a level that keeps `share` of the cards switches in. */
export function cardLevelValue(size: number, share: number): number;

/** A card: a separate piece of a mesh in one of the card shapes. */
export interface Card {
	/** The vertices that its triangles name, by number. */
	vertices: number[];
	/** Its triangles, by number. */
	triangles: number[];
	/** The middle of its distinct corners. */
	middle: [number, number, number];
	/** The farthest that any of its vertices lies from its middle. */
	reach: number;
}

/** A lower level of a thinned mesh. */
export interface CardLevel {
	/** The share of the crown's card area that it keeps. */
	share: number;
	/** The leading indices of the plan's triangles that draw them. */
	indexCount: number;
}

/** A mesh's thinning plan. */
export interface CardPlan {
	/**
	 * Four values for each vertex: the point that its card grows about, then the card's place in the
	 * crown's card area, in parts of `CARD_RANK_SCALE`. A vertex of no card holds its own position
	 * and rank 0.
	 */
	record: Float32Array;
	/** The mesh's triangles: those of no card first, then each card's in rank order. */
	indices: Uint32Array;
	/** Each lower level, from the most detailed down. */
	levels: CardLevel[];
	/** The median card's size: its reach times the square root of two. */
	size: number;
	/** The least share of its cards that the mesh keeps. */
	floor: number;
	/** The least share of its cards that the crown's own width asks for, at most 1. */
	widthFloor: number;
	/** The mesh's card count. */
	cards: number;
}

/** The cards of a triangle list and the triangles of its other pieces, or null for no card. */
export function findCards(
	positions: Float32Array,
	indices: Uint32Array,
): { cards: Card[]; fixed: number[] } | null;

/** The farthest-point order of `count` points, from the point nearest the middle of their box. */
export function rankPoints(points: Float64Array | Float32Array, count: number): Uint32Array;

/** The least share of its cards that a crown's own width asks for, from its median card and its box's sides. */
export function cardWidthFloor(size: number, extent: readonly number[]): number;

/** The least share of its cards that a crown keeps, from its median card and its box's sides. */
export function cardFloor(size: number, extent: readonly number[]): number;

/**
 * The box of a mesh's leaf-card vertices: the positions of vertices whose card record ranks them
 * above zero, leaving out fixed pieces. Zeros when no vertex is a card.
 */
export function cardExtent(positions: ArrayLike<number>, record: ArrayLike<number>): number[];

/**
 * Plans the thinning of a mesh of leaf cards, or returns null for a mesh that does not thin. A
 * caller's `floor` also bounds the lower levels that a far map or a mirror may pick.
 */
export function planCards(
	positions: Float32Array,
	indices: Uint32Array,
	options?: { floor?: number },
): CardPlan | null;
