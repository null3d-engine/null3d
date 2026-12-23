---
id: api/tasks
title: Tasks on the job workers
summary: "runTask: an add-on's code and WebAssembly on the job workers; shared memory; ordering with the frames; failures."
---

# Tasks on the job workers

An add-on can move heavy work off the thread that runs the sketch, and onto the engine's job workers. `runTask` runs a task there while the frames continue.

- [run-task.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/shared/run-task.ts) sends a task.
- [workers/tasks.ts](https://github.com/null3d-engine/null3d/blob/main/packages/engine/src/workers/tasks.ts) runs it in the worker.

A task is an object with three parts: a name, the address of the module that runs, and the WebAssembly files that the module uses. The module exports `run`, and the worker calls it for each task. The answer travels back to the thread that called `runTask`.

```ts
import { runTask, type Task } from '@null3d/engine';

export const SELECT_TASK: Task = {
  name: 'splats-select',
  script: new URL('./select-task.ts', import.meta.url),
  wasm: [
    { name: 'splats', url: new URL('./splats.wasm', import.meta.url), what: 'the splat selector' },
  ],
};

export async function selectChunks(view: Int32Array): Promise<number[]> {
  const answer = await runTask<[chosen: number[]]>(SELECT_TASK, [view]);
  return answer[0];
}
```

The Gaussian splats add-on uses a task like this to choose each chunk's splats, nearest first. Its [select.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/select.ts) holds the task object, and [select-task.ts](https://github.com/null3d-engine/null3d/blob/main/packages/splats/src/select-task.ts) the module. The engine's transparent pass sorts the chosen rows itself, as it does for every blended draw, so a task chooses rows but does not sort them for drawing.

The module that the task's address names looks like this:

```ts
export function run(input, wasm) {
  const module = wasm('splats'); // the compiled WebAssembly module, by the name the task gives it
  const selector = startSelector(module); // the add-on's own start of its WebAssembly
  const chosen = selector.select(input[0]); // reads the caller's shared buffer
  // ... write the chosen chunks into the shared buffer ...
  return { output: [chosen] };
}
```

`run` returns an object with the answer in `output`, and the promise of `runTask` resolves with that `output`. A `run` that returns its answer directly resolves the promise with `undefined`.

`runTask(task, input, [buffer])` moves a buffer of the input to the worker, and `run` can return `{ output, transfer: [buffer] }` to move one back. A moved buffer is empty on the side that sent it.

Send the input and the answer of a task that runs every frame as arrays or typed arrays, not as objects. A task that runs seldom, such as once at load, may pass objects.

A task's input and output must pass to another worker: numbers, strings, plain objects and arrays, typed arrays, `ArrayBuffer`s and `SharedArrayBuffer`s.

- The worker gets a copy of each input, and the thread that called `runTask` gets a copy of each answer.
- Chrome keeps the shape of a copied object only while such an object is alive. A full garbage collection then throws away the optimized code that read it, and that code compiles again over the next seconds.
- Chrome keeps an array's shape for the life of the page, so the code that reads it stays fast.
- An array that also holds objects or strings keeps a fraction as a number object, and each write makes a new one. Keep the numbers that change at each call in a typed array.

<details>
<summary>Technical details: moving buffers</summary>

The engine copies an `ArrayBuffer` by default. To move one instead of copying it, name it in a transfer list, which saves the copy of a large buffer.

</details>

The engine imports the module once in each worker that runs the task, so the module keeps its state between tasks. Each WebAssembly file compiles once per page, and the engine sends the compiled module to the workers.

## What the engine guarantees

- **Off the sketch thread.** The task runs in a job worker, not in the thread that runs the sketch.
- **Frames first.** The engine never waits for a task in a frame. A job worker leaves the job system only between the chunks of a frame. With two or more job workers, one stays for the frames.
- **Ordering.** The engine hands an answer to the thread that called `runTask` between two frames. Code in the promise's `then` runs before the next frame's `onUpdate`, and that frame draws what the task wrote. Hold mode runs its frames with no frame loop. Its held frame first waits for the tasks that the sketch queued. It then draws one more frame at the held time. With [motion vectors](../concepts/render-graph.md#motion-vectors), hold mode waits before the held frame and the frame before it, and draws no extra frame.
- **No fixed order between tasks.** Tasks run at the same time in different job workers. Their answers come back in no fixed order, so await one task's answer before you queue the next when the order matters.
- **Shared memory.** A `SharedArrayBuffer` in the task's input reaches the worker shared rather than copied. The worker writes into the same memory that the sketch reads.
- **A task always runs.** Where no job worker takes the task, the engine starts a task worker for it, as on a page without worker threads.

## Shared memory

A per-frame task copies no data when its input and output live in one `SharedArrayBuffer`. The engine posts the buffer to the worker without copying it, and the task writes the result into it.

```ts
const shared = new SharedArrayBuffer(4 * (1 + count * 2));
const view = new Int32Array(shared);
// view[0] holds the count, view[1] to view[count] the values, and the task writes the chosen
// indices after them.
Atomics.store(view, 0, count);
const answer = await runTask(SELECT_TASK, [view]);
const chosen = view.subarray(count + 1, count + 1 + count);
```

While a task runs, both threads read the shared memory. Order the writes that both threads read with `Atomics`. Once the promise resolves, the worker has stopped writing, and the sketch reads the buffer as it stands.

A page without the isolation headers has no `SharedArrayBuffer`. Use an `ArrayBuffer` instead: the engine copies it to the worker, and the task's output returns a copy. [Hosting and cross-origin isolation](../getting-started/hosting.md) gives the headers.

## Failures

The promise rejects in four cases:

| What failed | The rejection |
| --- | --- |
| The task's WebAssembly file does not download or compile | An engine error, such as E1406 or E1418 |
| The task's module, or its WebAssembly, does not start | A `TaskFailure` with the stage `'load'`, whatever the task's input. A thrown `TaskLoadError` reports it |
| The task's `run` throws | A `TaskFailure` with the stage `'run'`, and the error's message |
| The engine stops before the answer arrives | A `TaskFailure` with the stage `'stopped'` |

A task that fails does not stop the engine, and a later task tries again. A module that fails to load is imported again on the next task.

## The task's module in a build

The address must name a module that the browser imports. With the engine's Vite plugin, a production build bundles the module that `new URL('./file.ts', import.meta.url)` names into a chunk of its own, with its imports.

A worker imports it as it does any module, and raw TypeScript would not parse there. A development server compiles a TypeScript file on request.

The plugin leaves a file under a package's `dist` folder as it is, so a published add-on ships its task already built. That file must run on its own: bundle anything that it imports, or keep it free of imports.

## Related pages

- [Building an add-on](../guides/add-ons.md): the package rules and the check.
- [Sketch API: defineSketch and the context](sketch.md): the callbacks, and where to queue a task.
- [Architecture: threads and the frame](../concepts/architecture.md): the job workers and the pipelined frame.
- [Hosting and cross-origin isolation](../getting-started/hosting.md): the headers that a page needs for shared memory and for the engine's threads.
- [Gaussian splats](splats.md): a cloud whose chunks a task chooses.
- [Terrain](terrain.md): the ground's quadtree and block build run as tasks.
- [Wind](wind.md): the field's answers come from a task.

## API reference

[The API reference](reference/tasks.md) lists every export of this page with its type and description. The engine's doc comments make it.
