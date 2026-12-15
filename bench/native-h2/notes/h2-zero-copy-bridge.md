# H2 zero-copy core memory bridge

The native port removes WebAssembly from the sketch thread. The Rust core then owns its arrays in
native memory, and the engine's TypeScript still reads and writes them through the typed-array
views that `MemoryViews` makes from `memory.buffer`. The open question was whether JavaScriptCore
can expose that memory as an ArrayBuffer without a copy, on iOS and on Android.

The answer is yes on both platforms, on a device as well as a simulator. The proof is in
[`../zero-copy-spike/`](../zero-copy-spike/README.md): a shared C++ bridge, the engine's real
`CoreMemory`, a macOS host, an iOS simulator app, an iPad device app and an Android emulator app.
All fifteen runs (five hosts, three runs each) pass every check.

## Answer

| Platform | No-copy wrap | Growth without a copy | Shared buffer | Verdict |
| --- | --- | --- | --- | --- |
| iOS, system JavaScriptCore, simulator and iPad Pro 2018 | Yes, `JSObjectMakeArrayBufferWithBytesNoCopy`, iOS 10 and later | Yes, reserve address space and commit more, then wrap the larger length over the same pointer | No `SharedArrayBuffer` in the runtime; no C API makes one | Viable for the single-threaded build, proven on the device interpreted |
| Android, `jsc-android` 294992 | Yes, same API | Yes, the same reserved-space path | `SharedArrayBuffer` exists with `JSC_useSharedArrayBuffer`, but no C API makes one no-copy; a JavaScript-allocated one can be shared with native code | Viable; shared memory needs the JavaScript direction |
| macOS host | Yes, same API | Yes | No `SharedArrayBuffer` | Control run only |

The largest risk is not the wrap. It is that the engine must swap `memory.buffer` synchronously
inside the native call that grows the memory, before the TypeScript caller makes its next view, and
that the old buffer's memory lives until collection.

## The API on each platform

JavaScriptCore's public C API has the same three functions on both platforms:

- `JSObjectMakeArrayBufferWithBytesNoCopy(context, bytes, length, deallocator, context, exception)`
  makes an ArrayBuffer whose backing store is the given pointer.
- `JSObjectGetArrayBufferBytesPtr(context, object, exception)` returns that pointer.
- `JSObjectMakeTypedArrayWithBytesNoCopy(context, type, bytes, length, deallocator, context,
  exception)` makes a typed array over the pointer directly.

The iOS simulator SDK declares them in `JSTypedArray.h` as available from macOS 10.12 and iOS 10,
and `JavaScriptCore.tbd` exports all three. The `jsc-android` 294992 package declares them in the
same header and `libjsc.so` exports `JSObjectMakeArrayBufferWithBytesNoCopy`,
`JSObjectGetArrayBufferBytesPtr` and `JSObjectMakeTypedArrayWithBytesNoCopy`. Both ran in this
spike.

The deallocator is called when the buffer is collected, and the header says it is also called if
the make call throws. The bridge therefore counts one reference for the ArrayBuffer and releases it
in the deallocator; the app holds one reference and releases it when the engine stops. Native
memory is freed when the last of the two goes.

JavaScriptCore can call the deallocator on its collector's thread, while the JavaScript thread waits
for that collection inside an API call. A lock that the JavaScript thread holds across such a call
then stops both threads for good. This happened once, with WebKitGTK 2.54.5 on Android
([D-477](../../../.dev/decisions/D-477-android-javascriptcore-build.md)), because the bridge held one
lock in every call. The bridge's deallocator now counts the dropped buffers on their block and
adds the block once to a lock-protected list, without allocating. Every bridge function drains that
list on entry, on the JavaScript thread. A block can have several ArrayBuffers, so the count keeps
every release. The runs in this note used the earlier lock. The Android soak on WebKitGTK and the
host build ran after the change; the iOS apps have not run again with it.

There is no `JSObjectMakeSharedArrayBufferWithBytesNoCopy` in either header. A native block cannot
become a `SharedArrayBuffer` through the public API. This matters only if JavaScript workers must
share the memory: native threads can share ordinary mapped memory on their own.

The Android JSC build reports no `WebAssembly` global at all, so the core could not run as
WebAssembly there either.

