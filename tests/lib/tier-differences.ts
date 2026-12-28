// Finds a SwiftShader reference that holds a fault, from the references alone. A review accepts what
// CI drew, and a fault that CI drew looks like any other new picture there. The real GPU's set tells
// them apart: the GPU paths may differ on SwiftShader about as much as they do on the real GPU. So a
// SwiftShader picture that strays from its other tiers further than that is wrong on one of them.
// A test that SwiftShader draws on one tier alone compares with the real GPU's picture of that tier.
import { join } from 'node:path';
import { type RgbaImage, TIERS, type Tier } from '../../bench/lib/parity.ts';

/** A pixel counts as different when some color channel moves by more levels of 255 than this. */
const LEVELS = 25;

/**
 * How many more percentage points of a picture's pixels two tiers may differ in on SwiftShader than
 * on the real GPU. A local exposure fault on WebGL2 stood 1.8 points past the real GPU's figure, and
 * all but a few of the scenes stay within 0.3.
 */
const TIER_POINTS = 0.5;

/**
 * How many more pixels of one 16 x 16 block may differ between two tiers on SwiftShader than on the
 * real GPU, where a pixel counts from fewer levels. A picture on one tier alone may differ in as many
 * from the real GPU's. A share of the whole picture lets a small or a dark thing go missing: a dark
 * hall's lost shadows moved 0.5% of its pixels by 10 to 30 levels, but filled a block. Edges that
 * round otherwise make lines, and a block of them holds at most 67 past the real GPU's figure.
 */
const BLOCK = 16;
const BLOCK_LEVELS = 12;
const BLOCK_PIXELS = 100;

/**
 * How many percentage points of its pixels a picture on one tier alone may differ in from the real
 * GPU's. The largest with no reason of its own is 0.52.
 */
const ALONE_POINTS = 1;

const SOFTWARE = 'chromium-swiftshader';
const REAL = 'chrome-real-gpu';

/** Tests whose SwiftShader pictures differ further, with the most that they may and the reason. */
export interface TierDifference {
	tests: readonly string[];
	/** The most percentage points past the real GPU's own difference that the tests may stand. */
	atMost: number;
	/** The most pixels of one block past the real GPU's, where a patch differs and not only lines. */
	blockAtMost?: number;
	reason: string;
}

/** Two pictures of one test that differ further than the check allows. */
export interface FoundDifference {
	test: string;
	/** The SwiftShader references that may hold the fault, from the folder of references. */
	files: readonly string[];
	/** The percentage points past what the real GPU's pictures allow. */
	points: number;
	/** The pixels of the block that differs most, past what the real GPU's pictures allow. */
	block: number;
	problem: string;
}

/** How far two pictures of one size differ. */
interface Difference {
	/** The share of pixels that differ by more than `LEVELS`, in percent. */
	percent: number;
	/** The most pixels of one 16 x 16 block that differ by more than `BLOCK_LEVELS`. */
	block: number;
}

/** Counts the pixels in which two pictures differ, over the whole picture and in its worst block. */
export function differenceOf(a: RgbaImage, b: RgbaImage): Difference {
	if (a.width !== b.width || a.height !== b.height) return { percent: 100, block: BLOCK * BLOCK };
	const columns = Math.ceil(a.width / BLOCK);
	const blocks = new Uint16Array(columns * Math.ceil(a.height / BLOCK));
	let count = 0;
	for (let i = 0; i < a.data.length; i += 4) {
		let levels = 0;
		for (let channel = i; channel < i + 3; channel++)
			levels = Math.max(
				levels,
				Math.abs((a.data[channel] as number) - (b.data[channel] as number)),
			);
		if (levels > LEVELS) count++;
		if (levels <= BLOCK_LEVELS) continue;
		const x = (i / 4) % a.width;
		const y = Math.floor(i / 4 / a.width);
		const at = Math.floor(y / BLOCK) * columns + Math.floor(x / BLOCK);
		blocks[at] = (blocks[at] as number) + 1;
	}
	return {
		percent: (count * 100) / (a.width * a.height),
		block: blocks.reduce((most, pixels) => Math.max(most, pixels), 0),
	};
}

const shown = (percent: number) => `${percent.toFixed(2)}%`;

/**
 * Every test of `tests` whose SwiftShader references differ too far, over the pictures that `picture`
 * gives, or undefined for one that does not exist. `lighter` names the tests that draw a lighter
 * scene on SwiftShader, whose pictures the real GPU's cannot judge one by one.
 */
