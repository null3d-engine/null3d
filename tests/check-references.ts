// Checks the folder of image test references without a browser: every reference that a manifest
// test needs in some place must exist, every file must be the reference of some test, and no two
// tests of one scene may keep one picture, or pictures that would pass as each other, which pass a
// test whose feature draws nothing. SwiftShader's pictures of one test may differ between GPU tiers
// no further than the real GPU's do, which finds a fault that a review accepted. A pull request that
// adds a test without both sets of references fails here, before the browsers run.
// From the repository root:
//   bun tests/check-references.ts
import { CLOSE_PICTURES } from './image/close-pictures.ts';
import { IMAGE_RUNS } from './image/manifest.ts';
import { SCRIPT_RUNS } from './image/script-runs.ts';
import { SOFTWARE_DIFFERENCES } from './image/software-differences.ts';
import { drawsIn, referenceProblemsOnDisk, SWIFTSHADER } from './lib/images.ts';

const { files, problems } = referenceProblemsOnDisk(
	[...IMAGE_RUNS, ...SCRIPT_RUNS],
	CLOSE_PICTURES,
	SOFTWARE_DIFFERENCES,
);
if (problems.length > 0) {
	console.error(
		`The image test references do not match the manifest (.dev/image-tests.md, "Adding a test"):\n${problems.map((problem) => `  ${problem}`).join('\n')}`,
	);
	process.exit(1);
}
const drawn = IMAGE_RUNS.filter((run) => drawsIn(run, SWIFTSHADER)).length;
console.log(
	`Every image test has its references: ${files} files. CI's software GPU draws ${drawn} of the manifest's ${IMAGE_RUNS.length} pictures.`,
);
