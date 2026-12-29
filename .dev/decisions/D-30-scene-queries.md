# D-30: Raycasts and overlap queries over the scene

Status: decided and built, with input checks in every build. Not built yet: the capsule test for skinned characters, so queries test a skinned character in its bind pose. Task: M2-D2.

Summary: Queries write into the caller's hit objects and arrays, allocate nothing, and give three.js's `Raycaster` hits with its layer default and face rules. Overlap queries test triangles, each item's box comes from its mesh, and a mesh's tree builds when a query first meets its box or, on a job worker, when a ray comes close to it. Every build refuses query input that is not finite in 32 bits, at no cost a Mac could measure.

## Question

D-27 built the trees. This record settles how sketches query them:

1. What a query returns, and where its results go.
2. What an overlap query tests: bounding spheres or triangles.
3. Which box stands for each object and instance row in the scene's trees.
4. When a mesh's tree is built, for meshes that come from the geometry generators and from arrays.
5. Which frame's positions a query sees.
6. How a batch of rays reaches the job workers.

## Rule

- Every raycast gives three.js's `Raycaster` hits on the same scene: the same objects, rows and triangles, at the same distances to 32-bit precision.
- Every query gives the answer of testing every triangle of every object and row in turn, to the bit.
- A query allocates nothing once its lists have grown to the most hits any query found, in TypeScript and in the core.
- A frame without queries costs nothing more.
- A query fails only with an error code that says how to fix the call.

## Data

### Answers against brute force

`crates/null3d-core/tests/queries.rs` builds 10 frames of a scene of objects and two instance batches. Objects are created, destroyed, hidden and moved across cells, some 6,378 km out. One batch is static and moves rows in some frames; the other is dynamic and changes its active rows in every frame. Each frame casts 180 rays and runs 60 overlap queries of each kind, over three layer masks. Every closest distance matches brute force to the bit, every list of every hit matches, and every overlap query finds the same items.

The browser test in `tests/image/raycast.spec.ts` builds the same scene in null3D and in three.js 0.186. It casts 600 seeded rays through both, on WebGPU and WebGL2 and in every thread mode. The scene has every generator shape, mirrored objects, a child of a turned group and double-sided materials. It also has hidden objects, objects on other layers and both kinds of instance batch. A sphere of 70,941 vertices makes WebGL2 store a mesh in several parts. The test allows no difference in hit object, row or triangle. Distances and points may differ by up to 2e-4 of the distance.

### Allocation

The test in `crates/null3d-core/tests/bvh_no_alloc.rs` counts allocator calls on the test thread and four job workers over 57 frames. Each frame moves 5,000 dynamic objects and 3,000 dynamic rows, and syncs the trees. Then it runs 100 rays of each raycast, 200 overlap queries and a batch of 500 rays. The count is 0, and 0 again with no job workers. Lists grow and never shrink, so a sketch reaches its steady state after its largest query. Until then, a ray that crosses more objects than any ray before it grows the list of every hit once. The call `SceneQueries::reserve` gives a test, or the engine, room up front.

### Costs

`bench_scene_queries` in `crates/null3d-core/tests/bench.rs` builds 20,000 static objects, 2,000 dynamic ones and a static batch of 10,000 rows in a square of 1 km. Half the objects are boxes of 12 triangles, and half are spheres of 960. Its 10,000 rays run from 30 m up toward random points on the ground, and 9,896 of them hit something. Two runs on a MacBook Pro with an M3 Max, at commit a73e47f5bd, with nothing else running, at a one-minute load average of 2.7:

