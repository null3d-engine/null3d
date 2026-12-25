// The on-demand loader's tasks on the job workers: they ask for job workers as they pile up, they
// go only to the workers that run, from the first that the page reports on, and when the engine on
// the thread stops, tasks that wait fail, the stopped engine's ports lose their handlers, and the
// next engine's tasks go to its own job workers. While an engine runs, the core can ask for the
// first job workers. The public task hook shares a buffer with its worker rather than copying it,
// and two tasks that name a WebAssembly file alike each keep their own module.
import { afterEach, describe, expect, test } from 'bun:test';
import { moduleForWorker, resolveWorkerModule } from '../host/services/worker-wasm.native';
import {
	serveTasks,
	type TaskAnswer,
	type TaskMessage,
	type TaskRequest,
	type TaskSource,
} from '../workers/tasks';
import {
	hostHelperWorkers,
	startHelperWorkers,
	stopHelperWorkers,
	unhostHelperWorkers,
} from './helper-workers';
import { runTask } from './run-task';
import { TaskFailure } from './task-failure';
import {
	clearJobTasks,
	hearJobWorkers,
	type JobTaskHost,
	jobAsker,
	setJobTasks,
} from './task-host';
import { moduleKey } from './task-modules';
import { tasksPending } from './task-pending';
import {
	compiledModule,
	compileOnce,
	hrefOf,
	keyOf,
	runTaskWithError,
	type Task,
	type WasmFile,
} from './tasks';
import type { WasmError } from './wasm';

const error: WasmError = (code, message) => new Error(`${code}: ${message}`) as never;

/** The bytes of the smallest valid WebAssembly module, and the module they compile to. */
const EMPTY_BYTES = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const EMPTY_MODULE = new WebAssembly.Module(EMPTY_BYTES);

const channels: MessageChannel[] = [];

/** A job worker's task port that answers every request with `output`, or never answers. */
function jobPort(output?: string): MessagePort {
	const channel = new MessageChannel();
	channels.push(channel);
	if (output !== undefined)
		channel.port1.onmessage = (event: MessageEvent<TaskRequest>) =>
			channel.port1.postMessage([event.data[0], output] satisfies TaskAnswer);
	return channel.port2;
}

afterEach(() => {
	stopHelperWorkers();
	// The next test starts an engine of its own, as a runner does.
	startHelperWorkers();
	for (const { port1, port2 } of channels.splice(0)) {
		port1.close();
		port2.close();
	}
});

