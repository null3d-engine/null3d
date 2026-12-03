// A counter-only stand-in for the drawing thread's GPU backend, for the integrated replay mode.
// It implements the small interface that the engine's real `FrameReplay` asks of a backend: it
// accepts the published draw list from engine memory, walks its op headers, and counts the
// commands. It issues no GPU calls and copies no bytes, so it measures the FrameReplay path and a
// list walk, not a browser's WebGPU replay.

import { GpuMemory } from '../../../../packages/engine/src/gpu/memory';

/** The counters that the replay path reads from a backend. */
export interface ReplayCounts {
	uploadBytes: number;
	drawCalls: number;
	dispatches: number;
	pipelines: number;
	skippedDraws: number;
	objects: number;
	triangles: number;
	instances: number;
}

/** What a list walk found. */
export interface ListWalk {
	commands: number;
	words: number;
}

/**
 * The mock backend. `prepare` and `restStart` treat the whole list as the draw section, since the
 * benchmark copies a frame recording that creates no pipelines; `replay` walks it.
 */
export class MockReplayBackend {
	building = false;
	counts: ReplayCounts = emptyCounts();
	readonly gpuMemory = new GpuMemory();
	readonly joins = { onFailed: (_template: number) => {} };
	readSink: unknown = undefined;
	/** The last list walked, for the result's counters. */
	lastWalk: ListWalk = { commands: 0, words: 0 };
	/** Lists walked since the last reset. */
	listsWalked = 0;

	prepare(_words: Uint32Array, start: number, _end: number): number {
		return start;
	}

	restStart(_words: Uint32Array, start: number, _end: number): number {
		return start;
	}

	replay(words: Uint32Array, _floats: Float32Array, start: number, end: number): void {
		let at = start;
		let commands = 0;
		while (at < end) {
			const header = words[at] as number;
			const length = header >>> 8;
			if (length === 0) break;
			commands++;
			at += length;
		}
		this.counts.drawCalls = commands;
		this.counts.uploadBytes = 0;
		this.lastWalk = { commands, words: at - start };
		this.listsWalked++;
	}

	resetCounts(): void {
		this.counts = emptyCounts();
	}

	buildEarly(_list: Uint32Array): void {}

	takeListing(): Uint32Array | undefined {
		return undefined;
	}
}

function emptyCounts(): ReplayCounts {
	return {
		uploadBytes: 0,
		drawCalls: 0,
		dispatches: 0,
		pipelines: 0,
		skippedDraws: 0,
		objects: 0,
		triangles: 0,
		instances: 0,
	};
}
