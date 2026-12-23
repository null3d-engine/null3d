// The task module of the motion vectors sketch: where a box that moves at a steady speed stands at
// a frame's time, as a simulation that runs on the job workers gives it.

import type { TaskResult } from '@null3d/engine';
import { MOTION_HOLD } from '../lib/motion-vectors';

export function run(input: unknown): TaskResult {
	const { now, speed } = input as { now: number; speed: number };
	return { output: { now, x: (now - MOTION_HOLD) * speed } };
}
