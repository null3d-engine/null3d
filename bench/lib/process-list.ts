// The list of every process on this computer, which a tool takes before and after a timing.
// `other-work.ts` compares two of them.
import { execFileSync } from 'node:child_process';
import { type ProcessList, parseProcessList } from './other-work.ts';

/** Every process now, and when the list was taken. */
export function listProcesses(): ProcessList {
	const text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,%cpu=,time=,comm='], {
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	});
	return { atMs: Date.now(), processes: parseProcessList(text) };
}
