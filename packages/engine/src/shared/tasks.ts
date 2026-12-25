// The on-demand loader: one way to load WebAssembly and code that a page needs only on first use,
// for the engine's own decoders and for add-ons alike. It runs in the thread that runs the sketch,
// and an add-on declares its tasks through the public runTask (shared/run-task.ts), which loads
// this module on first use.
//
// It compiles each WebAssembly module once per page with WebAssembly.compileStreaming, and posts
// the compiled module to each worker that runs it, which only instantiates it. Tasks run in the
// engine's job workers: a job worker leaves the job loop between frame jobs to run its tasks, and
// while the first worker is reserved for frames the first of two or more takes no new task, so one
// always serves frames. A setup that lifts the reservation lets every worker take a task while no
// frame draws. A job worker holds one task at a time, or two while both are of a kind whose runs
// are short: the later tasks wait on this thread, and each goes to the first worker with room, so a
// burst of long tasks spreads over the workers that start as it asks for them. The page says which
// job workers run, each as soon as it is ready, and the first task runs on the first that is. A
// worker whose script or its core did not load is left out of the tasks, because it would never
// answer, and where no job worker is left to take them the loader starts one task worker with its
// first task. The glTF worker takes compiled modules from the loader too (scene/gltf.ts). When the
// engine on this thread stops, the loader stops its task worker and fails the tasks that wait, and
// the next engine's tasks start afresh.
//
// A thread can hold two copies of this module: in a production build, the sketch worker runs the
// engine's worker code, and the sketch's bundle, the add-ons' tasks among it, imports the engine
// again from the page's file. Both reach the same job workers' ports, and a port has one handler
// for its answers, so the thread's runners and compiled modules live on the thread's global
// object under registered symbols, which every copy shares. Each copy's runners would number their
// tasks alike and take each other's answers, and a task whose answer went to the other copy would
// never end.

import type { WorkerReply } from '../workers/protocol';
import type { TaskAnswer, TaskRequest } from '../workers/tasks';
import { helpersAreHosted, onEngineStop } from './helper-workers';
import { TaskFailure } from './task-failure';
import { type JobTaskHost, jobTasks, taskTakers } from './task-host';
import { moduleKey, TASK_WAKE } from './task-modules';
import { taskEnded, taskStarted } from './task-pending';
import { compileWasm, type WasmError } from './wasm';
import { bootstrapFailure, spawnWorker, watchWorkerError } from './worker-start';

/**
 * How long the first task waits for the page's word on which job workers run, in ms. The word comes
 * as soon as the first worker that the thread asked for has started, so it follows its download. A
 * page that never says gives the workers the thread asked for, as before the page could say at all.
 */
const ANNOUNCE_WAIT_MS = 10_000;

/** How often it looks for the page's word while it waits, in ms. */
const ANNOUNCE_POLL_MS = 4;

/**
 * A WebAssembly file that a task runs. The engine compiles it once per page and sends the compiled
 * module to each worker that runs the task, which instantiates it there.
 *
 * @category api/tasks
 */
export interface WasmFile {
	/** The name that the module goes by in the task's `run`, and in error messages. */
	name: string;
	/** The file's address, written as `new URL('<file>', import.meta.url)` so bundlers ship it. */
	url: URL;
	/** What the file is, as error messages name it, such as "the splat sorter". */
	what: string;
}

/**
 * Work that runs in a job worker, beside the frames.
 *
 * @category api/tasks
 */
export interface Task {
	/**
	 * The task's name. The engine's own tasks have names of their own, so give an add-on's task
	 * another one.
	 */
	name: string;
	/**
	 * The address of the task's module, written as `new URL('<file>', import.meta.url)` so bundlers
	 * ship it. The module exports `run`, which the worker calls once per task. A task without a
	 * script names one of the engine's own tasks.
	 */
	script?: URL;
	/** The WebAssembly files that the task's module runs, each with a name of its own. */
	wasm?: readonly WasmFile[];
}