| Measure | Cold run, right after the build | Warm run |
| --- | --- | --- |
| First sync: mesh boxes and both scene trees, one thread | 31.0 ms | 13.9 ms |
| First query to reach every mesh, 32,000 items, one thread | 6.8 ms | 3.8 ms |
| `raycast`, one thread, per ray | 1.36 µs | 1.38 µs |
| `raycastAny`, one thread, per ray | 0.76 µs | 0.76 µs |
| `raycastAll`, one thread, per ray | 8.3 µs | 8.8 µs |
| `overlapSphere` of 10 m, 10.2 objects found | 39 µs | 39 µs |
| `overlapBox` of 20 m | 12 µs | 12 µs |
| A batch of 10,000 rays: 1, 4 and 8 threads | 13.4, 3.5 and 1.8 ms | 13.4, 3.5 and 1.8 ms |
| A sync where 2,000 dynamic objects moved, 4 threads | 68 µs | 67 µs |

The first sync builds only the boxes of the meshes and the two scene trees. A mesh builds its own ray tree when a query first reaches it. The second row is the cost of the first query that reaches all of them.

The cold run started right after the bench was built, and its first sync and first query took longer. Compare figures with the warm run, not the cold one. A batch on 8 threads runs 7.3 times as fast as on one. A sketch can cast about 730 rays per millisecond on one thread, so pointer picks and line-of-sight checks cost little next to a frame.

How the data was produced: `cargo test -p null3d-core --release --test bench -- --ignored --nocapture --test-threads=1 bench_scene_queries`, twice.

### The page's side

`tests/image/raycast.spec.ts` also runs a loop of every query on the page's own thread, with every call finding something. Chrome's heap profiler finds no allocation in the query calls, the scene, the engine memory's views or the core's glue over 20,000 sampled iterations.

### The cost of the input checks

A quick check on a MacBook Pro, while other helpers built and tested (load averages of 27 to 71). The query loop page's production build ran in Chrome on a Mac's GPU, with the sketch on the page's thread. A timing loop was added for the run only. Each page load timed 100,000 calls of each kind 9 times. Loads of a build without the checks and a build with them took turns, 16 times each.

| 100,000 calls | Without the checks: median, best | With them: median, best |
| --- | --- | --- |
| `raycast` | 74.4 ms, 50.9 ms | 84.9 ms, 54.0 ms |
| `overlapBox` | 119.6 ms, 80.3 ms | 132.8 ms, 87.2 ms |
| `raycastBatch`, 1,000 rays a call | 66.2 ms, 45.1 ms | 76.1 ms, 48.9 ms |

The ratio of each pair of loads ran from 0.86 to 1.19, with a median of 1.05. All three kinds moved together in each pair. A third build had the checks in TypeScript but a core without the guards. It was no slower than the build without checks: its best `raycast` took 57.1 ms against 65.3 ms in the same 6 rounds. The core's own benchmark ran 6 times each in turns, as `bench_scene_queries` in a native release build. Its median `raycast` took 1.92 µs without the guards and 1.82 µs with them, and `overlapBox` 23.4 µs and 23.8 µs. So the guards cost no time that a Mac could measure, at most a few hundredths of a microsecond per call. A sketch that casts 1,000 rays in a frame would spend under 0.05 ms more.

How the data was produced: `bun run build` at a commit without the checks and at one with them, then `NULL3D_BUILD_PAGE=query-loop bunx vite build`. `vite preview` served each build's pages. A Playwright script timed `scene.raycast`, `scene.overlapBox` and `scene.raycastBatch` through a hook in the query loop sketch. The native runs used `cargo test -p null3d-core --release --test bench -- --ignored --nocapture --test-threads=1 bench_scene_queries` at both commits.

## Decision

### Results go into the caller's objects

The call `scene.raycast(origin, direction, options, hit)` writes the closest hit into `hit` and returns true or false. The calls `raycastAll`, `overlapSphere` and `overlapBox` fill the caller's array and return a count. They add hit objects only when the array is too short. The call `raycastBatch` fills typed arrays that the caller passes. In three.js, `intersectObjects` returns a new array of new objects for every ray. A sketch that casts in every frame would pay for them in every frame.

The core writes hit records of 14 numbers into one array of 64-bit floats, which TypeScript reads through a view. A query passes no fraction as an argument: TypeScript writes the ray into an input array first. Chrome's headless build boxes fraction arguments of calls that it does not inline, and the core's calls are never inlined. The hit array moves when it grows, so TypeScript reads its address again only when a query returns more hits than the view holds.