Android adds one wrinkle. Its heap allocator can return memory-tagged pointers, with the tag in
the top byte (the observed raw pointer was `0xb400006ec2be5e98`). The tag is above bit 47, so a
pointer passed through a JavaScript number loses low bits to the double's precision. The bridge
masks pointers to the low 48 bits for reporting and never passes a pointer through JavaScript as an
operand.

## Evidence

### Pointer identity and mutation

The native block pointer, `JSObjectGetArrayBufferBytesPtr` of the wrapped ArrayBuffer, and
`JSObjectGetTypedArrayBytesPtr` of a typed array over it are equal in every run:

| Host | Example address (low 48 bits) |
| --- | ---: |
| macOS host | 33,407,631,360 |
| iPhone 17 simulator | 5,637,177,344 |
| iPad Pro 2018 device | 4,907,335,680 |
| Android emulator, JIT | 479,021,174,784 |
| Android emulator, no JIT | 480,450,113,536 |

Writes cross in both directions. A JavaScript `Uint32Array` write of `0xdeadbeef`, a `Float64Array`
write of `123.456` and a byte write all read back correctly from native code. Native writes of
`0x0badf00d`, `-9.25` and `0x33` all read back correctly in JavaScript. A full 1 MiB pattern
written through the JavaScript view matches native reads at 257 sampled offsets, and a native
32-bit write lands in the expected four bytes of the view.

### Wrap cost

The wrap does not copy. The minimum of twenty quiet trials, with the heap collected before each,
is roughly flat with size and far below the cost of copying:

| Host | 64 KiB | 1 MiB | 16 MiB |
| --- | ---: | ---: | ---: |
| macOS host, JIT | 0.25 µs | 0.25 µs | 4.17 µs |
| iPhone 17 simulator, host JIT | 0.17 µs | 0.63 µs | 0.50 µs |
| iPad Pro 2018 device, no JIT | 0.88 µs | 10.7 µs | 10.3 µs |
| Android emulator, JIT | 0.42 µs | 0.50 µs | 3.58 µs |
| Android emulator, no JIT | 0.46 µs | 0.42 µs | 4.04 µs |

The medians of the same trials are much larger and vary between sessions: 0.6 to 506 µs for 1 MiB,
and 0.5 to 440 µs for 16 MiB. The spread comes from JavaScriptCore's collection. Registering a
large external buffer can push its external-memory accounting over the threshold and start a
collection inside or just after the wrap. A copy of 16 MiB would take far longer: allocating and
copying 1 MiB to 2 MiB already cost 17 µs on the host and 88 µs to 0.77 ms on the mobile hosts.
The typed-array no-copy API is cheaper still: 0.25 to 0.67 µs per wrap across the hosts.

Growth is rare, so the median collection cost is a one-off pause at growth, not a per-frame cost.
It is still a reason to wrap as few times as possible.

### Per-frame cost

The engine's frame work is `CoreMemory.refresh()` followed by the six scene views and a write to
each, for a 1,000-row scene. Values are the median of three runs, in microseconds:

| Host | Frame with data property | `refresh` only | `buffer.byteLength` | Frame with native getter |
| --- | ---: | ---: | ---: | ---: |
| macOS host, JIT | 1.00 | 0.121 | 0.029 | 1.34 |
| iPhone 17 simulator, host JIT | 0.19 | 0.008 | 0.005 | 0.50 |
| iPad Pro 2018 device, no JIT | 2.25 | 0.324 | 0.090 | 5.23 |
| Android emulator, JIT | 1.52 | 0.110 | 0.028 | 5.00 |
| Android emulator, no JIT | 5.87 | 0.640 | 0.123 | 11.09 |

The buffer must be a plain data property. A getter that calls into native code adds 46 ns (iOS
simulator), 71 ns (macOS host), 263 ns (Android JIT) and 224 ns (Android no-JIT) per access, over
the data property's 4.5 to 123 ns. The frame reads the property seven times, so the getter adds
about 0.3 to 1.8 µs per frame. The bridge should update the property only when the memory grows.

The frame figure is the engine's view work, not a whole frame. The existing H2 reports put the
no-JIT iPhone scene update much higher; this test only isolates the cost of making the views over
native memory.

### The iPad device versus the simulator