/** The keys of the thread's state on its global object, which every copy of this module shares. */
const COMPILED = Symbol.for('null3d.compiledModules');
const RUNNERS = Symbol.for('null3d.taskRunners');
const thread = globalThis as {
	[COMPILED]?: Map<string, Promise<WebAssembly.Module>>;
	[RUNNERS]?: ThreadRunners;
};
/** The thread's compiled modules, by address, which the first copy of this module makes. */
const compiled = thread[COMPILED] ?? new Map<string, Promise<WebAssembly.Module>>();
thread[COMPILED] = compiled;

/** The href of each URL that a task names, so a task in every frame copies no string. */
const HREFS = new WeakMap<URL, string>();

/** The compiled module of each file that has finished compiling, so a later task reads it at once. */
const RESOLVED = new WeakMap<URL, WebAssembly.Module>();

/** The href of `url`, made once. */
export function hrefOf(url: URL): string {
	let href = HREFS.get(url);
	if (href === undefined) {
		href = url.href;
		HREFS.set(url, href);
	}
	return href;
}

/** The download of each file that `downloadEarly` started and no compile has taken yet. */
const early = new Map<string, Promise<Response>>();

/**
 * Starts the download of a WebAssembly file whose compile comes later, which then takes this
 * download. A file that compiles or downloads already starts nothing.
 */
export function downloadEarly(file: WasmFile): void {
	const key = hrefOf(file.url);
	if (compiled.has(key) || early.has(key)) return;
	const download = fetch(file.url);
	download.catch(() => {});
	early.set(key, download);
}

/**
 * Downloads and compiles a WebAssembly file once per thread: every later call gets the same
 * module. The compile takes a download that `downloadEarly` started. A failed download or compile
 * lets a later call try again.
 */
export function compileOnce(file: WasmFile, error: WasmError): Promise<WebAssembly.Module> {
	const key = hrefOf(file.url);
	let module = compiled.get(key);
	if (!module) {
		// An early download that failed is fetched once more, so its failure is not the load's.
		const started = early.get(key)?.then(
			(response) => (response.ok ? response : fetch(file.url)),
			() => fetch(file.url),
		);
		early.delete(key);
		module = compileWasm(file.url, file.what, error, undefined, started).then((result) => {
			RESOLVED.set(file.url, result.module);
			return result.module;
		});
		module.catch(() => compiled.delete(key));
		compiled.set(key, module);
	}
	return module;
}

/** The compiled module of `file`, when its compile has finished, so a task reads it without a promise. */
export function compiledModule(file: WasmFile): WebAssembly.Module | undefined {
	return RESOLVED.get(file.url);
}

/** The key of each of a task's WebAssembly files in a worker, so a task in every frame copies no string. */
const MODULE_KEYS = new WeakMap<Task, Map<string, string>>();

/** The worker's key of the WebAssembly file that `task` names, made once. */
export function keyOf(task: Task, script: string | undefined, name: string): string {
	let keys = MODULE_KEYS.get(task);
	if (keys === undefined) {
		keys = new Map();
		MODULE_KEYS.set(task, keys);
	}
	let key = keys.get(name);
	if (key === undefined) {
		key = moduleKey(script, name);
		keys.set(name, key);
	}
	return key;
}

/** A worker that runs tasks, as the loader sees it. */
interface Runner {
	/**
	 * Sends a request. Returns true when it left this thread now, or false when it waits for the
	 * worker's port: the modules that it carries count as delivered only once it goes.
	 */
	send(request: TaskRequest, transfer: Transferable[]): boolean;
	/** The modules this worker already has. */
	readonly modules: Set<string>;
	/** Its tasks that have not answered. */
	running: number;
	/** Those of its tasks whose kind is not known to be short. */
	long: number;
	/** The most tasks it holds at once. Later tasks wait on this thread until a worker has room. */
	readonly most: number;
	/** The request that the runner sends, which each call refills rather than making another. */
	request?: TaskRequest;
}