export function tierDifferences(
	tests: Iterable<string>,
	picture: (file: string) => RgbaImage | undefined,
	lighter: ReadonlySet<string>,
): FoundDifference[] {
	const found: FoundDifference[] = [];
	for (const test of tests) {
		const fileOf = (set: string, tier: Tier) => join(set, tier, `${test}.png`);
		const drawn = TIERS.flatMap((tier) => {
			const software = picture(fileOf(SOFTWARE, tier));
			return software ? [{ tier, software, real: picture(fileOf(REAL, tier)) }] : [];
		});
		const [alone] = drawn;
		if (alone?.real && drawn.length === 1 && !lighter.has(test)) {
			const { percent: points, block } = differenceOf(alone.software, alone.real);
			const file = fileOf(SOFTWARE, alone.tier);
			if (points > ALONE_POINTS || block > BLOCK_PIXELS)
				found.push({
					test,
					files: [file],
					points,
					block,
					problem:
						points > ALONE_POINTS
							? `${file} differs from ${fileOf(REAL, alone.tier)} in ${shown(points)} of its pixels, and at most ${shown(ALONE_POINTS)} may`
							: `${file} differs from ${fileOf(REAL, alone.tier)} by more than ${BLOCK_LEVELS} levels in ${block} pixels of one block of ${BLOCK} x ${BLOCK}, and at most ${BLOCK_PIXELS} may`,
				});
		}
		for (const [index, a] of drawn.entries())
			for (const b of drawn.slice(index + 1)) {
				if (!a.real || !b.real) continue;
				const software = differenceOf(a.software, b.software);
				if (software.percent <= TIER_POINTS && software.block <= BLOCK_PIXELS) continue;
				const real = differenceOf(a.real, b.real);
				const points = software.percent - real.percent;
				const block = software.block - real.block;
				if (points <= TIER_POINTS && block <= BLOCK_PIXELS) continue;
				const files = [fileOf(SOFTWARE, a.tier), fileOf(SOFTWARE, b.tier)];
				const problem =
					points > TIER_POINTS
						? `${files.join(' and ')} differ in ${shown(software.percent)} of their pixels, and the real GPU's pictures on those tiers in ${shown(real.percent)}: at most ${TIER_POINTS} points more may`
						: `${files.join(' and ')} differ by more than ${BLOCK_LEVELS} levels in ${software.block} pixels of one block of ${BLOCK} x ${BLOCK}, and the real GPU's pictures on those tiers in at most ${real.block}: at most ${BLOCK_PIXELS} more may`;
				found.push({ test, files, points, block, problem });
			}
	}
	return found;
}

/** What to do about a picture that the check refuses. */
export const DIFFERENCE_ADVICE =
	"Look at each beside the real GPU's picture. If one shows a fault, mend the fault and draw it again. If the scene's look moved, accept the real GPU's pictures first, then every tier of the test together. If the difference is SwiftShader's own, record it in tests/image/software-differences.ts";

/** The differences that no entry of `known` allows. */
export const unknownDifferences = (
	found: readonly FoundDifference[],
	known: readonly TierDifference[],
): FoundDifference[] =>
	found.filter(
		({ test, points, block }) =>
			!known.some(
				({ tests, atMost, blockAtMost = BLOCK_PIXELS }) =>
					tests.includes(test) && points <= atMost && block <= blockAtMost,
			),
	);

/**
 * What is wrong with the SwiftShader references among `files`, paths from the folder of references:
 * each difference that `known` does not allow, and each test of `known` that no longer needs it.
 */
export function tierDifferenceProblems(
	files: readonly string[],
	picture: (file: string) => RgbaImage | undefined,
	lighter: ReadonlySet<string>,
	known: readonly TierDifference[],
): string[] {
	const tests = new Set(
		files.flatMap((file) => {
			const [set, , name = ''] = file.split('/');
			return set === SOFTWARE ? [name.replace(/\.png$/, '')] : [];
		}),
	);
	const found = tierDifferences([...tests].sort(), picture, lighter);
	const differing = new Set(found.map(({ test }) => test));
	return [
		...unknownDifferences(found, known).map(({ problem }) => `${problem}. ${DIFFERENCE_ADVICE}`),
		...known
			.flatMap((entry) => entry.tests)
			.filter((test) => !differing.has(test))
			.map(
				(test) =>
					`tests/image/software-differences.ts records ${test}, whose pictures no longer differ further than the check allows. Remove it`,
			),
	];
}