The iPad Pro 2018 is a paired device and runs the same signed app with JavaScriptCore
interpreted. The simulator runs with the host JIT. Three runs on each give these medians:

| Metric | iPhone 17 simulator, host JIT | iPad Pro 2018, no JIT | Device / simulator |
| --- | ---: | ---: | ---: |
| Pointer identity | same | same | - |
| Wrap 1 MiB, minimum | 0.63 µs | 10.7 µs | 17× |
| Wrap 16 MiB, minimum | 0.50 µs | 10.3 µs | 21× |
| Wrap 1 MiB, median | 66 µs | 244 µs | 3.7× |
| Wrap 16 MiB, median | 69 µs | 249 µs | 3.6× |
| Engine frame, six views | 0.19 µs | 2.25 µs | 12× |
| `refresh` only | 0.008 µs | 0.324 µs | 40× |
| `buffer.byteLength` | 0.005 µs | 0.090 µs | 20× |
| Buffer getter access, added | 0.046 µs | 0.364 µs | 7.9× |
| Frame with native getter | 0.50 µs | 5.23 µs | 10× |
| Copy growth, 1 MiB to 2 MiB | 88 µs | 274 µs | 3.1× |
| `mprotect` 1 MiB more | 0.25 µs | 0.91 µs | 3.6× |
| Reserved growth keeps the pointer | yes | yes | - |
| Dropped buffers reaching the deallocator | 98 of 101 | 99 of 101 | - |

The device confirms the bridge, and the interpreter changes the size of the costs, not their
shape. The wrap stays cheap enough to prove no copy: 16 MiB crosses in about 10 µs. The engine's
six views cost 2.25 µs a frame, twelve times the simulator's 0.19 µs, which is what losing the JIT
does to the TypeScript view work. The refresh check alone is 0.324 µs, forty times the
simulator's 0.008 µs, so the engine's call into `checkGrowth` on every core call is the figure to
watch on the device. The reserved-address-space growth kept the pointer, the moved-count path
stepped the generation without a re-wrap, and the old buffer stayed readable until collection, as
on every other host.

### Growth

Two growth paths were measured.

**Copy to a larger block.** The native side allocates a larger block, copies the old bytes and
returns a new id; JavaScript wraps it and assigns it to `memory.buffer`. The engine then behaves
exactly as it does for `WebAssembly.Memory.grow` in the single-threaded build:

- `CoreMemory.refresh()` returns true and the generation steps once.
- The holder registered with `holdViews` drops its views exactly once.
- The new buffer holds the old bytes.
- The new block has a different address.

The copy itself costs 88 µs on the iOS simulator, 274 µs on the iPad, 17 µs on the macOS host,
and 0.23 to 0.77 ms on the emulator for 1 MiB to 2 MiB. The emulator's native timings are noisy.
Wrapping the grown buffer then costs the same as any wrap.

One difference from WebAssembly matters. The old external ArrayBuffer is not detached. After the
growth the old view is still readable, unlike a single-threaded WebAssembly memory, whose views
become empty. The engine's generation check makes it drop the views, so the engine is safe, but
any code that keeps a view outside the engine keeps the old native memory alive and sees stale
data. The bridge does not free that memory; the deallocator does, when the last JavaScript object
that views it is collected.

**Commit more reserved address space.** This is the recommended path. The core reserves a large
region with `mmap(PROT_NONE)` and commits pages with `mprotect` as it needs them. Growth keeps the
base pointer; the bridge wraps a new, longer ArrayBuffer over the same base. No allocation moves
and no byte is copied.

| Host | Base pointer before | Base pointer after | `mprotect` | Wrap of the grown length |
| --- | ---: | ---: | ---: | ---: |
| macOS host | 4,812,980,224 | 4,812,980,224 | 0.23 µs | 0.75 µs median |
| iPhone 17 simulator | 5,637,177,344 | 5,637,177,344 | 0.25 µs | 0.75 µs median |
| iPad Pro 2018 device | 4,661,133,312 | 4,661,133,312 | 0.91 µs | 0.25 ms median |
| Android emulator, JIT | 474,526,777,344 | 474,526,777,344 | 1.16 µs | 1.38 µs median |
| Android emulator, no JIT | 476,147,499,008 | 476,147,499,008 | 0.38 µs | 0.50 ms median |