A hit names its object by slot and its batch by id. TypeScript keeps the wrapper of each slot and batch slot, and checks a batch's full id. A slot cannot hold a new object before the frame that applies the old one's destroy. So a slot's wrapper is always the object that the core found.

### Defaults follow three.js

The layer mask defaults to layer 0 alone, as `Raycaster.layers` does. A material's `doubleSided` decides the faces, as three.js's `side` does: front faces only otherwise. Faces are front or back in the object's own space, as three.js tests them, so a mirrored object keeps three.js's answers. `hit.triangle` is three.js's `faceIndex`, and `hit.instance` its `instanceId`. Two choices differ from three.js, and the docs say so:

- Hidden objects are never hit. three.js tests them unless the caller filters them out. The engine already gives hidden objects an empty box.
- `hit.normal` is the triangle's own normal in world space, turned to face the ray's origin. three.js gives the interpolated vertex normal in the object's space. A face normal is what placing a decal or a footstep needs, and it needs no normals in the mesh.

### Overlap queries test triangles

An overlap query finds the objects with a triangle within a sphere, or inside or crossing an axis-aligned box. Testing bounding spheres would be cheaper, but a long wall's sphere reaches far past the wall, so an explosion would hit walls meters away. The trees already reach the few triangles near the volume: the query moves the volume's box into each object's space and walks the mesh tree. The sphere test takes the closest point of each triangle. The box test is Akenine-Möller's separating axis test of 2001. Both run in 64-bit floats in the cell's frame, and treat a triangle with no area as its edges.

A volume entirely inside a closed mesh touches none of its triangles, so it does not find the mesh. Physics engines' mesh colliders behave the same way.

### Boxes come from the mesh

The trees take the mesh's own box, moved by the object's world matrix, not the box around the object's world bounding sphere. The sphere is the wrong box for two reasons. A sketch can give an object smaller bounds of its own (`setBounds`), and triangles outside them would then never be hit. And an unculled object has a sphere of radius 10^30, which every ray would visit. The mesh's box is also tighter for long objects. Moving a box costs a matrix product per object, inside the dynamic tree's budget of 0.1 µs per object.

The moved box grows by 2^-20 of its size and position and by 0.24 mm, four float steps at half a cell. A hit found in the mesh's space then lies in the box, so the trees find every hit that brute force finds.

### Instance rows join the trees

Each active row of a batch, as its last update wrote it, is one item. Rows of static batches join the static tree, and rows of dynamic batches the dynamic tree. Their ids count on from the scene's last slot, one run per batch. A batch's version counts its updates that wrote rows, so a sync refits the static tree only when a static batch's rows moved. A new batch or a destroyed batch lists every item again. An active count no higher than at the last listing refits: the listing keeps a place for each of those rows, and a row past the active count holds an empty box. A higher count lists again.

### A mesh's tree builds when a query first meets it

The renderer keeps every mesh's vertices and indices in its pages, which it needs again after a GPU loss. Queries read triangles from those pages, so a mesh costs no second copy, only its tree of about 20 bytes per triangle. The first sync after new meshes only measures the box around each one's triangles, on the job workers, one mesh per job.

Each frame's record step measures the boxes of the meshes made since the last frame. A load then spreads the passes over the frames that make the meshes, and the first query after the load measures none. A mesh that takes a removed mesh's id waits for the next sync, so a sketch that never queries pays only for its new meshes.

A query that meets the box of an item on its layers, whose mesh has no tree, asks for the tree. `SceneQueries::ask` then builds the trees that were asked for, one mesh per job, and runs the query again. The first run treats those meshes as missed, so no hit on one shortens the ray, and it meets every item that the second run can meet. A sketch that never queries builds no tree, and a mesh that no query comes near costs none.