describe('runTask', () => {
	test('fails a task that waits when the engine stops, lets go of its ports, and sends later tasks to the next engine', async () => {
		const calls: number[] = [];
		const stoppedPort = jobPort();
		setJobTasks({
			ports: [stoppedPort],
			running: [0],
			call: (index) => calls.push(index),
			want: jobAsker(1, () => {}),
		});
		const waiting = runTaskWithError({ name: 'ktx2' }, 1, [], error);
		await new Promise((resolve) => setTimeout(resolve, 0));
		stopHelperWorkers();
		const failure = await waiting.catch((thrown: unknown) => thrown);
		expect(failure).toBeInstanceOf(TaskFailure);
		expect((failure as TaskFailure).stage).toBe('stopped');
		expect(calls).toEqual([0]);
		expect(stoppedPort.onmessage).toBeNull();

		// The next engine starts its helpers afresh, as its runner does.
		startHelperWorkers();
		setJobTasks({
			ports: [jobPort('next engine')],
			running: [0],
			call: () => {},
			want: jobAsker(1, () => {}),
		});
		expect(await runTaskWithError<string>({ name: 'ktx2' }, 2, [], error)).toBe('next engine');
	});

	test('starts the tasks on the second of two job workers, asks for twice the job workers while each has a task, and holds a task while every worker has one', async () => {
		const asked: number[] = [];
		const calls: number[] = [];
		setJobTasks({
			ports: Array.from({ length: 5 }, () => jobPort()),
			running: [0, 1, 2, 3, 4],
			call: (index) => calls.push(index),
			want: jobAsker(5, (count) => asked.push(count)),
		});
		for (let k = 0; k < 5; k++) runTaskWithError({ name: 'ktx2' }, k, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(asked).toEqual([2, 4, 5]);
		expect(calls).toEqual([1, 2, 3, 4]);
	});

	test("sends a software start's tasks to every job worker while the host reserves none for frames", async () => {
		const calls: number[] = [];
		const host = {
			ports: Array.from({ length: 2 }, () => jobPort()),
			running: [0, 1] as readonly number[],
			reserveFrameWorker: false,
			call: (index: number) => calls.push(index),
			want: jobAsker(2, () => {}),
		};
		setJobTasks(host);
		runTaskWithError({ name: 'ktx2' }, 0, [], error).catch(() => {});
		runTaskWithError({ name: 'ktx2' }, 1, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toEqual([0, 1]);
	});

	test('reserves the first job worker again once the host stops taking loads', async () => {
		const calls: number[] = [];
		const host = {
			ports: Array.from({ length: 2 }, () => jobPort('done')),
			running: [0, 1] as readonly number[],
			reserveFrameWorker: false as boolean | undefined,
			call: (index: number) => calls.push(index),
			want: jobAsker(2, () => {}),
		};
		setJobTasks(host);
		// Both tasks go to both workers while no frame worker is reserved.
		await Promise.all([0, 1].map((k) => runTaskWithError({ name: 'ktx2' }, k, [], error)));
		expect(calls).toEqual([0, 1]);
		// The loads end, so the first worker stays in the job loop for the frames again.
		host.reserveFrameWorker = true;
		await runTaskWithError({ name: 'ktx2' }, 2, [], error);
		expect(calls).toEqual([0, 1, 1]);
	});

	test('keeps the first worker free for frames while the host reserves it', async () => {
		const calls: number[] = [];
		setJobTasks({
			ports: Array.from({ length: 2 }, () => jobPort('done')),
			running: [0, 1],
			call: (index) => calls.push(index),
			want: jobAsker(2, () => {}),
		});
		// The second task waits for the second worker's answer to the first.
		await Promise.all([0, 1].map((k) => runTaskWithError({ name: 'ktx2' }, k, [], error)));
		expect(calls).toEqual([1, 1]);
	});

	test('sends no task to a job worker that did not start', async () => {
		const calls: number[] = [];
		// Job worker 2 did not start, so the tasks go to workers 1 and 3.
		setJobTasks({
			ports: Array.from({ length: 5 }, () => jobPort()),
			running: [0, 1, 3, 4],
			call: (index) => calls.push(index),
			want: jobAsker(5, () => {}),
		});
		runTaskWithError({ name: 'ktx2' }, 0, [], error).catch(() => {});
		runTaskWithError({ name: 'ktx2' }, 1, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toEqual([1, 3]);
	});

	test('holds a burst of tasks until a job worker has room, and sends them to the workers that start meanwhile', async () => {
		const calls: number[] = [];
		const host: JobTaskHost = {
			ports: Array.from({ length: 4 }, () => jobPort()),
			running: [0, 1],
			call: (index) => calls.push(index),
			want: jobAsker(4, () => {}),
		};
		setJobTasks(host);
		const tasks = Array.from({ length: 6 }, (_, k) =>
			runTaskWithError({ name: 'ktx2' }, k, [], error).catch((thrown: unknown) => thrown),
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		// Worker 0 stays for the frames, and worker 1 takes one task: the rest wait on this thread.
		expect(calls).toEqual([1]);
		hearJobWorkers(host, [0, 1, 2, 3]);
		expect(calls).toEqual([1, 2, 3]);
		// A stop fails the tasks that wait, and lowers the count of each.
		stopHelperWorkers();
		for (const failure of await Promise.all(tasks)) expect(failure).toBeInstanceOf(TaskFailure);
		expect(tasksPending()).toBe(0);
	});

	test('sends a task that waits for room once its job worker answers', async () => {
		const calls: number[] = [];
		const channel = new MessageChannel();
		channels.push(channel);
		const requests: TaskRequest[] = [];
		channel.port1.onmessage = (event: MessageEvent<TaskRequest>) => requests.push(event.data);
		const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
		setJobTasks({
			ports: [channel.port2],
			running: [0],
			call: (index) => calls.push(index),
			want: jobAsker(1, () => {}),
		});
		const answers = [0, 1, 2].map((k) => runTaskWithError<string>({ name: 'ktx2' }, k, [], error));
		await settled();
		expect(calls).toEqual([0]);
		expect(requests.map((request) => request[2])).toEqual([0]);
		for (let k = 1; k <= 2; k++) {
			const last = requests[k - 1] as TaskRequest;
			channel.port1.postMessage([last[0], `task ${last[2]}`] satisfies TaskAnswer);
			await settled();
			expect(calls).toHaveLength(k + 1);
			expect(requests.map((request) => request[2])).toEqual([0, 1, 2].slice(0, k + 1));
		}
		const last = requests[2] as TaskRequest;
		channel.port1.postMessage([last[0], 'task 2'] satisfies TaskAnswer);
		expect(await Promise.all(answers)).toEqual(['task 0', 'task 1', 'task 2']);
		expect(tasksPending()).toBe(0);
	});

	test('lets a job worker hold a second task only while it holds tasks of a short kind', async () => {
		const channel = new MessageChannel();
		channels.push(channel);
		const requests: TaskRequest[] = [];
		channel.port1.onmessage = (event: MessageEvent<TaskRequest>) => requests.push(event.data);
		const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
		/** Answers request `k` as a run that took `ms` in the worker. */
		const answer = (k: number, ms: number) => {
			const request = requests[k] as TaskRequest;
			channel.port1.postMessage([request[0], request[2], ms] satisfies TaskAnswer);
		};
		setJobTasks({
			ports: [channel.port2],
			running: [0],
			call: () => {},
			want: jobAsker(1, () => {}),
		});
		const quick = { name: 'quick' };
		const slow = { name: 'slow' };
		// A kind that has not answered yet has the worker to itself.
		const tasks = [runTaskWithError(quick, 0, [], error), runTaskWithError(quick, 1, [], error)];
		await settled();
		expect(requests).toHaveLength(1);
		// Its first run was short, so the worker takes a second task of it, but not a third.
		answer(0, 1);
		tasks.push(runTaskWithError(quick, 2, [], error), runTaskWithError(quick, 3, [], error));
		await settled();
		expect(requests.map((request) => request[2])).toEqual([0, 1, 2]);
		// A slow kind may wait behind a short task, and then fills the worker.
		answer(1, 1);
		await settled();
		expect(requests.map((request) => request[2])).toEqual([0, 1, 2, 3]);
		tasks.push(runTaskWithError(slow, 4, [], error), runTaskWithError(quick, 5, [], error));
		answer(2, 1);
		await settled();
		expect(requests.map((request) => request[2])).toEqual([0, 1, 2, 3, 4]);
		answer(3, 1);
		await settled();
		expect(requests).toHaveLength(5);
		// The slow kind's run was long, so the next task waits until it answers.
		answer(4, 50);
		await settled();
		expect(requests.map((request) => request[2])).toEqual([0, 1, 2, 3, 4, 5]);
		answer(5, 1);
		expect(await Promise.all(tasks)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(tasksPending()).toBe(0);
	});

	test('fails a task whose module address is not a URL, and lowers its count', async () => {
		setJobTasks({
			ports: [jobPort('done')],
			running: [0],
			call: () => {},
			want: jobAsker(1, () => {}),
		});
		const task = { name: 'bad-script', script: 'http://localhost/task.js' as unknown as URL };
		const failure = await runTaskWithError(task, 0, [], error).catch((thrown: unknown) => thrown);
		expect(failure).toBeInstanceOf(TypeError);
		expect(tasksPending()).toBe(0);
		// The loader still runs the next task.
		expect(await runTaskWithError<string>({ name: 'ktx2' }, 1, [], error)).toBe('done');
	});

	test('fails only the task whose choice of a worker throws, and lowers its count', async () => {
		setJobTasks({
			ports: Array.from({ length: 3 }, () => jobPort()),
			running: [0, 1],
			call: () => {},
			want: (count) => {
				if (count > 2) throw new Error('no more job workers');
				return 2;
			},
		});
		// The first task never answers, and fails when the engine stops after the test.
		runTaskWithError({ name: 'ktx2' }, 0, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));
		// The only worker that takes tasks is busy, so the second task asks for more, which throws.
		const second = await runTaskWithError({ name: 'ktx2' }, 1, [], error).catch(
			(thrown: unknown) => thrown,
		);
		expect((second as Error).message).toBe('no more job workers');
		expect(tasksPending()).toBe(1);
	});

	test('fails a waiting task whose choice of a worker throws after another task answers', async () => {
		let refuse = false;
		const channel = new MessageChannel();
		channels.push(channel);
		const requests: TaskRequest[] = [];
		channel.port1.onmessage = (event: MessageEvent<TaskRequest>) => requests.push(event.data);
		const host: JobTaskHost = {
			ports: [jobPort(), channel.port2],
			running: [0, 1],
			call: () => {},
			want: () => {
				if (refuse) throw new Error('no more job workers');
				return 2;
			},
		};
		setJobTasks(host);
		const answered = runTaskWithError<string>({ name: 'ktx2' }, 0, [], error);
		const waiting = runTaskWithError({ name: 'ktx2' }, 1, [], error).catch(
			(thrown: unknown) => thrown,
		);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(requests).toHaveLength(1);
		// The page's next word comes while the host refuses, so the answer's drain throws.
		refuse = true;
		host.running = [0, 1, 2];
		channel.port1.postMessage([(requests[0] as TaskRequest)[0], 'done'] satisfies TaskAnswer);
		expect(await answered).toBe('done');
		const outcome = await Promise.race([
			waiting,
			new Promise((resolve) => setTimeout(() => resolve('still waiting'), 50)),
		]);
		expect((outcome as Error).message).toBe('no more job workers');
		expect(tasksPending()).toBe(0);
	});

	test('takes back the call of a task whose input cannot reach its worker, and wakes the worker', async () => {
		const channel = new MessageChannel();
		channels.push(channel);
		/** The job worker's count of calls, as the core keeps it. */
		let calls = 0;
		let backInLoop: Promise<string> | undefined;
		// The job worker's side: it ends a call after each task it runs.
		const server = serveTasks(channel.port1 as unknown as TaskSource, () => calls--);
		setJobTasks({
			ports: [channel.port2],
			running: [0],
			call: () => {
				calls++;
				// The worker leaves the job loop at once, and waits there until it has run its tasks.
				backInLoop ??= server.whenIdle(() => calls === 0).then(() => 'back in the job loop');
			},
			callDone: () => {
				calls--;
			},
			want: jobAsker(1, () => {}),
		});
		const input = { notCopied: () => {} };
		const failure = await runTaskWithError({ name: 'ktx2' }, input, [], error).catch(
			(thrown: unknown) => thrown,
		);
		expect((failure as Error).name).toBe('DataCloneError');
		expect(calls).toBe(0);
		const outcome = await Promise.race([
			backInLoop,
			new Promise((resolve) => setTimeout(() => resolve('still waiting'), 50)),
		]);
		expect(outcome).toBe('back in the job loop');
		expect(tasksPending()).toBe(0);
	});

	test('lowers the count when a task never reaches its worker', async () => {
		setJobTasks({
			ports: [jobPort()],
			running: [0],
			call: () => {
				throw new Error('the job worker is gone');
			},
			want: jobAsker(1, () => {}),
		});
		const failure = await runTaskWithError({ name: 'ktx2' }, 0, [], error).catch(
			(thrown: unknown) => thrown,
		);
		expect((failure as Error).message).toBe('the job worker is gone');
		// Hold mode waits for this count to reach zero, so a task that never left cannot leave it up.
		expect(tasksPending()).toBe(0);
	});

	test('counts a task while its WebAssembly file compiles, and lowers the count when the file fails', async () => {
		// Hold mode takes its frame once the count is zero, so a task whose first compile is still
		// running must count, or the frame misses what the task draws.
		const original = globalThis.fetch;
		let answer: (response: Response) => void = () => undefined;
		globalThis.fetch = (() =>
			new Promise<Response>((resolve) => (answer = resolve))) as unknown as typeof fetch;
		try {
			setJobTasks({
				ports: [jobPort('built')],
				running: [0],
				call: () => {},
				want: jobAsker(1, () => {}),
			});
			const file: WasmFile = {
				name: 'slow',
				url: new URL('http://localhost/tasks-slow-compile.wasm'),
				what: 'the slow module',
			};
			const building = runTaskWithError<string>({ name: 'slow', wasm: [file] }, 0, [], error);
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(tasksPending()).toBe(1);
			answer(new Response(EMPTY_BYTES, { headers: { 'Content-Type': 'application/wasm' } }));
			expect(await building).toBe('built');
			expect(tasksPending()).toBe(0);

			globalThis.fetch = (async () =>
				new Response(null, { status: 500 })) as unknown as typeof fetch;
			const broken: WasmFile = {
				name: 'broken',
				url: new URL('http://localhost/tasks-broken-compile.wasm'),
				what: 'the broken module',
			};
			const failing = runTaskWithError({ name: 'broken', wasm: [broken] }, 0, [], error);
			expect(tasksPending()).toBe(1);
			await expect(failing).rejects.toBeDefined();
			expect(tasksPending()).toBe(0);
		} finally {
			globalThis.fetch = original;
		}
	});

	test('asks for the first job workers while its WebAssembly file still downloads', async () => {
		const original = globalThis.fetch;
		let answer: (response: Response) => void = () => undefined;
		globalThis.fetch = (() =>
			new Promise<Response>((resolve) => (answer = resolve))) as unknown as typeof fetch;
		try {
			const asked: number[] = [];
			setJobTasks({
				ports: Array.from({ length: 2 }, () => jobPort('built')),
				running: [0, 1],
				call: () => {},
				want: jobAsker(2, (count) => asked.push(count)),
			});
			const file: WasmFile = {
				name: 'early',
				url: new URL('http://localhost/tasks-early-workers.wasm'),
				what: 'the early module',
			};
			const building = runTaskWithError<string>({ name: 'early', wasm: [file] }, 0, [], error);
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(asked).toEqual([2]);
			answer(new Response(EMPTY_BYTES, { headers: { 'Content-Type': 'application/wasm' } }));
			expect(await building).toBe('built');
		} finally {
			globalThis.fetch = original;
		}
	});

	test('waits for the page to say which job workers run before it sends a task', async () => {
		const calls: number[] = [];
		const host = {
			ports: Array.from({ length: 2 }, () => jobPort()),
			running: undefined as readonly number[] | undefined,
			call: (index: number) => calls.push(index),
			want: jobAsker(2, () => {}),
		};
		setJobTasks(host);
		void runTaskWithError({ name: 'ktx2' }, 0, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(calls).toEqual([]);
		// The page says only the first worker runs: the task goes to it, as the only one that can.
		host.running = [0];
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(calls).toEqual([0]);
	});

	test('runs the first task on the first job worker that the page reports, and the next on the second once both run', async () => {
		const calls: number[] = [];
		const host = {
			ports: Array.from({ length: 2 }, () => jobPort('done')),
			running: undefined as readonly number[] | undefined,
			call: (index: number) => calls.push(index),
			want: jobAsker(2, () => {}),
		};
		setJobTasks(host);
		void runTaskWithError({ name: 'ktx2' }, 0, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 20));
		// The first of the two is ready before the second, and takes the task that waited.
		host.running = [0];
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(calls).toEqual([0]);
		// Once both run, the first stays free for the frames, and the second takes the next tasks.
		host.running = [0, 1];
		await Promise.all([1, 2].map((k) => runTaskWithError({ name: 'ktx2' }, k, [], error)));
		expect(calls).toEqual([0, 1, 1]);
	});

	test('gives tasks to a job worker of a later batch once the page reports it, before the rest of its batch', async () => {
		const asked: number[] = [];
		const calls: number[] = [];
		const host = {
			ports: Array.from({ length: 4 }, () => jobPort()),
			running: [0, 1] as readonly number[],
			call: (index: number) => calls.push(index),
			want: jobAsker(4, (count) => asked.push(count)),
		};
		setJobTasks(host);
		// The second task finds the only worker that takes tasks busy, asks for more, and waits.
		for (let k = 0; k < 2; k++) runTaskWithError({ name: 'ktx2' }, k, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(asked).toEqual([2, 4]);
		expect(calls).toEqual([1]);
		// The third job worker is ready before the fourth: the task that waits goes to it.
		hearJobWorkers(host, [0, 1, 2]);
		expect(calls).toEqual([1, 2]);
	});

	test('lets the core ask for the first job workers while an engine runs', () => {
		const asked: number[] = [];
		const host = {
			ports: [jobPort()],
			running: [0],
			call: () => {},
			want: jobAsker(4, (count) => asked.push(count)),
		};
		const want = (globalThis as { __null3dWantJobWorkers?: () => void }).__null3dWantJobWorkers;
		setJobTasks(host);
		want?.();
		want?.();
		clearJobTasks(host);
		want?.();
		expect(asked).toEqual([2]);
	});

	test('calls no job worker when the page says that none of them run', async () => {
		const calls: number[] = [];
		// No job worker started, so a task worker answers this thread's tasks instead. The loader
		// starts it itself, and calls no job worker that the page left out.
		setJobTasks({
			ports: Array.from({ length: 2 }, () => jobPort()),
			running: [],
			call: (index) => calls.push(index),
			want: jobAsker(2, () => {}),
		});
		void runTaskWithError({ name: 'ktx2' }, 0, [], error).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(calls).toEqual([]);
	});
});

// A page that hosts the thread's helpers starts the task worker and delivers its port, so a task
// that waits for that port sends its request when the port arrives.
describe('a page that hosts the task worker', () => {
	const TASK_HOST = Symbol.for('null3d.taskWorkerHost');

	test('fails a task whose input cannot be copied alone, and sends its module with the next one', async () => {
		const original = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(EMPTY_BYTES, {
				headers: { 'Content-Type': 'application/wasm' },
			})) as unknown as typeof fetch;
		hostHelperWorkers();
		try {
			setJobTasks({
				ports: [],
				running: [],
				call: () => {},
				want: jobAsker(0, () => {}),
			});
			const file: WasmFile = {
				name: 'queued',
				url: new URL('http://localhost/tasks-queued.wasm'),
				what: 'the queued module',
			};
			// A function cannot be copied to a worker, so the first queued request's post throws.
			const bad = runTaskWithError({ name: 'ktx2', wasm: [file] }, () => {}, [], error);
			const good = runTaskWithError<string>({ name: 'ktx2', wasm: [file] }, 'ok', [], error);
			// Both tasks compile the module and queue their requests for the port. Wait until both
			// are queued, so the port is delivered only after the queue exists.
			const queued = () =>
				(globalThis as { __null3dTaskPortQueue?: () => number }).__null3dTaskPortQueue?.() ?? 0;
			const until = Date.now() + 2_000;
			while (queued() < 2 && Date.now() < until)
				await new Promise((resolve) => setTimeout(resolve, 2));
			expect(queued()).toBe(2);
			const channel = new MessageChannel();
			channels.push(channel);
			const requests: TaskRequest[] = [];
			channel.port1.onmessage = (event: MessageEvent<TaskRequest>) => {
				requests.push(event.data);
				channel.port1.postMessage([event.data[0], 'done'] satisfies TaskAnswer);
			};
			const host = (globalThis as { [TASK_HOST]?: { port(port: MessagePort): void } })[TASK_HOST];
			host?.port(channel.port2);
			await expect(bad).rejects.toBeDefined();
			expect(await good).toBe('done');
			expect(requests).toHaveLength(1);
			// The failed request never reached the worker, so the next one carried its module.
			expect(requests[0]?.[4]).toBeDefined();
		} finally {
			globalThis.fetch = original;
			unhostHelperWorkers();
		}
	});
});

// A production build can hold two copies of the loader's modules in one thread: the sketch worker
// runs the engine's worker code, and the sketch's bundle imports the engine again from the page's
// file. A query string gives a test a second copy of a module, as such a build does.
describe('two copies of the loader in one thread', () => {
	const copyOf = <T>(file: string): Promise<T> => import(`./${file}.ts?second-copy`);

	/** A job worker's task port that answers each request with its input, or fails it at run. */
	function echoPort(): MessagePort {
		const channel = new MessageChannel();
		channels.push(channel);
		channel.port1.onmessage = (event: MessageEvent<TaskRequest>) => {
			const [id, , input] = event.data;
			channel.port1.postMessage(
				(input === 'fail'
					? [id, undefined, 'run', 'the task threw']
					: [id, input]) satisfies TaskAnswer,
			);
		};
		return channel.port2;
	}

	/** The task's answer, or `'no answer'` when none comes in a moment. */
	const settled = (task: Promise<unknown>) =>
		Promise.race([
			task.catch((thrown: unknown) => thrown),
			new Promise((resolve) => setTimeout(() => resolve('no answer'), 200)),
		]);

	test("answers each copy's tasks on the job workers that both share, and fails each with a failure that both copies know", async () => {
		const second = await copyOf<typeof import('./tasks')>('tasks');
		const SecondFailure = (await copyOf<typeof import('./task-failure')>('task-failure'))
			.TaskFailure;
		setJobTasks({
			ports: [echoPort()],
			running: [0],
			call: () => {},
			want: jobAsker(1, () => {}),
		});
		const task = { name: 'ktx2' };
		// Each copy numbers its tasks from the same start, so the answers name the same numbers.
		const fromFirst = runTaskWithError(task, 'first', [], error);
		const fromSecond = second.runTaskWithError(task, 'second', [], error);
		const failed = runTaskWithError(task, 'fail', [], error);
		expect(await settled(fromFirst)).toBe('first');
		expect(await settled(fromSecond)).toBe('second');
		const failure = await settled(failed);
		expect(failure).toBeInstanceOf(TaskFailure);
		expect(failure).toBeInstanceOf(SecondFailure);
		expect((failure as TaskFailure).stage).toBe('run');
		expect(new SecondFailure('run', 'made by the second copy')).toBeInstanceOf(TaskFailure);
	});

	test("counts every copy's tasks and level plans, which hold mode waits for", async () => {
		const second = await copyOf<typeof import('./task-pending')>('task-pending');
		second.taskStarted();
		const plan = second.planStarted('a mesh of 2 triangles (createMesh)');
		expect(tasksPending()).toBe(2);
		second.planEnded(plan);
		second.taskEnded();
		expect(tasksPending()).toBe(0);
	});

	test('stops the helpers that every copy started when the engine stops', async () => {
		const second = await copyOf<typeof import('./helper-workers')>('helper-workers');
		let stopped = false;
		second.onEngineStop(() => {
			stopped = true;
		});
		stopHelperWorkers();
		expect(stopped).toBe(true);
	});
});

describe('the public task hook', () => {
	// A job worker that writes `written` into the shared buffer that it gets, and answers `output`.
	function sharedPort(written: number, output: string): MessagePort {
		const channel = new MessageChannel();
		channels.push(channel);
		channel.port1.onmessage = (event: MessageEvent<TaskRequest>) => {
			const [id, , input] = event.data;
			const view = (input as { view?: Int32Array }).view;
			if (view) Atomics.store(view, 0, written);
			channel.port1.postMessage([id, output] satisfies TaskAnswer);
		};
		return channel.port2;
	}

	function hostFor(port: MessagePort): void {
		setJobTasks({
			ports: [port],
			running: [0],
			call: () => {},
			want: jobAsker(1, () => {}),
		});
	}

	test('shares a buffer with its worker rather than copying it, and resolves with the output', async () => {
		hostFor(sharedPort(7, 'sorted'));
		const shared = new SharedArrayBuffer(4);
		const view = new Int32Array(shared);
		const output = await runTask<string>({ name: 'probe' }, { view }, []);
		expect(output).toBe('sorted');
		// The worker's writes reach this thread's own view of the same buffer.
		expect(Atomics.load(view, 0)).toBe(7);
	});

	test('rejects with the stage where the task failed', async () => {
		const channel = new MessageChannel();
		channels.push(channel);
		channel.port1.onmessage = (event: MessageEvent<TaskRequest>) =>
			channel.port1.postMessage([
				event.data[0],
				undefined,
				'run',
				'the sort ran out of room',
			] satisfies TaskAnswer);
		hostFor(channel.port2);
		const failure = await runTask({ name: 'probe' }, 0).catch((thrown: unknown) => thrown);
		expect(failure).toBeInstanceOf(TaskFailure);
		expect((failure as TaskFailure).stage).toBe('run');
		expect((failure as TaskFailure).message).toBe('the sort ran out of room');
	});

	test('keys a WebAssembly file by its task, so two tasks may name a file alike', () => {
		expect(moduleKey('https://a.example/sort.js', 'splat')).not.toBe(
			moduleKey('https://b.example/sort.js', 'splat'),
		);
		// The engine's own tasks have no script, and keep their names alone.
		expect(moduleKey(undefined, 'basis')).toBe('basis');
	});

	test('gives each task its own module in the worker, and keeps it for the tasks that follow', async () => {
		const answers: TaskAnswer[] = [];
		let woken = () => {};
		const source = {
			onmessage: null as ((event: MessageEvent<TaskMessage>) => unknown) | null,
			postMessage(answer: TaskAnswer) {
				answers.push(answer);
				woken();
			},
		};
		const answered = () => new Promise<void>((resolve) => (woken = resolve));
		serveTasks(source);
		const task = (tag: string) =>
			`data:text/javascript,export function run(input, wasm) { return { output: wasm("shared")/*${tag}*/ }; }`;
		const send = async (script: string, modules?: [string, WebAssembly.Module][]) => {
			const done = answered();
			const request: TaskRequest = [answers.length + 1, script, undefined, script, modules];
			source.onmessage?.({ data: request } as MessageEvent<TaskMessage>);
			await done;
		};
		const first = task('a');
		const second = task('b');
		const moduleOfFirst = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
		// Both tasks name their file `shared`, and each worker keeps them apart.
		await send(first, [[moduleKey(first, 'shared'), moduleOfFirst]]);
		await send(second, [[moduleKey(second, 'shared'), EMPTY_MODULE]]);
		// A later task of the first module gets its file again, with none sent this time.
		await send(first);
		expect(answers.map((answer) => answer[1])).toEqual([
			moduleOfFirst,
			EMPTY_MODULE,
			moduleOfFirst,
		]);
	});

	test('sends module bytes where the native page records them and compiles them in the worker', async () => {
		const sourceKey = Symbol.for('null3d.wasmModuleSource');
		const globals = globalThis as Record<PropertyKey, unknown>;
		const previous = globals[sourceKey];
		globals[sourceKey] = (module: object) =>
			module === EMPTY_MODULE ? Uint8Array.from(EMPTY_BYTES).buffer : undefined;
		try {
			const sent = moduleForWorker(EMPTY_MODULE);
			expect(sent).toBeInstanceOf(ArrayBuffer);
			expect([...new Uint8Array(sent as ArrayBuffer)]).toEqual([...EMPTY_BYTES]);
			const compiled = await resolveWorkerModule(sent);
			expect(compiled).toBeInstanceOf(WebAssembly.Module);
			expect(compiled).not.toBe(EMPTY_MODULE);
			const placeholder = new ArrayBuffer(0);
			expect(moduleForWorker(placeholder as unknown as WebAssembly.Module)).toBe(placeholder);
			expect(await resolveWorkerModule(placeholder)).toBe(placeholder);
			expect(await resolveWorkerModule(EMPTY_MODULE)).toBe(EMPTY_MODULE);
		} finally {
			if (previous === undefined) delete globals[sourceKey];
			else globals[sourceKey] = previous;
		}
	});
});

describe("a worker's task server", () => {
	test('hands every run of a task module the same module getter, which a full collection leaves alive', async () => {
		const answers: TaskAnswer[] = [];
		let woken = () => {};
		const source = {
			onmessage: null as ((event: MessageEvent<TaskMessage>) => unknown) | null,
			postMessage(answer: TaskAnswer) {
				answers.push(answer);
				woken();
			},
		};
		serveTasks(source);
		// Each module answers with the getter that its run was handed.
		const task = (tag: string) =>
			`data:text/javascript,export function run(input, wasm) { return { output: wasm }; }/*${tag}*/`;
		const send = async (script: string) => {
			const done = new Promise<void>((resolve) => (woken = resolve));
			const request: TaskRequest = [answers.length + 1, script, undefined, script, undefined];
			source.onmessage?.({ data: request } as MessageEvent<TaskMessage>);
			await done;
		};
		const first = task('getter-a');
		const second = task('getter-b');
		await send(first);
		await send(first);
		await send(second);
		const getters = answers.map((answer) => answer[1]);
		expect(typeof getters[0]).toBe('function');
		expect(getters[1]).toBe(getters[0]);
		// Another module has a getter of its own, which reads that module's files.
		expect(getters[2]).not.toBe(getters[0]);
	});
});

describe("the task loader's caches", () => {
	/** A file of its own for each test, so a cache that one test filled never answers another. */
	const fileOf = (name: string): WasmFile => ({
		name: 'test',
		url: new URL(`http://localhost/tasks-${name}.wasm`),
		what: 'the test module',
	});
	const original = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = original;
	});

	test("reads a URL's text and a task's module key once", () => {
		const url = new URL('http://localhost/cache-test.wasm');
		expect(hrefOf(url)).toBe(hrefOf(url));
		expect(hrefOf(url)).not.toBe(hrefOf(new URL('http://localhost/other.wasm')));
		const task: Task = { name: 'cache-test' };
		expect(keyOf(task, 'a', 'one')).toBe(keyOf(task, 'a', 'one'));
		expect(keyOf(task, 'a', 'one')).not.toBe(keyOf(task, 'a', 'two'));
	});

	test('tries a failed download again, and reads the resolved module without another ask', async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			if (calls === 1) return new Response(null, { status: 500 });
			return new Response(EMPTY_BYTES, {
				headers: { 'Content-Type': 'application/wasm' },
			});
		}) as unknown as typeof fetch;
		const file = fileOf('retry');
		await expect(compileOnce(file, error)).rejects.toBeDefined();
		expect(compiledModule(file)).toBeUndefined();
		const module = await compileOnce(file, error);
		expect(compiledModule(file)).toBe(module);
		// The third ask takes the kept promise, so the file downloads once more.
		expect(await compileOnce(file, error)).toBe(module);
		expect(calls).toBe(2);
	});

	test('uses a native decoder module without downloading its file', async () => {
		const file = fileOf('native-skip');
		const placeholder = new WebAssembly.Module(EMPTY_BYTES);
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			throw new Error('native decoder should not fetch');
		}) as unknown as typeof fetch;
		const module = await compileOnce(file, error, () => placeholder);
		expect(module).toBe(placeholder);
		expect(compiledModule(file)).toBe(placeholder);
		expect(await compileOnce(file, error, () => new WebAssembly.Module(EMPTY_BYTES))).toBe(
			placeholder,
		);
		expect(calls).toBe(0);
	});

	test('surfaces a missing native decoder hook without downloading its file', async () => {
		const file = fileOf('native-missing-hook');
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			throw new Error('non-emitted decoder URL should not fetch');
		}) as unknown as typeof fetch;
		await expect(
			compileOnce(file, error, () => {
				throw new Error('null3D: the native host does not provide the meshoptDecode decoder hook.');
			}),
		).rejects.toThrow(/meshoptDecode/);
		expect(compiledModule(file)).toBeUndefined();
		expect(calls).toBe(0);
	});

	test('gives two concurrent asks the one pending download', async () => {
		const file = fileOf('concurrent');
		let calls = 0;
		let answer: (response: Response) => void = () => undefined;
		globalThis.fetch = (() => {
			calls++;
			return new Promise<Response>((resolve) => (answer = resolve));
		}) as unknown as typeof fetch;
		const first = compileOnce(file, error);
		const second = compileOnce(file, error);
		expect(second).toBe(first);
		answer(
			new Response(EMPTY_BYTES, {
				headers: { 'Content-Type': 'application/wasm' },
			}),
		);
		expect(await first).toBe(await second);
		expect(compiledModule(file)).toBe(await first);
		expect(calls).toBe(1);
	});
});