The engine sees the larger `byteLength`, steps the generation and drops the views. The bytes stay
in place, so the data is intact without a copy. The reservation costs only address space; the
committed pages are the memory in use. The bridge leaves the reservation owned by the core for the
engine's lifetime, and old ArrayBuffers over the same range stay valid.

**A move without growth.** The core can also move the scene's arrays inside the committed range
and bump the count at `arraysMovedAddress`, exactly as the engine's stub does. In all four hosts a
native `memmove` and a counter bump made `CoreMemory.refresh()` return true, stepped the
generation, kept the same buffer object and dropped no views. The moved value was readable at the
new address. This is the cheap path: one 32-bit write by the core and one 32-bit read by the
engine's next `refresh`.

### Reclamation

The deallocator runs when the collector drops the ArrayBuffer. In the reclamation test, 20 to 99
of 101 dropped buffers reached the deallocator during the collection loop; the rest stayed on the
conservative stack and were collected later. One no-JIT Android run deferred 81 of them; the
iPad reached 99 in all three runs. The native reference held by the app keeps the block
alive until it is released, so a dropped JavaScript buffer alone does not free the core's memory.
Memory use therefore follows collection timing, not the engine's growth calls. With the
reserved-address-space path the question is moot: the range is never freed at growth.

### Shared buffers

On the iOS simulator and the macOS host `typeof SharedArrayBuffer` is `undefined`. On Android,
with `JSC_useSharedArrayBuffer=true`, `SharedArrayBuffer` exists and `Atomics` works on it.

The public C API cannot make a native block into a `SharedArrayBuffer`. The closest alternative is
the other direction, and it was proven on Android: JavaScript allocates a `SharedArrayBuffer`,
takes a typed array over it, and native code gets the bytes pointer with
`JSObjectGetTypedArrayBytesPtr`. The probe read 11 natively, wrote 18, and the JavaScript view and
`Atomics` both saw the result. That gives JavaScript workers and native threads one buffer without
a copy. Its limits are that the allocation and any growth happen in JavaScript, and native code
must copy the old contents into the new shared buffer. It is not available on iOS.

The JSC builds tested here also allow `Atomics.load` and `Atomics.store` on a typed array over a
plain, non-shared ArrayBuffer. Both the iOS runtime and the Android JSC returned the stored value;
the engine's `Atomics` calls on the control block therefore ran on the bridge's plain buffer. This
is outside the ECMAScript requirement and should not be relied on for cross-thread ordering. The
single-threaded native build can keep the calls, but a guard that uses plain loads and stores when
the buffer is not shared is safer.

## What the engine's memory layer must do

The memory layer already speaks the right language. `MemoryViews` reads only `memory.buffer` and
its `byteLength`, and `CoreMemory` reads the same. `memoryBytes` reads `memory?.buffer.byteLength`.
No engine code on the scene or sketch path needs `WebAssembly`, and the harness ran the real
`CoreMemory` over a plain `{ buffer }` object on all four hosts. The guarantees are:

1. **Use a data property.** `sketch.memory` is `{ buffer: <ArrayBuffer> }`. Replacing the property
   is cheap. A getter that calls native code costs microseconds per frame.
2. **Update the property before the native call returns.** When the core grows, it must wrap the
   new length and assign it to the memory object's `buffer` before control returns to TypeScript.
   The engine's next `checkGrowth` calls `CoreMemory.refresh()`, and that must see the new length.
   A growth that finishes after the call returns is invisible to the generation check.
3. **Grow by committing reserved space.** Reserve a generous region at start, keep the base, and
   expose a longer ArrayBuffer on each growth. This makes growth copy-free and keeps every old
   view valid. A relocation to a new block also works, but pays a copy and leaves the old block
   alive until collection.
4. **Make the length grow strictly, or bump the moved count.** `MemoryViews.grown()` compares only
   `byteLength`. A relocation to a block of the same length is invisible. Every growth that moves
   the arrays must either make the length larger or bump `arraysMovedAddress`.
5. **Keep the moved count where the core writes it.** `runner.ts` passes
   `glue.arraysMovedAddress()` to `CoreMemory`. The core writes that 32-bit word whenever it moves
   a viewed array inside the buffer. `CoreMemory.refresh()` then steps the generation without
   dropping the views, which is correct because the ArrayBuffer object did not change.