Before, the first query built the tree of every mesh in the scene. On the Island demo the first ray came from the camera's clearance guard, which tests solid objects alone. It grew the core's memory from 285 to 361 MB, and stopped the demo with E1109 under the 320 MB limit of `tests/image/memory-limit.spec.ts`. With the trees of the met meshes alone it grew to 319 MB, which still did not fit. With the rule on layers below too, the first ray adds 2 MB and takes 19 ms in place of 148 ms, in Chrome on a Mac.

### The scene's trees hold the layers that queries test

An item takes over 130 bytes in the scene's trees. Most items of an outdoor scene are rows of plant batches, which a camera guard or a walking test never asks for. So each sync names its query's layers, and the trees leave out the rows of the batches on none of the layers named so far. The named layers only grow, so queries on two layers in turn list the scene once and not in each frame. Objects of the scene stay listed on every layer, because they are few beside the rows, and a query tests each one's layers.

Rejected: a tree for each layer. An item on several layers would stand in several trees, and a query on all layers would walk them all.

Each build works in room of its own, about 36 bytes per triangle. Builds that find no room beside the others run again one by one. An error then names the bytes that the one build asked for, with the memory's declared maximum. The trees built before it, and those that models stored, stay, so a later query needs no more memory than the first. Loaded models bring stored trees for large meshes, as D-27 says.

### A ray builds the trees ahead of it

A large mesh's tree takes longer than a frame to build. On the island route, the camera's clearance ray first meets large meshes at frames 2,465 and 2,675, and their trees took 26.9 ms (1.6 MB of tree) and 14.4 ms (1.0 MB) to build in those frames. Main stalls the same way: at 320 MB its rays there took 28.9 and 13.3 ms.

So after each single ray, a job worker builds the trees of the meshes past the ray's end, between frames (`SceneQueries::look_ahead`). The look ahead casts the ray again, 32 times as long, at least 2 m and at most 32 m. That cast walks the scene as any raycast does. It asks for the tree of each mesh without one that it meets before its first hit, and the look ahead takes those asks and builds no tree in the frame. A ray of 32 m or more, such as a pick ray with no limit, reaches no further, and its own query has built the trees up to its end, so it starts no cast. A cast that asks for no tree ends there; only a cast that asks reads each mesh's state to find the meshes. One look ahead builds at most 8 meshes and 262,144 triangles. A ray that moves with the camera then finds built the trees of the meshes that it comes to.

The look ahead follows the ray's line, because the guard's ray points along the camera's next move. The guard's ray is one move plus a margin of half a metre, about 0.86 m on the island route, where the camera moves about 0.35 m a frame. At four ray lengths, the look ahead saw the mesh of frame 2,675 only 9 frames before the ray met it, and its build was still running then, so that frame built the tree itself in 15.2 ms. At 32 lengths, about 27 m, a mesh comes into reach about 75 frames ahead. A sphere of that size round the ray's origin would build trees for many meshes that the camera never meets, and that memory counts against the page's limit. On the whole route the line starts 7 builds, of 133,996 triangles in all.

The renderer may change or free a mesh's pages while the worker runs, so the worker builds from a copy of the mesh (`Triangles::copy_into`). The copy holds each vertex's position in the bytes that the mesh stores, from the lowest vertex that the mesh's triangles use to the highest, and each triangle's three vertices. The frame decodes nothing. The worker reads the copy with the same decode that the mesh uses, so its tree equals a query's tree to the bit. For a mesh of 262,144 triangles the copy takes 0.37 ms (median of 12, worst 0.57 ms) on the M3 Max, natively. A copy that decodes each triangle's corners into boxes took 7.3 ms there.

All the meshes of a look ahead share one list of bytes and one list of indices, which every look ahead fills again. So the frame allocates only when a look ahead copies more than every look ahead before it, and the lists keep the room of that largest look ahead for the page's life: about 5 MB for a mesh of 262,144 triangles, and at most about 13 MB, for the most triangles that one look ahead copies. The page's memory limit covers them, because it bounds the whole core heap, so the island memory test at 320 MB draws with them in place. The count of the mesh trees' bytes leaves them out. The next sync takes the trees without a lock, as it takes the static tree's job. Each mesh counts the times that it lost its tree, and the sync takes no tree built from an older copy.