/**
 * The most tasks a job worker holds at once. A task sent to a job worker stays there and waits for
 * the tasks before it, so a burst of long tasks sent all at once would pile onto the workers that
 * ran when it came, while the workers that it asked for start and stay idle. The later tasks wait
 * on this thread instead, and each goes to the first worker with room, a worker that has started
 * meanwhile included. A worker takes a second task only while every task it holds is of a short
 * kind, so the second waits little, and the worker starts it without a round trip to this thread.
 * A task of a long kind, or of a kind that has not answered yet, has its worker to itself.
 */
const JOB_WORKER_TASKS = 2;

/**
 * A kind of task is short while its runs in the worker take less than this, in ms, on average: a
 * task may wait that long behind it in the same worker.
 */
const SHORT_TASK_MS = 4;

/** The weight of a kind's newest run time in its average. */
const RUN_TIME_WEIGHT = 0.5;

/**
 * The tasks that a runner holds, as they count toward its room: a task of a long kind fills a job
 * worker.
 */
function load(runner: Runner): number {
	return runner.long > 0 ? Math.max(runner.running, JOB_WORKER_TASKS) : runner.running;
}

/** A task from its call until its answer, and its request while it waits for a worker with room. */
interface Waiting {
	id: number;
	resolve(output: unknown): void;
	reject(error: Error): void;
	/** The worker that the task went to, or undefined while it waits on this thread. */
	runner: Runner | undefined;
	/** True when the task went to its worker as one of a kind not known to be short. */
	long: boolean;
	/** The task's name, its module's address, its input and its transfer list. */
	name: string;
	script: string | undefined;
	input: unknown;
	transfer: Transferable[];
	/** The worker's key and the compiled module of a task's one WebAssembly file. */
	key: string | undefined;
	alone: WebAssembly.Module | undefined;
	/** The keys and compiled modules of a task's several WebAssembly files, in the task's order. */
	keys: readonly string[];
	modules: readonly WebAssembly.Module[];
}

/** The task's compiled modules, which a task without WebAssembly matches. */
const NO_MODULES: readonly WebAssembly.Module[] = [];
/** The keys of a task without several WebAssembly files. */
const NO_KEYS: readonly string[] = [];
/** No objects that move with a task. */
const NO_TRANSFER: Transferable[] = [];
/** A waiting record's settle function before a task fills it. */
const NO_SETTLE = (): void => {};

/** The thread's task runners, which every copy of this module shares. */
interface ThreadRunners {
	/** The runners, which start with the first task. */
	runners?: Runners;
	/** The tasks that this thread has run, which the allocation check reads to judge one call. */
	calls: number;
}

const shared: ThreadRunners = thread[RUNNERS] ?? { calls: 0 };
thread[RUNNERS] = shared;
(globalThis as { __null3dTaskCalls?: () => number }).__null3dTaskCalls = () => shared.calls;
/** How many requests wait for the page's task worker port, which a test that simulates the page reads. */
(globalThis as { __null3dTaskPortQueue?: () => number }).__null3dTaskPortQueue = () =>
	shared.runners?.queuedForPort() ?? 0;

/** The page's task worker, as a thread reaches it when its page hosts helper workers. */
export interface TaskWorkerHost {
	/** Delivers the port to the worker that the page started for this thread. */
	port(port: MessagePort): void;
	/** Fails every task that waits, because the page's worker did not start or could not answer. */
	failed(message: string): void;
}

/** The key under which this thread holds the way to receive the page's port. */
const HOST = Symbol.for('null3d.taskWorkerHost');
const threadGlobals = globalThis as { [HOST]?: TaskWorkerHost };

threadGlobals[HOST] = {
	port(port) {
		if (shared.runners) shared.runners.adopt(port);
		else port.close();
	},
	failed(message) {
		shared.runners?.hostFailed(message);
	},
};