6. **Do not free the old block at growth.** The deallocator owns it. With reserved space, make the
   deallocator a no-op and release the reservation at engine stop.
7. **Keep the bridge's view of a pointer out of JavaScript.** Android can return tagged pointers;
   raw addresses above 2^53 lose precision as numbers. If JavaScript needs an address at all,
   return the low 48 bits, and prefer ids.

## What the engine must change

- `packages/engine/src/scene/memory.ts` needs no signature change: the constructor already takes a
  memory object with a `buffer` property. The native host passes its own object instead of
  `WebAssembly.Memory`.
- The runner start path must accept that memory object in place of `sketch.memory`, and the glue
  must be the native bridge's glue. `checkGrowth` already runs after every call that can grow; the
  bridge must hook the buffer swap into those calls.
- The browser page layer (`page/loader.ts`, `page/engine.ts`, `page/memory-pool.ts`) assumes real
  `WebAssembly.Memory` and `memory.grow`. The native host bypasses it. Nothing in the scene or
  sketch layer needs changing for the bridge itself.
- The `Atomics` calls in `scene/pass-reads.ts`, and the page layer's control-block calls, assume a
  shared control block. On the tested JSC builds they work on a plain buffer, but the single-thread
  native build should either keep the control block in native memory and use plain loads and stores,
  or guard the `Atomics` calls on `buffer instanceof SharedArrayBuffer`.
- The memory layer should reserve address space rather than grow by reallocation. That is a change
  in the native core's allocator and in the bridge, not in TypeScript.

## Failures and limitations

- The iPhone figures are the simulator, which runs with the host JIT. The iPad Pro 2018 row is a
  device, interpreted, and is the reference for the no-JIT iOS path. No iPhone device figure was
  taken; the iPad is the slower, interpreter-bound side of the two.
- The JIT state is not queried at runtime. The Android app requests it with `JSC_useJIT`, the
  benchmark's own method; the simulator is taken to use the host JIT, as the H2 benchmark records.
  The iPad runs a third-party app, which the platform forbids from using the JIT. No runtime check
  proves any of the three states.
- The emulator's per-frame and native-copy figures vary between sessions by up to about 40
  percent. The minima of the wrap are stable; the medians are not, because they include collection.
- A large wrap can trigger a collection, costing tens to hundreds of microseconds. On the no-JIT
  emulator the 16 MiB median reached 440 µs, against a 4 µs minimum. Growth should be rare and
  should commit reserved space rather than allocate.
- JavaScriptCore's collection is conservative. Some dropped buffers stay alive on the stack, and
  20 to 99 of 101 reached the deallocator in one loop. Reclamation timing must not be used as a
  signal that the engine's growth completed.
- The external ArrayBuffer is not detached when the engine swaps `memory.buffer`. This is safer
  than `WebAssembly.Memory.grow` for old views, but it hides a stale view instead of making it
  throw. The engine's holder mechanism must remain the only way views are kept.
- No public API makes a no-copy `SharedArrayBuffer`. iOS has no `SharedArrayBuffer` at all. A
  threaded build that requires JavaScript workers reading core memory is not viable on iOS; a
  single-threaded sketch thread with native threads inside the core is.
- The reserved-space path is proven as a mechanism, not integrated with the Rust core's allocator.
  It needs a reservation at startup and a commit function in the core's memory manager.
- The proof uses the engine's real `CoreMemory` and `MemoryViews`, not the Rust core. The native
  reads and writes are a stand-in for the core's own access to the same memory.
- Pointers are reported with the low 48 bits. The Android allocator tags the high byte; comparisons
  through the bridge are exact at 48 bits, and the raw tag is not part of the address.

## Reproduce

The commands, build products and evidence are in
[`../zero-copy-spike/README.md`](../zero-copy-spike/README.md). The three-run results and the app
logs are committed under `zero-copy-spike/evidence/`, in `macos-host/`, `ios-simulator/`,
`ios-device/`, `android-emulator-jit/` and `android-emulator-no-jit/`. The run scripts write fresh
copies to the ignored `build/evidence/` and `build/device-evidence/` directories.