A mesh that changed since it was measured or last seen waits for a look ahead that sees the same triangles, and each version of its triangles is built once. So a mesh that changes each frame is never copied, and a build that memory refused is not tried again until the mesh changes.

A query that meets a mesh first still builds its tree in the frame, so every answer stays exact. A mesh of more triangles than one look ahead copies is never built ahead. The island's largest mesh, of 294,912 triangles, is one, and the route's clearance ray never meets it. Lists that memory cannot grow start nothing.

Five tests cover the look ahead. The first checks that a ray away from the mesh starts no build, that the worker's tree equals a query's tree, and that the next ray that meets the mesh builds none. The second changes the mesh while the worker builds, and checks that the sync does not take the tree. The third changes the mesh before each ray, and checks that no look ahead starts. The fourth looks ahead at two meshes of different sizes, in both orders, and checks that the copies then hold the room of the larger look alone. The fifth, in the renderer, checks that a copy gives every triangle as the mesh does, to the bit, for a mesh split over several pages behind another mesh, copied after that mesh, in both packings and with packed positions.

Rejected: building one large tree on all the job workers in the frame. The parallel build splits its upper levels on one thread, so a tree of 80,000 triangles would still take about half as long, past a frame.

How the data was produced: a timing probe in the core's query entry point, on the island route at 320 MB in Chrome on the M3 Max, and the same route on main at bbc067294. The copy times come from a native program that copies a sphere of 262,144 triangles held in the renderer's paged storage.

### The static tree holds its own nodes

The static tree's SAH build splits the upper levels on one thread and hands the smaller parts to the job workers. A part's node count is known only after its splits. Room for any split takes one node per item, 112 bytes each. For the island's 155,000 static objects that was 17 MB, most of it empty.

The workers therefore split each part twice. The first split works on a copy of the part's boxes and ids, and counts its nodes. The second split fills exactly that many slots, after the parts before it.

Each split depends only on its input, so the second split makes the nodes that the first counted. The tree is the same for any number of threads. Indexing past a part's slots fails in every build, never only in debug builds.

Leaves hold up to four items, and a query tests each item's own box before it reaches the item. So it finds exactly the items that leaves of one would give. The tree then holds about a tenth of a node per item. For the island that is 6 MB less than leaves of one, and its queries are no slower.

A list that must grow drops its old buffer first when its old entries do not matter. So a sync that lists one more object never holds two copies of the tree's lists at once. The island's camera route adds one more static object at 61 seconds. A list that kept its old buffer would then move the whole node room and pass the cap.

### A large static tree builds on a job worker

A SAH build of the island's 155,000 static objects takes 23 to 25 ms on seven job workers, and 85 ms on one thread. In the frame of the first query, that is a stalled frame. So a sync that lists more than 16,384 static items (`SAH_ON_FRAME_ITEMS`) builds a Morton tree in the frame, in 3 to 4 ms. When the page has job workers, it then queues a SAH build on one.

The job builds from its own copy of the items' boxes, grouped by cell. A later sync takes the job's tree when the job is done and the listing is still the same. It swaps in the nodes, and refits them only when a box changed after the copy.

A new listing makes the job's tree unused, and the sync queues a new job. A sync never waits for a job. The job passes between the threads with no lock: the worker sets a flag once it is done, and the sync takes the job only after it reads the flag. So the sketch thread can never block on the worker (hard rule 5).

Both trees hold the same items, so a query gives the same hits from either. A tree's shape sets the order in which a walk reaches hits at the same distance. So every closest-hit query reports the one on the item with the lowest id, as `raycast_all` orders such hits. The hit then never depends on whether the job has finished. The Morton tree's leaves also hold up to four items. Its build first counts each part's nodes from the Morton codes, on the job workers, and then takes exactly that many slots. The sort's working space goes before that, so the Morton tree holds little more than the SAH tree.

