// The tasks that the on-demand loader (shared/tasks.ts) sends to a job worker, or in the
// single-threaded build to the task worker: decoders and other code that loads on first use. Each
// request names its task, brings the compiled WebAssembly modules that this worker has not had yet,
// and the task's input. The worker imports the task's module once, runs it, and answers with its
// output or the reason it failed. The engine's own tasks are imported by name below; an add-on's
// task comes by the address of its module.

import { appEnds } from '../host/services/app-end';
import { now } from '../host/services/timers';
import { createInstance } from '../host/services/wasm';
import { resolveWorkerModule } from '../host/services/worker-wasm';
import { TaskLoadError } from '../shared/task-load-error';
import { moduleKey, TASK_WAKE } from '../shared/task-modules';

/**
 * A request of the loader: the task's number, its name, its input, the address of its module for a
 * task that the engine does not hold, and the compiled modules that this worker has not had before,
 * by key. Requests and answers are arrays, not objects. A worker receives a copy of each message, and
 * V8 gives a copied object a hidden class that it reaches by transitions it holds weakly. A full
 * garbage collection with no such object alive frees the class, and V8 discards every optimized
 * function that read it, so the code that handles each frame's tasks would compile again after every
 * collection. V8 holds an array's hidden class for the life of the page.
 */
/** A compiled WebAssembly module, or its bytes where a host cannot clone the module itself. */
export type TaskWasmModule = WebAssembly.Module | ArrayBuffer;

export type TaskRequest = [
	id: number,
	task: string,
	input: unknown,
	script: string | undefined,
	modules: [string, TaskWasmModule][] | undefined,
];

/**
 * Where a task failed: loading its module or its WebAssembly, or running it.
 *
 * @category api/tasks
 */
export type TaskStage = 'load' | 'run';

/**
 * An answer, an array as a request is: the task's number, its output and the ms that its run took
 * in the worker, or the task's number, no output, and where and why it failed. The loader reads
 * the run time to judge which kinds of task are short.
 */
export type TaskAnswer =
	| [id: number, output: unknown]
	| [id: number, output: unknown, ms: number]
	| [id: number, output: undefined, stage: TaskStage, message: string];

/**
 * The WebAssembly helpers that the task worker gives a task, so a task script needs no engine
 * import of its own.
 *
 * @category api/tasks
 */
export interface TaskHost {
	/** Makes an instance of a compiled module synchronously. */
	createInstance(
		module: WebAssembly.Module,
		imports?: Record<string, Record<string, unknown>>,
	): WebAssembly.Instance;
}

/**
 * A task's module, which the worker imports at the address that the task names. The module keeps
 * its state between tasks, and the engine imports it once in each worker that runs the task.
 *
 * @category api/tasks
 */
export interface TaskModule {
	/**
	 * Runs the task on `input`, with the compiled modules the loader sent by name and the worker's
	 * WebAssembly helpers. Throws a `TaskLoadError` when its code or WebAssembly cannot start.
	 */
	run(
		input: unknown,
		wasm: (name: string) => WebAssembly.Module,
		host: TaskHost,
	): TaskResult | Promise<TaskResult>;
}

/**
 * A task's output, and the objects that move to the loader with it rather than being copied.
 *
 * @category api/tasks
 */
export interface TaskResult {
	/** The task's answer, which the promise of `runTask` resolves with. */
	output: unknown;
	/** The objects that move to the loader with the output rather than being copied. */
	transfer?: Transferable[];
}

/** The engine's own tasks, which each load the first time this worker runs one. */
const ENGINE_TASKS: Record<string, () => Promise<TaskModule>> = {
	ktx2: () => import('../scene/ktx2-transcode'),
	grade: () => import('../scene/grade-task'),
	levels: () => import('../scene/levels-task'),
};

/** What the loader sends a worker: a request, or the wake message. */
export type TaskMessage = TaskRequest | typeof TASK_WAKE;

/** The receiving end of the loader's requests. */
export interface TaskSource {
	onmessage: ((event: MessageEvent<TaskMessage>) => unknown) | null;
	postMessage(message: TaskAnswer, transfer: Transferable[]): void;
}

/** What a worker that serves tasks waits on: `whenIdle` resolves once `idle` holds. */
export interface TaskServer {
	whenIdle(idle: () => boolean): Promise<void>;
}

/**
 * Serves the loader's tasks from `source`, and calls `finished` after each one. `whenIdle` resolves
 * once `idle` holds, checked after each task and at each wake message: a job worker waits there
 * until it has run every task that it was called for.
 */
export function serveTasks(source: TaskSource, finished: () => void = () => {}): TaskServer {
	const taskHost: TaskHost = { createInstance };
	const modules = new Map<string, WebAssembly.Module>();
	const loaded = new Map<string, Promise<TaskModule>>();
	let waiters: (() => void)[] = [];
	// One getter of compiled modules for each task module, kept for the worker's life. A task's
	// `run` often calls it on its first call alone, and the browser's optimized code of `run` checks
	// the function that call reached. A getter made for each call would die at the next full
	// garbage collection, and take that optimized code with it.
	const getters = new Map<string | undefined, (name: string) => WebAssembly.Module>();
	const wasmOf = (script: string | undefined) => {
		let getter = getters.get(script);
		if (!getter) {
			getter = (name: string) => {
				const module = modules.get(moduleKey(script, name));
				if (!module) throw new TaskLoadError(`the loader sent no ${name} module`);
				return module;
			};
			getters.set(script, getter);
		}
		return getter;
	};
	const load = (task: string, script: string | undefined): Promise<TaskModule> => {
		const key = script ?? task;
		let module = loaded.get(key);
		if (!module) {
			const engineTask = ENGINE_TASKS[task];
			module = script
				? (import(/* @vite-ignore */ script) as Promise<TaskModule>)
				: engineTask
					? engineTask()
					: Promise.reject(new TaskLoadError(`the engine has no task ${task}`));
			// A module that did not load lets the next request try again.
			module.catch(() => loaded.delete(key));
			loaded.set(key, module);
		}
		return module;
	};
	// When the app ends, the worker drops the engine's own tasks, so a task that packs a save need not
	// wait behind them. They get no answer, because a game must not take their end for a failure.
	const dropped = (script: string | undefined) => script === undefined && appEnds();
	const run = async (request: TaskRequest) => {
		const id = request[0];
		const script = request[3];
		const added = request[4];
		let stage: TaskStage = 'load';
		try {
			if (added)
				for (const [key, module] of added) modules.set(key, await resolveWorkerModule(module));
			const task = await load(request[1], script);
			if (dropped(script)) return;
			stage = 'run';
			const started = now();
			const { output, transfer = [] } = await task.run(request[2], wasmOf(script), taskHost);
			source.postMessage([id, output, now() - started], transfer);
		} catch (error) {
			if (dropped(script)) return;
			const message = error instanceof Error ? error.message : String(error);
			if (error instanceof Error && error.name === 'TaskLoadError') stage = 'load';
			source.postMessage([id, undefined, stage, message], []);
		} finally {
			finished();
			wakeWaiters();
		}
	};
	const wakeWaiters = () => {
		const woken = waiters;
		waiters = [];
		for (const wake of woken) wake();
	};
	source.onmessage = (event) => {
		const request = event.data;
		if (request === TASK_WAKE) wakeWaiters();
		else void run(request);
	};
	return {
		async whenIdle(idle) {
			while (!idle()) await new Promise<void>((resolve) => waiters.push(resolve));
		},
	};
}
