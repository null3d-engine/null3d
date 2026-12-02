// Prints the tests of one zero-copy result and exits non-zero when any check failed.
//   node check-result.mjs <result.json>

import fs from 'node:fs';

const result = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
for (const entry of result.tests) {
	console.log(
		`${entry.ok ? 'PASS' : 'FAIL'} ${entry.name}${entry.error ? `: ${entry.error}` : ''}`,
	);
}
console.log(`device: ${result.platform}, all tests passed: ${result.conclusion.allTestsPassed}`);
process.exit(result.conclusion.allTestsPassed ? 0 : 1);