/** The workers that run this thread's tasks, and the tasks that wait for them. */
class Runners {
	private readonly waiting = new Map<number, Waiting>();
	/** The tasks that wait on this thread for a worker with room, oldest first. */
	private readonly queued: Waiting[] = [];
	/** The average run time in the workers, in ms, of each kind of task that has answered. */
	private readonly runTimes = new Map<string, number>();
	/** The records of answered tasks, which a later task fills again instead of making one. */
	private readonly free: Waiting[] = [];
	private next = 0;
	/** The job workers that take tasks, or the task worker once it has started. */
	private runners: Runner[] | undefined;
	/** The job workers' ports that `runners` were made from. */
	private host: JobTaskHost | undefined;
	/** The page's word on which job workers run that `runners` were made from. */
	private heard: readonly number[] | undefined;
	/** The host's frame-worker reservation that `runners` were made from. */
	private reserved: boolean | undefined;
	/**
	 * The runner of each job worker that has taken tasks, by its index, which keeps the worker's
	 * modules and its count of tasks while the workers that take tasks change.
	 */
	private readonly jobs: Runner[] = [];
	/** The task worker, once a task has started it on a thread without job workers. */
	private worker: Worker | undefined;
	/** The port to the page's task worker, where the thread's page starts it. */
	private port: MessagePort | undefined;
	/** The requests sent before the port arrived, which go to it when it does. */
	private readonly unsent: { request: TaskRequest; transfer: Transferable[] }[] = [];
	/** The error maker of the start that made the task worker, for a failure that the page reports. */
	private error: WasmError | undefined;
	/** True once the engine on this thread has stopped. */
	private ended = false;
	/**
	 * The handler of the workers' answers. It is made once and bound to the loader, so every port
	 * shares it, and the browser's heap profiler names it by its method, `answer`, in every build:
	 * a production build renames the variable that an inline handler would be named after.
	 */
	private readonly answers = this.answer.bind(this);
	/** Sends the waiting tasks to the job workers that the page's newest word adds. */
	private readonly drained = this.drain.bind(this);

	constructor(private readonly stopped: () => void) {}

	/** Runs `task` on `input` in the least busy worker with room, and resolves with its output. */
	async run(
		task: Task,
		input: unknown,
		transfer: Transferable[],
		error: WasmError,
	): Promise<unknown> {
		const files = task.wasm;
		// One WebAssembly file is the usual case, and it needs no array, no map and no Promise.all.
		const alone = files?.length === 1 ? files[0] : undefined;
		// The count starts with the call, before its WebAssembly files compile, and `answer` or `end`
		// clears it: hold mode then waits for every task that the sketch asked for, a task whose
		// first compile is still running included, and draws what each wrote. A failure before the
		// request leaves, such as a file that fails to compile, clears the count here, as the count
		// must fall however that call ends.
		taskStarted();
		try {
			// The first job workers start while the task's WebAssembly files download and compile.
			const starting = this.starting();
			const aloneModule =
				alone === undefined
					? undefined
					: (compiledModule(alone) ?? (await compileOnce(alone, error)));
			const modules =
				alone !== undefined
					? NO_MODULES
					: files && files.length > 0
						? await Promise.all(files.map((file) => compileOnce(file, error)))
						: NO_MODULES;
			if (this.ended) throw new TaskFailure('stopped', 'the engine stopped');
			if (starting) await starting;
			if (this.ended) throw new TaskFailure('stopped', 'the engine stopped');
			this.runners ??= this.start(error);
			// Everything about the request that can throw, such as a module address that is not a URL,
			// throws here, before the task waits for a worker.
			const script = task.script === undefined ? undefined : hrefOf(task.script);
			const key = alone === undefined ? undefined : keyOf(task, script, alone.name);
			const keys =
				alone === undefined && files && files.length > 0
					? files.map((file) => keyOf(task, script, file.name))
					: NO_KEYS;
			const waiting = this.free.pop() ?? {
				id: 0,
				resolve: NO_SETTLE,
				reject: NO_SETTLE,
				runner: undefined,
				long: false,
				name: '',
				script: undefined,
				input: undefined,
				transfer: NO_TRANSFER,
				key: undefined,
				alone: undefined,
				keys: NO_KEYS,
				modules: NO_MODULES,
			};
			waiting.id = ++this.next;
			waiting.name = task.name;
			waiting.script = script;
			waiting.input = input;
			waiting.transfer = transfer;
			waiting.key = key;
			waiting.alone = aloneModule;
			waiting.keys = keys;
			waiting.modules = modules;
			shared.calls++;
			return new Promise((resolve, reject) => {
				waiting.resolve = resolve;
				waiting.reject = reject;
				this.waiting.set(waiting.id, waiting);
				this.queued.push(waiting);
				this.drain();
			});
		} catch (failure) {
			// Nothing reached a worker, so no answer can clear the count that this call raised.
			taskEnded();
			throw failure;
		}
	}

