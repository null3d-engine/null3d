// Matches the cover of a card between its views to the object's. A card blends the outlines of three
// views, so a leaf that only one of them shows can still pass the cut, and a crown of loose leaves
// then draws too full. The bake works out that cover from its own views. It then lets the distances
// outside the outlines fall off faster, until the cover agrees. The outlines themselves stay.
import { heightFit, type OctahedralAtlas } from './octahedral';

/** The least texels outside an outline over which the stored distance falls to 0. */
const SHORTEST = 1.5;
/** The halvings that search for the fall-off. */
const STEPS = 6;
/**
 * The pixels up the picture at which the bake draws the cards: about the size of a card that takes
 * over from its mesh. The card's edge fades over a pixel, so its cover depends a little on the size.
 */
const PIXELS = 64;

/** One card: the cells and stretches of the views that it blends evenly, and the cover that is due. */
interface Card {
	readonly cells: readonly (readonly [number, number])[];
	readonly stretches: readonly number[];
	readonly due: number;
}

/** The sine of the angle above the level at a place on the grid, whose whole numbers are views. */
function climbAt(column: number, row: number, atlas: OctahedralAtlas): number {
	const u = (column / (atlas.columns - 1)) * 2 - 1;
	const v = (row / (atlas.rows - 1)) * 2 - 1;
	const x = (u + v) / 2;
	const z = (u - v) / 2;
	const y = Math.max(1 - Math.abs(x) - Math.abs(z), 0);
	return y / Math.hypot(x, y, z);
}

/** The distances that a surface atlas's alpha stores, by view. */
class Outlines {
	constructor(
		private readonly surface: Uint8Array,
		private readonly atlas: OctahedralAtlas,
		private readonly texels: number,
	) {}

	/** The share of a view's picture that the object covers. */
	cover(column: number, row: number): number {
		const { surface, texels } = this;
		let covered = 0;
		for (let y = 0; y < texels; y++)
			for (let x = 0; x < texels; x++)
				if ((surface[this.place(column, row, x, y)] as number) > 127) covered++;
		return covered / (texels * texels);
	}

	/**
	 * Adds a view's filtered distances along one line of its picture to `sums`. The line lies at `v`
	 * up the picture, from 0 to 1, and `line` holds the places across it. `values` holds the distance
	 * that each stored byte stands for.
	 */
	addLine(
		column: number,
		row: number,
		v: number,
		line: Line,
		values: Float32Array,
		sums: Float64Array,
	): void {
		if (v < 0 || v > 1) return;
		const { surface, texels } = this;
		const { left, right, part } = line;
		const y = Math.min(Math.max(v * texels - 0.5, 0), texels - 1);
		const bottom = Math.floor(y);
		const up = y - bottom;
		const low = this.place(column, row, 0, bottom);
		const high = bottom + 1 < texels ? low + this.atlas.columns * texels * 4 : low;
		for (let i = 0; i < sums.length; i++) {
			const l = left[i] as number;
			const r = right[i] as number;
			const x = part[i] as number;
			const under = values[surface[low + l] as number] as number;
			const over = values[surface[high + l] as number] as number;
			const near = under + ((values[surface[low + r] as number] as number) - under) * x;
			const far = over + ((values[surface[high + r] as number] as number) - over) * x;
			sums[i] = (sums[i] as number) + near + (far - near) * up;
		}
	}

	/** Where a texel of a view stores its distance. The atlas's first row of texels is its bottom. */
	private place(column: number, row: number, x: number, y: number): number {
		const { atlas, texels } = this;
		const line = (atlas.rows - 1 - row) * texels + y;
		return (line * atlas.columns * texels + column * texels + x) * 4 + 3;
	}
}

/**
 * The places across a picture where a card's pixels read it: for each pixel, the bytes from the line's
 * start to the texels on its left and right, and its place between the two.
 */
interface Line {
	readonly left: Int32Array;
	readonly right: Int32Array;
	readonly part: Float64Array;
}

/** The line of `across` pixels over a picture of `texels` texels. */
function lineAcross(across: number, texels: number): Line {
	const places = Float64Array.from({ length: across }, (_, i) =>
		Math.min(Math.max(((i + 0.5) / across) * texels - 0.5, 0), texels - 1),
	);
	return {
		left: Int32Array.from(places, (x) => Math.floor(x) * 4),
		right: Int32Array.from(places, (x) => Math.min(Math.floor(x) + 1, texels - 1) * 4),
		part: places.map((x) => x - Math.floor(x)),
	};
}

/** The distance that each stored byte stands for, with the part outside falling `steeper` times. */
function distancesOf(steeper: number): Float32Array {
	return Float32Array.from({ length: 256 }, (_, stored) => {
		const value = stored / 255;
		return value >= 0.5 ? value : Math.max(0.5 - (0.5 - value) * steeper, 0);
	});
}

/** The card that shows one view alone, from the angle that the view was drawn at. */
function storedCard(column: number, row: number, due: number): Card {
	return { cells: [[column, row]], stretches: [1], due };
}

