// What a minute of the sound scene on a phone must hold, read from the app's log. The sound check on a
// phone and the pass list for a release phone use the same rules. This file loads no engine code.

import type { NativeAudioStats } from '../../packages/engine/src/host/types.ts';
import { SCENE_RATE } from './sound-wav.ts';

/** The readings of one run, one a second. */
export const SECONDS = 60;
/** How far the samples of the whole run may lie from its length, as a part of it. */
const LENGTH_SLACK = 0.01;
/** The largest part of a second's samples that may be silent. */
const MOST_SILENT = 0.1;
/** A failure of the app, and a warning of the sound add-on. */
export const FAILURES = /NULL3D_SOUND_FAIL|FATAL EXCEPTION/;
const WARNINGS = /null3D sound:/;

export interface Reading extends NativeAudioStats {
	readonly second: number;
	readonly silent: boolean;
}

/** The seconds in which a phone may still make the ear filters, from the first sound on. */
const FILTER_SECONDS = 5;

/** The readings in a device log, in the order of their seconds. */
export function readingsOf(log: string): Reading[] {
	const found = new Map<number, Reading>();
	for (const [, json] of log.matchAll(/NULL3D_SOUND (\{[^}]*\})/g)) {
		const reading = JSON.parse(json as string) as Reading;
		found.set(reading.second, reading);
	}
	return [...found.values()].sort((a, b) => a.second - b.second);
}

/** What breaks the check's rules in a run's readings. Silence is named apart from the rest. */
export function problemsOf(
	readings: readonly Reading[],
	log: string,
): { silence: string[]; rest: string[] } {
	const rest: string[] = [];
	const seconds = readings.map((reading) => reading.second);
	if (seconds.length !== SECONDS || seconds.some((second, i) => second !== i + 1))
		rest.push(`the log holds ${seconds.length} of ${SECONDS} readings`);
	const stopped = readings.filter((reading) => !reading.running);
	if (stopped.length > 0) rest.push(`the output stood still in ${stopped.length} readings`);
	const frames = readings.reduce((sum, reading) => sum + reading.frames, 0);
	if (Math.abs(frames / (SECONDS * SCENE_RATE) - 1) > LENGTH_SLACK)
		rest.push(`the output took ${(frames / SCENE_RATE).toFixed(2)} s of sound`);
	const underruns = (readings.at(-1)?.underruns ?? 0) - (readings[0]?.underruns ?? 0);
	if (underruns !== 0) rest.push(`${underruns} underruns came after the first second`);
	rest.push(...log.split('\n').filter((line) => FAILURES.test(line) || WARNINGS.test(line)));
	const silence = readings
		.filter((reading) => reading.silentFrames > reading.frames * MOST_SILENT)
		.map((reading) => `second ${reading.second} is silent`);
	return { silence, rest };
}

/** What shows that a run of the ear filters played without them. */
function filterProblems(readings: readonly Reading[]): string[] {
	const plain = readings.filter((reading) => reading.second > FILTER_SECONDS && !reading.hrtf);
	return plain.length === 0
		? []
		: [`${plain.length} reading${plain.length === 1 ? '' : 's'} ran without the ear filters`];
}

/** The problems of a run: the silence rules, and the ear filters when it is not the silent control. */
export function phoneProblems(
	readings: readonly Reading[],
	log: string,
	silent: boolean,
): string[] {
	const { silence, rest } = problemsOf(readings, log);
	if (silent)
		return [
			...rest,
			// The silent control has no sound from a place, so it does not make the ear filters.
			...(silence.length === SECONDS ? [] : ['the silent control has sound']),
		];
	return [...rest, ...filterProblems(readings), ...silence];
}

/** Requires that the rules refuse a good run once each fault is added to it. */
export function checkRules(readings: readonly Reading[], log: string): string[] {
	const middle = SECONDS / 2;
	const later = (change: (reading: Reading) => Reading, only = false) =>
		readings.map((reading, i) =>
			i === middle || (i > middle && !only) ? change(reading) : reading,
		);
	const faults: [string, readonly Reading[], string?][] = [
		['one underrun', later((reading) => ({ ...reading, underruns: reading.underruns + 1 }))],
		['a missing second', readings.filter((_, i) => i !== middle)],
		['a stopped output', later((reading) => ({ ...reading, running: false }), true)],
		['a silent second', later((reading) => ({ ...reading, silentFrames: reading.frames }), true)],
		['equal-power panning', later((reading) => ({ ...reading, hrtf: false }), true)],
		['a file that did not load', readings, 'null3D sound: bird.wav did not load'],
	];
	return faults.map(([name, changed, line = '']) => {
		const { silence, rest } = problemsOf(changed, `${log}\n${line}`);
		if (silence.length + rest.length + filterProblems(changed).length === 0)
			throw new Error(`the check passes with ${name}`);
		return name;
	});
}