	/**
	 * Sends the tasks that wait on this thread, oldest first, each to the least busy worker, while
	 * one has room. It runs when a task is called, when a worker answers, and when the page says
	 * that more job workers run. It never throws: a task that cannot be sent, because the choice of
	 * its worker or its send threw, fails alone, and the next task tries again.
	 */
	private drain(): void {
		const queued = this.queued;
		if (queued.length === 0 || this.ended || !this.runners) return;
		while (queued.length > 0) {
			let runner: Runner;
			try {
				runner = this.leastBusy();
			} catch (thrown) {
				this.refuse(queued.shift() as Waiting, thrown);
				continue;
			}
			if (load(runner) >= runner.most) return;
			this.post(queued.shift() as Waiting, runner);
		}
	}

	/** Sends the waiting task of `waiting` to `runner`, or fails it when the send throws. */
	private post(waiting: Waiting, runner: Runner): void {
		let request = runner.request;
		if (!request) {
			request = [0, '', undefined, undefined, undefined];
			runner.request = request;
		}
		request[0] = waiting.id;
		request[1] = waiting.name;
		request[2] = waiting.input;
		request[3] = waiting.script;
		let newModules: [string, WebAssembly.Module][] | undefined;
		const { key, keys, modules } = waiting;
		if (key !== undefined) {
			if (!runner.modules.has(key)) newModules = [[key, waiting.alone as WebAssembly.Module]];
		} else {
			for (let k = 0; k < keys.length; k++) {
				const each = keys[k] as string;
				if (runner.modules.has(each)) continue;
				newModules ??= [];
				newModules.push([each, modules[k] as WebAssembly.Module]);
			}
		}
		request[4] = newModules;
		const transfer = waiting.transfer;
		// The worker holds the task from here, so the record lets go of it.
		waiting.input = undefined;
		waiting.transfer = NO_TRANSFER;
		waiting.alone = undefined;
		waiting.keys = NO_KEYS;
		waiting.modules = NO_MODULES;
		waiting.runner = runner;
		const average = this.runTimes.get(waiting.name);
		waiting.long = average === undefined || average >= SHORT_TASK_MS;
		runner.running++;
		if (waiting.long) runner.long++;
		let sent: boolean;
		try {
			sent = runner.send(request, transfer);
		} catch (thrown) {
			// The request never left, so no answer comes.
			this.refuse(waiting, thrown);
			return;
		}
		// A request that waits for the worker's port carries its modules to the worker when it goes,
		// which `adopt` records. Until then the next task of its kind carries them too.
		if (sent && newModules) for (const [each] of newModules) runner.modules.add(each);
	}

	/** Fails the task of `waiting`, which never reached a worker, with `thrown`. */
	private refuse(waiting: Waiting, thrown: unknown): void {
		const reject = waiting.reject;
		this.release(waiting);
		reject(thrown instanceof Error ? thrown : new Error(String(thrown)));
	}

