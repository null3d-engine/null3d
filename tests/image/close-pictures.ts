// The pairs of image tests of one scene whose references may pass as each other, each with the
// measured reason. The reference check (`closeReferenceProblems` in tests/lib/images.ts) fails any
// other pair whose pictures would pass as each other, since such a pair cannot show that the
// feature which tells its tests apart draws at all, and it fails an entry here that the references
// no longer need.
import type { ClosePictures } from '../lib/images.ts';

export const CLOSE_PICTURES: readonly ClosePictures[] = [];