A test checks that rays find the same hits as brute force before and after a job's tree is taken, the hit object as well as the distance. Half its rows stand two to a place, so many rays hit two rows at the same distance. It also checks that the taken tree is the one that a SAH build in the frame makes, node for node. The memory test counts the job's copy too. For 90,000 objects, the first sync and the job peak at 11.0 MB, against a budget of 12.6 MB.

Natively, for the island's item count, the first sync took 22 ms before and takes 6.2 ms now. The first ray after it takes no build.

### Small changes refit the static tree

A listing costs the whole scene, about 2 ms for the island, and a rebuild of the static tree after it. The island's camera route destroys an object about once a second, moves static objects to other cells, and changes its batches' active counts. Each of these listed the scene again before. Now each refits the static tree, which keeps its shape.

- A source that goes keeps its item with an empty box until the next listing. No query meets it, and a new source that takes its slot joins the moving tree, so no source is found twice.
- A static object that moves to another cell leaves its static item with an empty box and joins the moving tree. That tree holds up to 512 items that came after the listing, new sources included, and more of them list the scene again.
- A static batch's active count, when it falls or rises no higher than at the listing, gives the rows past it empty boxes.

A test checks each of these. The static tree keeps its item count through eight frames of changes, and every ray finds the hits that brute force finds. Natively, a sync after a new active count took 21 ms before and takes 1.1 to 1.8 ms now.

How the data was produced: the scene query tests, and a scratch timing test of 155,000 static items on seven job workers. Both ran with `cargo test --release` on the M3 Max.

### The views of a direct-draw frame share one visible list

On WebGPU with direct draws, the job workers cull each view on the CPU into a list of visible rows. The views of a frame share one list, sized for the largest view, and each view keeps its own counts per bucket.

A view's record copies every row that it draws into the frame's upload arena before the next view culls. After that, the frame reads only the view's counts. One view culls at a time, because the record step holds the renderer alone.

A list for each view holds room that no frame needs. The island's five views, the camera and the shadow views, would hold 25.7 MB of lists and scratch space from the first frame on. At frame 14,761 of the camera route, the row count passes that room and each list doubles. The first doubling asks for 5.15 MB at a heap end of 322.4 MB, and the heap refuses it.

With one shared list, the island passes its whole route at 320 MB. It has at most 281.4 MB in use, and a heap end of at most 286.0 MB. The list grows once, by 2.57 MB, where lists for each view ask for 15.4 MB in six growths. The mean record time over the route is 6.79 ms.

Two other designs were measured and rejected. Lists that keep their old buffer and grow by a quarter reach a heap end of 333.9 MB, and the same frame fails. Freeing the old list before a growth still moves five lists, and it leaves 20 MB of lists that no frame needs.

### Long buffer writes go up in pieces, joined on the page

The upload arena splits a write longer than its ordinary 256 KiB block into pieces, one per block. So no copy needs a free stretch of the heap longer than one block.

Without the split, the island fails at frame 14,761 without direct draws. A 5.4 MB upload needs a 6.1 MB block of the arena, and the heap has no free stretch that long. With the split, the island uses about 9.5 MB less over its whole route.

The pieces cost the page time in Chrome. Chrome takes a buffer write of 4 MiB or more by a fast route, and a shorter one about ten times as slowly. A probe page with no engine code wrote 120 MB in 3.0 to 3.4 ms in writes of 4 MiB. In writes of 4 MiB less 4 bytes it took 48 to 55 ms, and in pieces of 256 KiB 42 to 49 ms.

On the island's route, the frame after the largest one sends 21.6 MB. With plain pieces, its replay takes 38.8 ms, against 10.0 to 11.1 ms with one write per upload.

So the WebGPU replay can join the pieces again. A run is the writes that follow one another to one buffer, each from the byte where the one before it ended. A joined run of 4 MiB or more is copied into a buffer of the page's own. It goes up in writes of at least 4 MiB, and the last write takes the whole rest of the run.