	/**
	 * Ends the task of `waiting` once it has answered or cannot: lowers its worker's count and the
	 * thread's count of tasks, and keeps the record for a later task.
	 */
	private release(waiting: Waiting): void {
		this.waiting.delete(waiting.id);
		taskEnded();
		const runner = waiting.runner;
		if (runner) {
			runner.running--;
			if (waiting.long) runner.long--;
		}
		waiting.runner = undefined;
		waiting.long = false;
		waiting.resolve = NO_SETTLE;
		waiting.reject = NO_SETTLE;
		this.free.push(waiting);
	}

	/**
	 * Settles which job workers this thread's tasks go to, before the first task picks one: it asks
	 * the page for the first job workers, which start as the thread asks for them, and waits for the
	 * page's word on which of them run. Waiting keeps a task from going to a job worker that did not
	 * start, which would never answer. Nothing waits once the thread's runners are settled, and then
	 * this answers nothing, so a call in every frame allocates no promise for it.
	 */
	private starting(): Promise<void> | undefined {
		// A later engine on this thread brings job workers of its own.
		const host = jobTasks();
		if (host !== this.host) {
			if (this.host?.heard === this.drained) this.host.heard = undefined;
			this.host = host;
			if (host) host.heard = this.drained;
			this.runners = undefined;
			this.heard = undefined;
			this.reserved = undefined;
			this.jobs.length = 0;
		}
		if (this.runners || !host) return undefined;
		host.want(2);
		if (host.running) return undefined;
		return this.announce(host);
	}

	/** Waits for the page's word on which job workers run. */
	private async announce(host: JobTaskHost): Promise<void> {
		const deadline = performance.now() + ANNOUNCE_WAIT_MS;
		while (host.running === undefined && !this.ended && performance.now() < deadline)
			await new Promise((resolve) => setTimeout(resolve, ANNOUNCE_POLL_MS));
	}

	/** The least busy worker that takes tasks, once the runners have started. */
	private leastBusy(): Runner {
		const host = this.host;
		// The page's word is a new list each time, so a task in every frame compares, and allocates
		// nothing, until the job workers that run change or the host stops reserving the first one.
		if (
			host &&
			this.runners &&
			(host.running !== this.heard || host.reserveFrameWorker !== this.reserved)
		)
			this.retake(host);
		const runners = this.runners as Runner[];
		let best = runners[0] as Runner;
		// An index walk, because a `for...of` makes an iterator result for each of these runners.
		for (let i = 1; i < runners.length; i++) {
			const runner = runners[i] as Runner;
			if (load(runner) < load(best)) best = runner;
		}
		// While every job worker has a task, the tasks ask for twice the job workers.
		if (best.running > 0 && this.host) best = this.addJobRunners(this.host) ?? best;
		return best;
	}

	/**
	 * Asks for twice the job workers that take tasks, and takes the new ones that run. Returns the
	 * first new runner, or undefined when no more job workers run yet.
	 */
	private addJobRunners(host: JobTaskHost): Runner | undefined {
		const runners = this.runners as Runner[];
		const takers = taskTakers(
			host.running,
			host.want(2 * (runners.length + 1)),
			host.reserveFrameWorker,
		);
		const next = this.jobRunners(host, takers);
		const added = next.find((runner) => !runners.includes(runner));
		if (added) this.runners = next;
		return added;
	}

	/**
	 * Takes the job workers that the page's newest word says run, once tasks go to some already: a
	 * worker that has just started takes tasks from the next one on, and while the first worker is
	 * reserved the first of two or more takes no new task. A word that leaves no job worker keeps
	 * the runners there are, such as the task worker. A task already sent to a worker answers there,
	 * whichever workers take the next.
	 */
	private retake(host: JobTaskHost): void {
		this.heard = host.running;
		this.reserved = host.reserveFrameWorker;
		// Asking for none returns how many the thread has asked for.
		const runners = this.jobRunners(
			host,
			taskTakers(host.running, host.want(0), host.reserveFrameWorker),
		);
		if (runners.length > 0) this.runners = runners;
	}

