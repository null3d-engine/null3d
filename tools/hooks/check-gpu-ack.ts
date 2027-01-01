// Pull request guard for the `GPU-Checked:` trailer (AGENTS.md, "Commit gates"). CI's benchmark job
// has no GPU timer, so a pull request that changes shaders or how the engine draws runs the GPU
// check on a computer with a GPU of its own, and puts the line it prints on a commit. The trailer
// may sit on any commit of the range, since one measurement of the branch's build answers for all
// of it. CI reads it through check-trailers.ts, over the whole range, since each commit need not
// carry a check of its own.
import {
	bearingFiles,
	effectiveMessage,
	findAckValues,
	isBareAck,
	summarizeBearing,
} from './commit-ack';

/** The trailer that records a pull request's GPU check. */
export const GPU_CHECK_TRAILER = 'GPU-Checked';

/**
 * Paths whose changes can change the GPU's work per frame: the shader library and its compiler,
 * the core's renderer, which plans each frame's passes and draws, the GPU backends, the render loop
 * and the quality presets, less their tests.
 */
export const GPU_BEARING_PATTERNS: RegExp[] = [
	/^crates\/null3d-shaders\/(src|wgsl)\//,
	/^crates\/null3d-shaders\/shaders\.toml$/,
	/^crates\/null3d-render\/src\//,
	/^packages\/engine\/src\/(gpu|render|quality)\/(?!.*\.test\.ts$)/,
	// The rows of the preset table that the asset tool reads too.
	/^packages\/engine\/quality\//,
];

export const gpuBearingFiles = (files: readonly string[]) =>
	bearingFiles([...files], GPU_BEARING_PATTERNS);

/** A commit that main's squash keeps, with the files it changes and when it was authored. */
export interface CommitWithFiles {
	sha: string;
	message: string;
	files: readonly string[];
	authoredAt?: string;
}

/**
 * Why a pull request's commits lack the GPU check, or null when they need none or have it. The
 * commits come newest first, as `keptCommits` gives them.
 */
export function gpuCheckProblem(commits: readonly CommitWithFiles[]): string | null {
	const last = commits.findIndex((commit) => gpuBearingFiles(commit.files).length > 0);
	const changing = commits[last];
	if (!changing) return null;
	// The line may sit on any commit of the pull request, not only on the newest one that touches
	// the GPU's code. A branch that lands a dozen features a night would otherwise go red on every
	// landing, which says nothing about whether a check was taken. The measurement covers the whole
	// branch's build, so one line answers for all of it; a later drawing change re-takes it.
	const values = commits.flatMap((commit) =>
		findAckValues(effectiveMessage(commit.message), GPU_CHECK_TRAILER, commit.authoredAt),
	);
	if (values.some((value) => !isBareAck(value))) return null;
	const commit = `${changing.sha.slice(0, 8)} ${changing.message.split('\n')[0]}`;
	return values.length > 0
		? `GPU-Checked value "${values[0]}" records no check: put the line that bun run bench:gpu-check prints on the commit`
		: `${commit} changes how the GPU draws (${summarizeBearing(gpuBearingFiles(changing.files))}), but no commit of the range has a GPU-Checked: trailer. Run bun run bench:gpu-check on a computer with a GPU of its own, and put the line it prints on a plain commit; an empty commit is fine (.dev/pull-requests.md).`;
}