The copy is the one cost. In Chrome's probe, 120 MB joined took 6.4 to 6.9 ms after a first, cold round of 20 ms. On the route, that next frame takes 10.4 ms joined, against 9.4 and 9.6 ms with one write per upload.

Safari 26.2 and Firefox 162 on the same Mac have no such step, so the copy only adds time there. In Safari, 120 MB took 13.1 to 15.6 ms in pieces and 9.6 to 17.0 ms joined. In Firefox, it took 9.1 and 13.0 ms in pieces, against 18.1 and 37.5 ms joined, in the two rounds before its times rose.

So the replay times both routes on the device, as the upload routes do, and never decides from the browser's name. The first long run goes up joined and the second in pieces. Each later run takes the cheaper route, and one run in 16 takes the other. The clock times that run and the one after it, so both costs stay current.

A timed run that would change the cheaper route is made again first. So one odd run changes nothing. When the speed of one route changes, the choice follows within 18 long runs. A scene that uploads that much in every frame makes them in a third of a second. When both routes change at once, the choice can take some tens of runs. A page with a rare long run can take the slower route for a long time.

A scene can upload that much in every frame, so a run makes no new object. The copy keeps a view of each 64 KiB cell of the memory that it reads, and copies whole cells. Bytes outside the piece are put back or covered by the next one. On a probe page in Chromium, a run of 25 pieces makes about 1,400 bytes of objects with a view for each piece, and under 2 with the kept views.

To check the engine's own frames, run `bun run bench:allocation --gpu webgpu` on a computer with a GPU, without `CI` set. Its S1 uploads that much in every frame.

The backend gives the views and the buffer back when it ends, so the joined writes of an engine that ended hold no memory.

The joining buffer holds a little over 8 MiB, outside the engine's memory and its limit. It exists only from a joined run until two to four seconds pass with none. A timer frees it with the kept views. So a page that loaded its content once and then stops drawing keeps nothing. The worker that draws counts the buffer in its JavaScript heap figure, which `engine.measure` reports.

WebGL2 keeps the pieces. In the same probes, `bufferSubData` took about as long in pieces of 256 KiB as in writes of 5 MiB, in Chrome, Safari and Firefox. Joining would only add the copy.

How the data was produced: the island at 320 MB through `heavy.sh`, in quiet windows, without direct draws. The builds before and after the change ran in turn. The probe page wrote a 120 MB flood and then a 21.6 MB frame from shared memory, with no engine code, three rounds of each piece size. Safari's run shared the GPU with another app, and Firefox's had it to itself.

### Positions of the last update

A query sees the world output of the last transform update. That is the last frame's output in `onUpdate`, and this frame's in `onLateUpdate`. Batch rows update after `onLateUpdate`, so they are a frame older there. The scene counts its transform updates (`SceneStorage::world_version`). So a query after a late update syncs again, and looks at every object stamped in the frame. The call getWorldPosition reads the same output. three.js's raycaster reads `matrixWorld`, which also changes only when the scene updates.

A sketch can raycast in `onLateUpdate` and then move a static object, such as a door. The next frame copies the door's row without a new stamp. A sync that looked only at stamps newer than its last one would never see the move. The static tree would then keep the door where it stood. The sync therefore always looks again at the stamps of the last sync's frame. Only a box or a cell that changed refits the tree. A static object that moved once costs one box comparison more, in one later sync.

### Batches of rays

The call `raycastBatch` splits the rays into chunks of 64 across the job workers. Each chunk writes its own rays' results, and the results are the same as one `raycast` per ray. TypeScript copies the rays into the core's ray array, and copies the results out into the caller's arrays. A copy of 10,000 rays costs microseconds, against milliseconds for the rays themselves.

### Input checks in every build