	/**
	 * The runners of the job workers in `takers`. A job worker that the page says did not start is
	 * left out of `takers`, so it takes no task.
	 */
	private jobRunners(host: JobTaskHost, takers: readonly number[]): Runner[] {
		return takers.map((index) => {
			let runner = this.jobs[index];
			if (!runner) {
				const port = host.ports[index] as MessagePort;
				port.onmessage = this.answers;
				runner = {
					modules: new Set(),
					running: 0,
					long: 0,
					most: JOB_WORKER_TASKS,
					send(request, transfer) {
						// The call comes first, so the count covers the request by the time it arrives.
						host.call(index);
						try {
							port.postMessage(request, transfer);
						} catch (thrown) {
							// The request never left, such as an input that cannot be copied: the call is taken
							// back, and the worker wakes, as it may already wait for the request.
							host.callDone?.(index);
							port.postMessage(TASK_WAKE);
							throw thrown;
						}
						return true;
					},
				};
				this.jobs[index] = runner;
			}
			return runner;
		});
	}

	/** The job workers that take tasks; or, without one, a task worker that starts now. */
	private start(error: WasmError): Runner[] {
		const host = this.host;
		// The tasks start on the first job workers, and ask for more as they pile up.
		if (host) {
			this.heard = host.running;
			this.reserved = host.reserveFrameWorker;
			const runners = this.jobRunners(
				host,
				taskTakers(host.running, host.want(2), host.reserveFrameWorker),
			);
			// No job worker takes this thread's tasks, because none started: a task worker answers them
			// instead, as on a thread without job workers. The frames keep the workers they have.
			if (runners.length > 0) return runners;
		}
		if (helpersAreHosted()) {
			// The page starts and ends the task worker, so it is no child of this thread. Ask for the
			// port to it, and send this thread's tasks through that.
			this.error = error;
			self.postMessage({ type: 'task-worker' } satisfies WorkerReply);
			return [this.taskWorkerRunner()];
		}
		const worker = spawnWorker(
			() =>
				new Worker(new URL('../workers/task-worker.ts', import.meta.url), {
					type: 'module',
					name: 'null3d-tasks',
				}),
			error,
		);
		this.error = error;
		this.worker = worker;
		worker.onmessage = this.answers;
		watchWorkerError(worker, (message) => {
			worker.terminate();
			this.fail(message || 'its script did not load', error);
		});
		return [this.taskWorkerRunner()];
	}

	/** The runner of the task worker, which sends through the page's port where the page hosts it. */
	private taskWorkerRunner(): Runner {
		return {
			modules: new Set(),
			running: 0,
			long: 0,
			// The task worker is the only runner, so its tasks have nowhere else to wait for room.
			most: Number.POSITIVE_INFINITY,
			send: (request, transfer) => {
				if (this.port) {
					this.port.postMessage(request, transfer);
					return true;
				}
				if (this.worker) {
					this.worker.postMessage(request, transfer);
					return true;
				}
				// The loader refills one request array for each task, so a task that waits for the
				// port keeps its own copy of the request, and of the objects that move with it.
				this.unsent.push({ request: [...request] as TaskRequest, transfer: transfer.slice() });
				return false;
			},
		};
	}

	/** The requests that wait for the page's task worker port. */
	queuedForPort(): number {
		return this.unsent.length;
	}

	/** Sends the queued tasks through `port`, and their answers to the tasks that wait. */
	adopt(port: MessagePort): void {
		this.port = port;
		port.onmessage = this.answers;
		port.onmessageerror = () => this.hostFailed('a task answer could not be read');
		for (const { request, transfer } of this.unsent.splice(0)) {
			try {
				port.postMessage(request, transfer);
				// The worker holds the modules now, so the next task of their kinds leaves them out.
				const waiting = this.waiting.get(request[0]);
				for (const [key] of request[4] ?? []) waiting?.runner?.modules.add(key);
			} catch (thrown) {
				// A request that cannot be copied, such as an input of a kind that no worker takes,
				// never reaches the worker, so its task fails alone. Its modules were not marked, so
				// the next task of its kind carries them.
				const waiting = this.waiting.get(request[0]);
				if (waiting) this.refuse(waiting, thrown);
			}
		}
	}

