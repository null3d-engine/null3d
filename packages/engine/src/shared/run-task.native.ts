// The public task hook of a native build: the same tasks, counted for the native page, which keeps the
// app's host open for the tasks that a game runs when its player leaves.

import { countTask } from '../host/task-watch.ts';
import { runTask as run } from './run-task.ts';

/** Runs a task in a job worker, beside the frames, and resolves with its output. */
export const runTask: typeof run = (task, input, transfer) => countTask(run(task, input, transfer));