- Every query checks its input in every build. A number that is not finite throws E1203. A direction of length 0, a point or radius past ±3.4 × 10^38, and a `rays` array of the wrong length throw E1108. The other checks, of `maxDistance`, layers, box corners and output lengths, run in every build too.
- The tree walks never follow an empty child, whatever its box test gives. A query that bypasses the checks is still safe, and so is a stored tree whose empty slots hold damaged boxes.
- The core makes each ray's unit direction with `WorldRay::toward`, which scales a direction too small or too large to square in 64 bits. It returns no ray for a direction of length 0 or a part that is not finite, and such a ray hits nothing. A direction of the usual sizes gives the same bits as a plain division by its length. So the hits of the parity test stay those of three.js.

Without these, bad input aborts the engine in a production build. The core divides a direction by its length, so a direction of length 0, or with NaN in it, becomes NaN on every axis. A NaN ray passes every four-box test, the boxes of empty children too. So does a ray whose origin rounds to infinity in 32 bits, such as 1e39, and a box that reaches infinity. A walk would then take the empty child word, `u32::MAX`, as a node index. The index panics, and the panic aborts the WebAssembly module and the engine with it. A direction such as `[1e-200, 0, 0]` does the same, because its squared length rounds to 0 in 64 bits. A `rays` array whose length is not a multiple of 6 could write past the core's ray array. A radius past the range of 32-bit floats makes the sphere's box NaN, so the query finds nothing. With the checks, the rule on error codes holds in production builds as well. [The cost of the input checks](#the-cost-of-the-input-checks) gives their cost.

### Skinned characters

Queries test a skinned character's mesh in its bind pose, moved by its object's matrix. three.js's `Raycaster` tests the posed vertices of a `SkinnedMesh`. The capsules per bone of [D-27](D-27-bvh.md#skinned-characters) are not built yet, and `api/raycast` and the three.js mapping state the difference. GPU picking draws each character as it is posed.

### Picking

`scene.pick(x, y)` answers which object a pixel shows, as [D-166](D-166-gpu-picking.md) records. The pass draws the camera's opaque objects into an id target after the opaque pass. WebGPU tests the depth for equality. WebGL2 tests for a nearer depth with a small bias. A multisampled id target cannot be copied, so a resolve pass copies the resolved ids into one sample per pixel first.

The picking template draws each object with the camera's view-projection as the shading templates do. Its depth test keeps a pixel only where the two positions agree to the last bit. It therefore moves a vertex with every bit that moves one on that target: `SKIN` on both paths, and `MORPH` on WebGL2. There the vertex shader adds the morph targets' deltas before it skins. WebGPU needs no morph build: its skinning pass moves the vertices already.

A mesh drawn with a custom material that moves its vertices has no picking build. The material's own WGSL cannot join the picking shader: the manifest allows one custom-material template, and the mesh templates hold it. A scene with a source that has no pick build answers with the ray tests this record describes. The picking shader's own comment says so. A manifest test refuses a picking variant that moves fewer bits than the shading templates of the same target do.

## Consequences

- `crates/null3d-core/src/bvh/query.rs` holds `SceneQueries`. `SceneBvh::sync` takes the batch table and each mesh's box, and `SceneBvh::source` names an item's object or row. `SceneStorage` has `world_version`, and `InstanceBatch` has `version`.
- `crates/null3d-render/src/queries.rs` gives the queries each mesh's triangles and each material's faces. `MeshStorage::triangles` reads a mesh's triangles through its parts.
- The WebAssembly entry point adds `queryArrays`, `reserveRays`, `raycast`, `raycastBatch` and `overlap`, and the generated constants add `QUERY_*`.
- `packages/engine/src/scene/queries.ts` holds the calls behind `scene.raycast`, `raycastAny`, `raycastAll`, `raycastBatch`, `overlapSphere` and `overlapBox`, and the types `RaycastHit`, `OverlapHit`, `RaycastOptions`, `QueryOptions` and `RaycastBatchHits`.
- `docs/api/raycast` is experimental. Pointer events on objects (M2-D4, [D-39](D-39-pointer-events.md)), `camera.screenToRay` (M2-D3, [D-31](D-31-frame-cameras.md)) and GPU picking (M2-D6, [D-166](D-166-gpu-picking.md)) are built.
