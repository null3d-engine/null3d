// The count of the tasks that a game runs, for the native page: a task that packs a save can hold the
// app's close. The page and the sketch can each have a copy of this module, so the thread's global object
// keeps the count.

interface GameTasks {
	/** The tasks that have not answered. */
	running: number;
	/** Hears each change of the count, while a page watches. */
	changed: (() => void) | undefined;
}

/** The key of the count on the thread's global object. */
const TASKS = Symbol.for('null3d.gameTasks');
const thread = globalThis as { [TASKS]?: GameTasks };
thread[TASKS] ??= { running: 0, changed: undefined };
const tasks: GameTasks = thread[TASKS];

const change = (by: number): void => {
	tasks.running += by;
	tasks.changed?.();
};
const answered = (output: unknown): unknown => {
	change(-1);
	return output;
};
const failed = (error: unknown): never => {
	change(-1);
	throw error;
};

/** Counts a task until it has answered, and returns its answer for the caller. */
export function countTask<T>(answer: Promise<T>): Promise<T> {
	change(1);
	return answer.then(answered, failed) as Promise<T>;
}

/** How many tasks of the game have not answered. */
export const runningTasks = (): number => tasks.running;

/** Calls `changed` at each change of that count from now on, or stops that. */
export function watchTasks(changed?: () => void): void {
	tasks.changed = changed;
}
