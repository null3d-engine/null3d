// The size check's judging: how each file's size after Brotli changed against a build of a base
// commit, which files grew past the limit, which commit the check compares with, and the tables
// that show each file's growth. The base is main's own build, so no size record is committed. The
// functions here do no file or process work: tools/build-wasm.ts builds the base, reads the
// commits and prints.
import { isCombosPart, isFirstUseShaderPart, type SizeEntry } from './size-report';

/** Growth after Brotli over the base build that fails the check unless a trailer explains it. */
export const MAX_GROWTH = 0.02;

/**
 * The fewest bytes after Brotli that a file must grow by to fail the check. Below it, a small file's
 * growth comes from the hashed names of the files it imports or loads and the bundler's short names
 * for them, which change with nearly every change to the engine, not from code of its own. A file
 * larger than the floor divided by the share limit fails on its share alone, as before.
 */
export const MIN_GROWTH_BYTES = 64;

/** A file's size after Brotli in the base build and in this build. A build that lacks the file has none. */
export interface SizeChange {
	file: string;
	base?: number;
	head?: number;
}

/** Each file of either build: this build's files in its order, then the files that only the base has. */
export function compareSizes(
	base: Readonly<Record<string, Pick<SizeEntry, 'brotli'>>>,
	head: Readonly<Record<string, Pick<SizeEntry, 'brotli'>>>,
): SizeChange[] {
	const files = [...Object.keys(head), ...Object.keys(base).filter((file) => !(file in head))];
	return files.map((file) => ({ file, base: base[file]?.brotli, head: head[file]?.brotli }));
}

/** The change as a share of the base size, so 0.021 is 2.1%. A new file grows without limit. */
export function growthOf({ base, head }: SizeChange): number {
	if (head === undefined) return -1;
	if (base === undefined) return Number.POSITIVE_INFINITY;
	return (head - base) / base;
}

/**
 * True when a file is new, or grew both by more than the share limit and by at least the byte
 * floor. Such a file fails the check unless a trailer explains it.
 */
export function overLimit(change: SizeChange): boolean {
	const { base, head } = change;
	if (head === undefined) return false;
	if (base === undefined) return true;
	return growthOf(change) > MAX_GROWTH && head - base >= MIN_GROWTH_BYTES;
}

/** The files that grew past the limit, new files among them. */
export function grownFiles(changes: readonly SizeChange[]): SizeChange[] {
	return changes.filter(overLimit);
}

/**
 * The bytes after Brotli by which two machines' builds of one commit can differ in a file. Each file
 * names others by hashed names, and the threaded core's bytes, and so its hash, differ between a
 * Mac and CI's Linux runners. Measured, the page files differ by 2 to 45 bytes.
 */
export const MACHINE_MARGIN_BYTES = 64;

/** The size after Brotli at which a file of `base` bytes first fails the check. */
export function failingSize(base: number): number {
	return Math.max(Math.floor(base * (1 + MAX_GROWTH)) + 1, base + MIN_GROWTH_BYTES);
}

/**
 * True when a file grew by more than the machines' margin and stopped under the limit by no more
 * than that margin, so another machine's build of the same commit can fail it. A small file, whose
 * limit is the byte floor, cannot grow by the margin and stay under it, so it never counts.
 */
export function nearLimit(change: SizeChange): boolean {
	const { base, head } = change;
	if (base === undefined || head === undefined || overLimit(change)) return false;
	return head - base > MACHINE_MARGIN_BYTES && failingSize(base) - head <= MACHINE_MARGIN_BYTES;
}

/** The commit that the size check compares with, before git resolves it. */
export type BaseChoice =
	/** A commit that git can name, such as a branch, a tag or `HEAD^`. */
	| { ref: string; why: string }
	/** HEAD's merge base with a branch of `origin`, which the check fetches first. */
	| { branch: string; why: string };

/**
 * The base of the size check. `--base <ref>` names it. A push to main compares with the commit that
 * main pointed to before the push, which CI passes as `PUSH_BEFORE`, so the push's growth and
 * trailers are those of every commit after main's old tip. A push to main with no such commit
 * compares with the commit before. Every other run compares with HEAD's merge base with main: a
 * pull request's run judges the whole pull request, since a newer push cancels its run in progress,
 * and a check of each push alone would then miss the cancelled one.
 */
export function chooseBase(
	ref: string | undefined,
	env: Readonly<Record<string, string | undefined>>,
): BaseChoice {
	if (ref) return { ref, why: 'the commit that --base names' };
	if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main') {
		const before = env.PUSH_BEFORE ?? '';
		if (before && !/^0+$/.test(before))
			return { ref: before, why: "main's commit before this push" };
		return { ref: 'HEAD^', why: 'the commit before on the branch, as the push names none' };
	}
	return { branch: 'main', why: 'the merge base with origin/main' };
}

const bytes = (n: number | undefined) => (n === undefined ? '-' : n.toLocaleString('en-US'));

/** The growth in words: a signed percentage to one decimal, or new, or removed. */
export function growthText(change: SizeChange): string {
	if (change.head === undefined) return 'removed';
	if (change.base === undefined) return 'new';
	const tenths = Math.round(growthOf(change) * 1000);
	if (tenths === 0) return '0.0%';
	return `${tenths > 0 ? '+' : ''}${(tenths / 10).toFixed(1)}%`;
}

/**
 * The verdict on a file: blank within the limit, else the commit whose trailer explains its growth,
 * or that a file that loads on a feature's first use needs no trailer.
 */