	/** Fails every waiting task after the page's task worker did not start, or could not answer. */
	hostFailed(message: string): void {
		this.port?.close();
		this.port = undefined;
		const error = this.error;
		if (error) this.fail(message, error);
		else this.end(new TaskFailure('load', `the engine's task worker did not start: ${message}`));
	}

	/** Settles the task that a worker's message answers. */
	private answer(event: MessageEvent<TaskAnswer>): void {
		const answer = event.data;
		const id = answer[0];
		const waiting = this.waiting.get(id);
		if (!waiting) return;
		const { resolve, reject } = waiting;
		if (answer.length === 3) {
			const last = this.runTimes.get(waiting.name);
			const ms = answer[2];
			this.runTimes.set(
				waiting.name,
				last === undefined ? ms : last + (ms - last) * RUN_TIME_WEIGHT,
			);
		}
		// The record goes back for a later task, so a call makes no record of its own.
		this.release(waiting);
		if (answer.length === 4) reject(new TaskFailure(answer[2], answer[3]));
		else resolve(answer[1]);
		// The worker has room again for a task that waits.
		this.drain();
	}

	/**
	 * Fails every waiting task after the task worker failed to start: with the engine error that
	 * the worker's start gave, or E1406. A later task starts the worker again.
	 */
	private fail(message: string, error: WasmError): void {
		this.end(
			bootstrapFailure(message, error) ??
				error('E1406', `the engine's task worker did not start: ${message.replace(/\.$/, '')}.`),
		);
	}

	/**
	 * Ends these runners when the engine on this thread stops: stops the task worker, and fails every
	 * waiting task. The job workers leave with the engine, so their tasks would never answer.
	 */
	stop(): void {
		this.ended = true;
		this.worker?.terminate();
		if (this.port) {
			this.port.onmessage = null;
			this.port.close();
			this.port = undefined;
		}
		this.unsent.length = 0;
		// A port that still has a handler can keep these runners, and through them the core's call
		// and its memory, in a browser that is slow to see that the job worker has gone.
		for (const port of this.host?.ports ?? []) {
			port.onmessage = null;
			port.close();
		}
		if (this.host?.heard === this.drained) this.host.heard = undefined;
		this.host = undefined;
		this.runners = undefined;
		this.heard = undefined;
		this.reserved = undefined;
		this.jobs.length = 0;
		this.end(new TaskFailure('stopped', 'the engine stopped'));
	}

	/** Forgets these runners, so a later task starts afresh, and fails every waiting task. */
	private end(reason: Error): void {
		this.stopped();
		for (const { reject } of this.waiting.values()) {
			taskEnded();
			reject(reason);
		}
		this.waiting.clear();
		this.queued.length = 0;
		this.unsent.length = 0;
	}
}

/**
 * Runs `task` on `input` in a job worker, or in the task worker where the engine has no job
 * workers, moving the `transfer` objects there. The task's WebAssembly files compile once per page,
 * here. Rejects with the engine error of a file that does not download or compile, made by
 * `error`, and with a `TaskFailure` when the task fails in its worker or the engine stops first.
 * The engine's own callers give their thread's error factory; an add-on calls `runTask`.
 */
export function runTaskWithError<T>(
	task: Task,
	input: unknown,
	transfer: Transferable[],
	error: WasmError,
): Promise<T> {
	let runners = shared.runners;
	if (!runners) {
		const made: Runners = new Runners(() => {
			forget();
			if (shared.runners === made) shared.runners = undefined;
		});
		const forget = onEngineStop(() => made.stop());
		runners = made;
		shared.runners = made;
	}
	return runners.run(task, input, transfer, error) as Promise<T>;
}
