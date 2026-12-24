// Writes the island's list of sample files from the repository's pin: each file that the island's
// code names, with the start of its content's hash. Run it after a new pin of the sample files, once
// the island has been looked at with them:
//   bun tools/samples/island-files.ts
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleHashes } from '../lib/samples';

const root = join(import.meta.dir, '../..');
const files = sampleHashes(root, ['examples/showcase/island']);
writeFileSync(
	join(root, 'examples/showcase/island/files.json'),
	`${JSON.stringify(files, null, '\t')}\n`,
);
console.log(`${Object.keys(files).length} files`);
