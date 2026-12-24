// The sample files that the island was built with, each with the start of its content's hash. A model
// that changes keeps its path, so an older pin of the sample files would draw the older town with no
// sign of it. The page compares this list with the hashes that the build gives.
import { samplesUnlike } from '../../lib/samples';
import files from './files.json';

/** Each sample file that the island loads, by its path, with the start of its SHA-256. */
export const ISLAND_FILES: Readonly<Record<string, string>> = files;

/** The error for sample files that differ from the ones the island was built with, if any do. */
export function wrongFiles(): Error | undefined {
	const unlike = samplesUnlike(ISLAND_FILES);
	if (unlike.length === 0) return undefined;
	return new Error(
		`island: the pinned sample files are not the ones that this scene was built with: ${unlike.join(', ')}. Pin the sample files that belong to this commit, and run bun run samples:fetch.`,
	);
}