function verdict(change: SizeChange, explainedBy: ReadonlyMap<string, string>): string {
	if (!overLimit(change)) return '';
	const commit = explainedBy.get(change.file);
	if (commit) return `explained in ${commit.slice(0, 8)}`;
	return firstUseShaderFile(change.file) ? 'loads on first use, needs no trailer' : 'not explained';
}

/** The growth of each file against the base, as lines for the log. */
export function growthLines(
	changes: readonly SizeChange[],
	explainedBy: ReadonlyMap<string, string>,
): string[] {
	const row = (cells: readonly string[]) => {
		const [file = '', base = '', head = '', growth = '', note = ''] = cells;
		return `  ${file.padEnd(28)} ${base.padStart(10)} ${head.padStart(12)} ${growth.padStart(9)}  ${note}`.trimEnd();
	};
	return [
		row(['file', 'base', 'this build', 'growth']),
		...changes.map((change) =>
			row([
				change.file,
				bytes(change.base),
				bytes(change.head),
				growthText(change),
				verdict(change, explainedBy),
			]),
		),
	];
}

/**
 * How many shader files that load on a feature's first use the job summary lists. A build has
 * thousands of them, and GitHub drops a whole summary of more than 1 MB.
 */
const SUMMARY_FIRST_USE_FILES = 200;

/**
 * The changes that the job summary lists: every file that a page can load at its start, and the
 * first-use shader files that changed by the most bytes. `left` counts the files it leaves out.
 */
function summaryRows(changes: readonly SizeChange[]): { rows: SizeChange[]; left: number } {
	const moved = (change: SizeChange) => Math.abs((change.head ?? 0) - (change.base ?? 0));
	const firstUse = changes.filter((change) => firstUseShaderFile(change.file));
	const listed = new Set(
		firstUse.toSorted((a, b) => moved(b) - moved(a)).slice(0, SUMMARY_FIRST_USE_FILES),
	);
	return {
		rows: changes.filter((change) => !firstUseShaderFile(change.file) || listed.has(change)),
		left: firstUse.length - listed.size,
	};
}

/**
 * The growth of the files against the base, as Markdown for CI's job summary. The log lists every
 * file, and the summary leaves out the first-use shader files that changed least.
 */
export function growthSummary(
	changes: readonly SizeChange[],
	explainedBy: ReadonlyMap<string, string>,
	base: string,
): string {
	const { rows, left } = summaryRows(changes);
	return [
		'### Download sizes against the base',
		'',
		`The base is ${base}. Sizes are bytes after Brotli. A file that grows more than ${MAX_GROWTH * 100}% and by ${MIN_GROWTH_BYTES} bytes or more needs a \`Size-Growth:\` trailer that names it and gives the reason.`,
		'',
		'| File | Base | This build | Growth | Over the limit |',
		'| --- | ---: | ---: | ---: | --- |',
		...rows.map(
			(change) =>
				`| \`${change.file}\` | ${bytes(change.base)} | ${bytes(change.head)} | ${growthText(change)} | ${verdict(change, explainedBy)} |`,
		),
		'',
		...(left > 0
			? [
					`${left.toLocaleString('en-US')} more shader files load on a feature's first use and changed by less. The job's log lists them.`,
					'',
				]
			: []),
	].join('\n');
}

/**
 * True for a file that loads only on the first use of a feature: one of the shader families' tables
 * or combination loaders. Such a file is absent from a page's start download whether it is new or
 * grows, because the feature that names it asks for it, and its own budget caps it. It therefore
 * needs no Size-Growth trailer, and one change to a shared shader library moves thousands of them.
 */
function firstUseShaderFile(file: string): boolean {
	const name = file.startsWith('js/') ? file.slice(3) : file;
	return isFirstUseShaderPart(name) || isCombosPart(name);
}

/**
 * A warning for each file near the limit with no trailer to explain it: it passes here, and CI's
 * build of the same commit can fail it.
 */
export function nearLimitWarnings(
	changes: readonly SizeChange[],
	explainedBy: ReadonlyMap<string, string>,
): string[] {
	return changes
		.filter(nearLimit)
		.filter((change) => !explainedBy.has(change.file) && !firstUseShaderFile(change.file))
		.map(
			(change) =>
				`${change.file} grew ${growthText(change)} after Brotli, to ${bytes(change.head)} bytes, ${failingSize(change.base as number) - (change.head as number)} under the limit, and another machine's build can differ by up to ${MACHINE_MARGIN_BYTES}: CI may fail it unless a Size-Growth trailer names it`,
		);
}

/** A problem for each file that grew past the limit with no trailer to explain it. */
export function growthProblems(
	changes: readonly SizeChange[],
	explainedBy: ReadonlyMap<string, string>,
): string[] {
	return grownFiles(changes)
		.filter((change) => !explainedBy.has(change.file))
		.filter((change) => !firstUseShaderFile(change.file))
		.map((change) =>
			change.base === undefined
				? `${change.file} is new, ${bytes(change.head)} bytes after Brotli, and no Size-Growth trailer names it`
				: `${change.file} grew ${growthText(change)} after Brotli, from ${bytes(change.base)} to ${bytes(change.head)} bytes, and no Size-Growth trailer names it`,
		);
}

/**
 * A warning of the size check as the log prints it. Under GitHub Actions it is an annotation, which
 * the run's page shows, since a line in a long log goes unread; the annotation's text escapes `%`
 * and line breaks.
 */
export function warningLine(
	warning: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): string {
	if (!env.GITHUB_ACTIONS) return `warning: ${warning}`;
	const text = warning.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
	return `::warning title=Size check::${text}`;
}