/**
 * The cards that stand for all angles: one halfway between each three neighbouring views, as the
 * card's material picks and stretches them, and one at the first of the three. The view from
 * straight above turns with the eye's heading, so the cards that blend it stay out.
 */
function sampleCards(outlines: Outlines, atlas: OctahedralAtlas, reach: number): Card[] {
	const [tall, wide] = heightFit(reach);
	const heightAt = (column: number, row: number) => {
		const climb = climbAt(column, row, atlas);
		return Math.hypot(tall * Math.sqrt(Math.max(1 - climb * climb, 0)), wide * climb);
	};
	const above = ([column, row]: readonly [number, number]) =>
		column * 2 === atlas.columns - 1 && row * 2 === atlas.rows - 1;
	const covers = Array.from({ length: atlas.rows }, (_, row) =>
		Array.from({ length: atlas.columns }, (_, column) => outlines.cover(column, row)),
	);
	const cards: Card[] = [];
	for (let row = 0; row + 1 < atlas.rows; row++)
		for (let column = 0; column + 1 < atlas.columns; column++)
			for (const far of [0, 1]) {
				const cells: [number, number][] = [
					[column + far, row + far],
					[column + 1, row],
					[column, row + 1],
				];
				if (cells.some(above)) continue;
				const [column0, row0] = cells[0] as [number, number];
				cards.push(storedCard(column0, row0, covers[row0]?.[column0] as number));
				const middle = (1 + far) / 3;
				const height = heightAt(column + middle, row + middle);
				const stretches = cells.map(([c, r]) => heightAt(c, r) / height);
				const due = cells.reduce(
					(sum, [c, r], k) => sum + (covers[r]?.[c] as number) / (3 * (stretches[k] as number)),
					0,
				);
				cards.push({ cells, stretches, due });
			}
	return cards;
}

/**
 * The pixels that a card's distances cover, with each edge faded over its pixel as the material
 * fades it: by the change of the distance across the block of two by two pixels that holds it.
 */
function fadedCover(distances: Float32Array, across: number): number {
	let covered = 0;
	for (let j = 0; j < PIXELS; j++)
		for (let i = 0; i < across; i++) {
			const here = distances[j * across + i] as number;
			const beside = (distances[j * across + (i ^ 1)] as number) - here;
			const above = (distances[(j ^ 1) * across + i] as number) - here;
			const width = Math.max(Math.abs(beside) + Math.abs(above), 1e-4);
			const share = Math.min(Math.max((here - 0.5) / width + 0.5, 0), 1);
			covered += share * share * (3 - 2 * share);
		}
	return covered;
}

/** What the cards' blended outlines cover, as a share of what is due. */
function fullness(outlines: Outlines, cards: readonly Card[], line: Line, steeper: number): number {
	const values = distancesOf(steeper);
	const across = line.part.length;
	const distances = new Float32Array(PIXELS * across);
	const sums = new Float64Array(across);
	let covered = 0;
	let due = 0;
	for (const card of cards) {
		due += card.due;
		const { cells, stretches } = card;
		for (let j = 0; j < PIXELS; j++) {
			const v = (j + 0.5) / PIXELS - 0.5;
			sums.fill(0);
			for (let k = 0; k < cells.length; k++) {
				const [column, row] = cells[k] as readonly [number, number];
				outlines.addLine(column, row, 0.5 + v * (stretches[k] as number), line, values, sums);
			}
			for (let i = 0; i < across; i++)
				distances[j * across + i] = (sums[i] as number) / cells.length;
		}
		covered += fadedCover(distances, across);
	}
	return due > 0 ? covered / (PIXELS * across * due) : 1;
}

/**
 * Lets the distances outside the outlines fall off faster when the cards between the views cover
 * more than the object does. It changes the surface atlas's alpha outside the outlines alone, and
 * leaves a solid object, and a grid with a single line of views, as they are.
 *
 * @param surface The surface atlas, with its outlines stored.
 * @param range The texels outside an outline over which the stored distance falls to 0.
 * @param reach The card's half width as a share of the picture's half height.
 * @returns The texels over which it falls now.
 */
export function matchCover(
	surface: Uint8Array,
	atlas: OctahedralAtlas,
	texels: number,
	range: number,
	reach: number,
): number {
	const outlines = new Outlines(surface, atlas, texels);
	const cards = sampleCards(outlines, atlas, reach);
	// An even number of square pixels across the picture, which is as wide as the card.
	const line = lineAcross(2 * Math.max(Math.round((PIXELS * reach) / 2), 1), texels);
	if (range <= SHORTEST || fullness(outlines, cards, line, 1) <= 1) return range;
	let low = 0;
	let high = Math.log2(range / SHORTEST);
	for (let step = 0; step < STEPS; step++) {
		const middle = (low + high) / 2;
		if (fullness(outlines, cards, line, 2 ** middle) > 1) low = middle;
		else high = middle;
	}
	const steeper = 2 ** high;
	const values = distancesOf(steeper);
	for (let at = 3; at < surface.length; at += 4)
		surface[at] = Math.round(255 * (values[surface[at] as number] as number));
	return range / steeper;
}
