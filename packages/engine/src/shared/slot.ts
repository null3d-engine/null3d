// The Int32 slots of the control block, by name.
// Each is a plain constant, which the bundler writes into the code as a number; an enum would ship
// as an object with every name, in every thread's file.

/** Frames the sketch worker has published, counting from 1. */
export const FramesPublished = 0;
/** The newest frame the renderer has taken for drawing. */
export const FramesTaken = 1;
/** Nonzero while the engine runs; zero stops every loop. */
export const Running = 2;
/** Nonzero while the engine is paused by the page. */
export const Paused = 3;
/** Incremented each time the page writes a new canvas size. */
export const ResizeSerial = 4;
/** Canvas size in device pixels. */
export const CanvasWidth = 5;
export const CanvasHeight = 6;
/** Input ring: the index of the next event slot the page writes, counting up without wrapping. */
export const InputWrite = 7;
/**
 * The number of the frame the renderer drew last. The page writes it with each input event, so a
 * pointer event names the frame that was on screen when it came.
 */
export const FramePresented = 8;
/** Addresses of the two draw lists in engine memory, by frame parity. They never move. */
export const DrawListAddress0 = 9;
export const DrawListAddress1 = 10;
/** Words recorded into each draw list, by frame parity. */
export const DrawListWords0 = 11;
export const DrawListWords1 = 12;
/**
 * The frame that each parity's draw list records, which a capture reports as the frame its pixels
 * show. The sketch thread records a frame into a parity's list before the thread that draws takes
 * it, so a list can hold a frame other than the one taken last.
 */
export const DrawListFrame0 = 63;
export const DrawListFrame1 = 64;
/**
 * Incremented each time the page resumes the sketch or shows a hidden page again, so the sketch's
 * next step counts no time.
 */
export const Resumes = 13;
/**
 * Incremented by the thread that draws each time it replaces a GPU device that the browser took
 * away. The sketch thread then records a frame that creates every GPU object again.
 */
export const GpuEpoch = 14;
/**
 * The GPU epoch each frame parity's draw list was recorded for. A list from an older epoch names
 * GPU objects that the new device lacks, so the renderer takes that frame without drawing it.
 */
export const FrameEpoch0 = 15;
export const FrameEpoch1 = 16;
/** Nonzero while the user's system asks pages for less motion. */
export const ReducedMotion = 17;
/** Nonzero once the sketch thread has created the job system that the job workers serve. */
export const JobsReady = 18;
/** Input ring: the index of the next event the sketch reads, counting up as `InputWrite` does. */
export const InputRead = 19;
/** The canvas size in CSS pixels, as float bits: read them through `slotFloats`. */
export const CanvasCssWidth = 20;
export const CanvasCssHeight = 21;
/**
 * The display's refresh period in whole microseconds, as the page measures it from its own frame
 * callbacks, or 0 before the first measurement. A worker that draws holds its frames to it.
 */
export const DisplayInterval = 22;
/**
 * The newest id of an image that the thread that draws received for texture uploads, or 0 before
 * the first. The sketch thread sends images in the order of their ids, which step and compare as
 * frame numbers do, so every id up to this one arrived.
 */
export const ImagesArrived = 23;
/**
 * The newest frame whose pipelines are all built, with those of every frame before it, as the
 * thread that draws reports it. It is 0 before the first such frame, and again on each new GPU
 * device, and a frame that only loads never ends that 0 before a frame has drawn. The frame
 * builder reads it to draw again what a frame drew while a pipeline still built, as a cached shadow
 * map, whose skipped draws drew nothing.
 */
export const PipelinesBuilt = 24;
/**
 * Device pixels per CSS pixel that the engine draws with, as float bits: the display's ratio,
 * capped by the `maxPixelRatio` quality setting, and lower on a canvas too large for the GPU.
 */
export const PixelRatio = 25;
/**
 * The first frame from which the scene's pipelines and targets may all be new: a quality preset
 * change, a change of effects, or a setup frame, as a swap's or a warm-up's. From that frame on,
 * the thread that draws holds each frame until its pipelines are built, as it does the first
 * frame, and the previous frame stays on screen meanwhile.
 */
export const PipelineHold = 26;
/**
 * The render scale of the newest frame that the sketch thread recorded, in thousandths of the
 * canvas's size, for the page's stats overlay.
 */
export const RenderScale = 27;
/**
 * The addresses in engine memory of the job system's wake word and of its stop flag, a byte, or 0
 * before the sketch thread has created the job system. The page stops the job workers through
 * them, at once, when the engine stops and when the page leaves.
 */
export const JobsWakeAddress = 28;
export const JobsStopAddress = 29;
/**
 * The job workers inside the job system's loop. A page that leaves waits until none is, because
 * the browser stops each worker as soon as the page has gone.
 */
export const JobsServing = 30;
/**
 * The milliseconds that the thread that draws waits before it replays each frame's list, from the
 * ?replay-delay= test switch, or 0. The sketch thread then steps the next frame before the replay
 * reads the engine memory that the list points at.
 */
export const ReplayDelayMs = 32;
/**
 * In hold mode, the first frame that the thread that draws draws, up to the frame published. The
 * sketch thread records the held frame twice when a feature draws with what the frame before it
 * drew, as screen-space reflections read the frame before's color and a reflection probe that
 * captures in one frame lights surfaces from then on, so the held frame has it.
 */
export const HeldFrom = 35;
/**
 * The address in engine memory of the job system's yield word, or 0 before the sketch thread has
 * created the job system. While the browser measures the page's memory, the page adds one to it,
 * so idle job workers let their threads run the measurement instead of blocking.
 */
export const JobsYieldAddress = 36;
/**
 * Nonzero while the thread that draws must take a frame without drawing it, by frame parity: a still
 * view that has accumulated enough frames rests until the scene changes. The thread that draws
 * takes the frame anyway, so the sketch keeps stepping and can see the change that ends the rest.
 */
export const FrameRest0 = 33;
export const FrameRest1 = 34;
/**
 * The frame that the thread that draws takes without drawing it, by frame parity, or 0: the sketch
 * thread records such a frame while the setup's textures still upload, so their texels reach the GPU
 * at the upload budget's pace rather than once per drawn frame. Every resource command of the frame
 * still runs; only its draws, dispatches and bundles do not.
 */
export const LoadFrame0 = 65;
export const LoadFrame1 = 66;
/**
 * The places of the material table that materials hold, and of those the places that destroyed
 * materials still hold, as the sketch thread found them after its newest frame. The page reports
 * them in `engine.measure`'s figures.
 */
export const MaterialsTaken = 67;
export const MaterialsWaiting = 68;
/**
 * Nonzero while the thread that draws builds a pipeline, a parked one whose shader file has not
 * arrived included. The page's live loading state reads it for a tool that follows a page's loads.
 */
export const PipelinesBuilding = 69;
/**
 * The pipelines that the thread that draws started to build since the engine started, counting up.
 * It covers a build that starts and ends between two reads, which a page's live loading state
 * reports to a tool that waits for the page's pipelines to settle.
 */
export const PipelinesStarted = 70;
/**
 * The pipelines that the thread that draws is building now, parked ones whose shader file has not
 * arrived included. With the count of those that started, the page reports how many of the
 * pipelines that started are built.
 */
export const PipelinesPending = 31;
/**
 * Nonzero where the page turns the still-camera accumulation off, such as in hold mode, a replay
 * and the image tests: a still view then draws every frame as it moves.
 */
export const StillOff = 57;
/**
 * Nonzero where a development build's page asks for the clouds' reference march, which the sketch
 * thread hands to the engine core.
 */
export const CloudReference = 71;
/**
 * The ranges of cluster-tree patches that the camera view drew in the frame the sketch recorded
 * last, 0 where it drew the trees' whole levels, or a negative value where the GPU path picks the
 * patches itself. The sketch thread writes it, for a page that reports which path a frame took.
 */
export const ClusterPatches = 58;
/** The frame that `ClusterPatches` belongs to. The sketch thread writes it with the count. */
export const ClusterPatchFrame = 59;
/**
 * The frame that the sketch held or replayed, as the page reports it: the frames that ran the
 * session's steps. A held run records one more frame after it when a pass reads the frame before or
 * a copied picture shows from it, and the thread that draws draws that one too, but it is no step
 * of the session, so the reported number stays the held frame's.
 */
export const HeldFrame = 60;
/**
 * Each read of GPU occlusion culling's counts: the thread that draws adds one once the counts are in
 * engine memory. The core takes them by the frame that they name, so nothing reads this slot.
 */
export const OcclusionRead = 61;
/**
 * 1 in a development build when the page started the engine with `input: false`, so the sketch's
 * thread can say, once for each kind, that the sketch relies on input that nothing writes. A
 * production build neither writes nor reads it.
 */
export const InputOff = 62;
/**
 * The programs that may still be compiling in the background on WebGL2, as the thread that draws
 * found them at its last frame, for the development probe of the two-step pass.
 */
export const WebglCompiling = 41;
/**
 * Nonzero when the WebGL2 context that the engine draws with compiles its programs in the
 * background with `KHR_parallel_shader_compile`. The calibration of a first run builds the heavier
 * presets' programs ahead only then, and the development probe of the two-step pass reads it.
 */
export const WebglParallel = 42;
/**
 * The two-step pass's answers for the last recorded frame, for the development probe: whether the
 * frame wanted the pass, declared it, had its second step built and drew it, and its render scale in
 * thousandths. The thread that runs the sketch writes them while the probe is on.
 */
export const TwoStepWanted = 43;
export const TwoStepDeclared = 44;
export const TwoStepBuilt = 45;
export const TwoStepRuns = 46;
export const TwoStepScale = 47;
/**
 * Each read of GPU picking's ring: the thread that draws adds one once the read's bytes are in
 * engine memory. The sketch takes a read's answer when its slot is not 0.
 */
/**
 * The generation of the newest plan's texture list, as the sketch thread recorded it. A capture
 * replays a list long after its frame was recorded, so it draws only a list of the generation that
 * the frame drawn last has, or of this one before any frame has drawn: an older list names textures
 * that a frame drawn since replaced. The frame loop draws its frames in the order they were
 * recorded, and each list carries the textures that it makes and releases, so a later plan does not
 * make an earlier frame unsafe.
 */
export const PlanEpoch = 48;
/** The plan generation each frame parity's draw list was recorded under. */
export const FramePlan0 = 49;
export const FramePlan1 = 50;
/**
 * Each capture of a sky map's light: the thread that draws adds one once the coefficients of the
 * map's light are in engine memory at the address that the core gave the capture. The core takes
 * them by comparing the words that landed with the ones before, so nothing reads this slot.
 */
export const SkyLight = 51;
/**
 * The frames that the thread that draws took and drew none of, because each was recorded for a GPU
 * device that the browser took away. A skipped list never draws again, so the work that only it
 * records, such as a probe's capture, is lost. A page reports the count around a change, so a lost
 * result names a skip as its cause.
 */
export const FramesSkipped = 56;
export const PickRead0 = 37;
export const PickRead1 = 38;
export const PickRead2 = 39;
export const PickRead3 = 40;
/**
 * Each read of a compute pass's region: the thread that draws adds one once the read's bytes are
 * in engine memory. The sketch takes a read's answer when its slot is not 0.
 */
export const PassRead0 = 52;
export const PassRead1 = 53;
export const PassRead2 = 54;
export const PassRead3 = 55;
/**
 * The templates of joined shaders of custom effects, groups' and folds', whose pipelines failed to
 * build, as the thread that draws reports them, or 0 for a free place. Shaders of one file fail in
 * the same step, so each has a place of its own. The sketch thread takes every template in the step
 * that sees the frame's pipelines as built, and from then on those effects draw one pass each.
 */
export const JoinFailed0 = 72;
export const JoinFailed1 = 73;
export const JoinFailed2 = 74;
export const JoinFailed3 = 75;
export const JoinFailed4 = 76;
export const JoinFailed5 = 77;
export const JoinFailed6 = 78;
export const JoinFailed7 = 79;
/** Nonzero while the page is hidden, as another tab or another app covers it. */
export const Hidden = 80;
/**
 * The quality level that the new GPU device of the latest epoch starts at: 0 for the one before the
 * loss, 1 for the lowest level, from which the governor may raise it, and 2 for the lowest level for
 * good. The thread that draws writes it before it adds the epoch.
 */
export const LossLevel = 81;
/**
 * When the governor raised the level that a loss had lowered, in ms of the wall clock as `wallMs`
 * gives them, or 0 while it has not.
 */
export const LevelRaisedAt = 82;
/**
 * The anti-aliasing mode that the newest recorded frame draws with, as an `ANTIALIAS_` code of the
 * core. It can differ from the setting, as where a device keeps multisampled targets in memory.
 */
export const Antialias = 83;
/** Nonzero while the lowest quality tier applies to the newest recorded frame. */
export const LowestTier = 84;
/**
 * The count of the page's readings of the display's rate, each from a block of its own frame
 * callbacks, whether or not the reading changed the display's period. A reader that waits for two
 * more readings knows that the period then comes from callbacks after it began to wait.
 */
export const DisplayReadings = 85;
/**
 * The frames that stalled while the presets' pipelines built ahead, as WebKit's builds hold the
 * frames back, and the stall that the probe before the first frame found (`StallProbe`): the thread
 * that draws counts them, and the page sets 1 at the start where its note counted enough stalls for
 * this sketch. While nonzero, the frames of the other presets build nothing ahead and only count the
 * pipelines that each would build (`PipelinesHeldAhead`), and each preset's pipelines build at its
 * switch, behind the frame that stays on the screen.
 */
export const BuildsAheadStall = 86;
/** 1 while the calibration builds the other presets' pipelines ahead, 2 once a pass of them ended. */
export const BuildingAhead = 87;
/**
 * The probe of the builds' stalls before the first frame: 1 where the sketch may build presets
 * ahead, so the thread that draws times work that asks the GPU for nothing while the first frame
 * waits for its pipelines; 2 once such work reported late, a stall that nothing showed, or once a
 * frame stalled past the probe's line while the presets built ahead. The page then stores its note
 * of stalls at once.
 */
export const StallProbe = 88;
/**
 * The longest wait of the probe's work beyond the thread's own work in that time, in whole ms
 * rounded up, so a probe that ran reads at least 1. 0 while no probe ran.
 */
export const StallProbeMs = 89;
/**
 * The frame that builds other presets' pipelines ahead, by frame parity, or 0: a load-only frame
 * that the sketch thread records for the builds ahead, which a held frame does not wait for. The
 * load-only frames that pace the setup's texture uploads carry no such mark.
 */
export const BuildAheadFrame0 = 90;
export const BuildAheadFrame1 = 91;
/**
 * The pipelines that the last frame building another preset ahead under a stall's hold
 * (`BuildsAheadStall`) creates or draws with that are not built, whichever frame first asked for
 * each: what the switch to its preset builds.
 */
export const PipelinesHeldAhead = 92;
/**
 * The pipelines that the thread that draws compiles now, from the start of each build to its end
 * or failure, or 0 once none has ended for a stuck build's time (`STUCK_BUILD_MS`). Unlike
 * `PipelinesPending`, it leaves out the pipelines that wait for their shader file or a hold, so a
 * file that never arrives keeps no measurement waiting, and so does a compile that never ends.
 */
export const PipelinesCompiling = 93;
/**
 * 1 while a live start holds back its first sight: until nothing has been shown, where builds stall
 * the frames (`BuildsAheadStall`), the thread that draws takes each frame as a load-only one, so the
 * pipelines that the scene's loads add build behind the page's loading screen and none after the
 * first frame shows. The sketch thread sets it at the start, and clears it once the work that the
 * sketch named has ended and no load runs or pipeline builds.
 */
export const FirstSightHold = 94;
/**
 * A bit for each preset, by index, with a pipeline that still builds among those that the
 * preset's frames building ahead, outside a stall's hold, created or drew with: the thread that
 * draws sets it as it prepares each frame. A preset's builds ahead have ended once the thread that
 * draws took its last such frame and its bit is clear.
 */
export const AheadWaiting = 95;
/** The index of the preset whose pipelines the frame in `BuildAheadFrame0` builds ahead. */
export const BuildAheadPreset0 = 96;
export const BuildAheadPreset1 = 97;
/**
 * The newest frame whose own pipelines are built, as the thread that draws reports it, which
 * `scene.warmUp` waits for. Until the first frame is on screen, it counts only the pipelines that
 * the frames draw with, so a setup's warm-up waits for what the first frame draws, and not for the
 * pipelines that build behind it. After that it follows `PipelinesBuilt`. It is 0 before the first
 * such frame, and again on each new GPU device.
 */
export const FramePipelinesBuilt = 98;
/**
 * The number of the error that stopped the newest frame before it recorded a list, such as 1109, or
 * 0 while the newest frame recorded one.
 */
export const FrameStopped = 99;
/**
 * The ids of render pipelines that can never be built, as their shader file did not load, as the
 * thread that draws reports them, or 0 for a free place. The sketch thread takes each in the step
 * that sees the frame's pipelines as built, and the core then draws those objects another way.
 */
export const PipelineLost0 = 100;
export const PipelineLost1 = 101;
export const PipelineLost2 = 102;
export const PipelineLost3 = 103;
export const PipelineLost4 = 104;
export const PipelineLost5 = 105;
export const PipelineLost6 = 106;
export const PipelineLost7 = 107;
/** How many more such pipelines the thread that draws holds, which found no free place. */
export const PipelinesLostWaiting = 108;
/**
 * The pipelines whose new version has taken over from the old one, as a lit one's does when the
 * soft edges of the sun's shadow arrive. The thread that draws counts them on its GPU device. A
 * change starts the accumulation of a still view again, because the same draw list now draws another
 * picture.
 */
export const PipelinesReplaced = 109;
/**
 * How the browser builds WebGPU pipelines, as the order of their ends showed the thread that draws:
 * 0 while nothing showed it, 1 for one after another, 2 for side by side. The page sets 1 at the
 * start where an earlier start found it.
 */
export const BuildOrder = 110;
/**
 * Nonzero while the ?digest= test switch asks the thread that draws for the digests of the lists it
 * replays, which a capture returns with its pixels: `DIGEST_ON`, or `DIGEST_FAULT`, which first
 * changes one byte of the first drawn frame's first buffer upload.
 */
export const DigestLists = 111;
/**
 * Raised by one each time a count of the bounce light's measure is in engine memory, so the sketch
 * thread takes it (D-499).
 */
export const BounceMeasure = 112;
/**
 * Nonzero while hold mode's held frames may take a second round: the sketch thread waits for the
 * bounce light's measure of the first round's frames, and may publish frames that draw with MSAA
 * instead. The thread that draws keeps drawing what is published until it is zero.
 */
export const HeldRound = 113;
/**
 * Nonzero while the canvas may still move between its anti-aliasing modes for the scene as it
 * stands: the bounce light's verdict has no answer yet for the lighting, the scene and the view of
 * the newest recorded frame, so a measure, which draws with FXAA, is due or runs.
 */
export const AntialiasOpen = 114;
/**
 * The frame that a frame's list counts as drawn with every pipeline built, by frame parity, as the
 * frame builder read `PipelinesBuilt` for it, or 0 where the list counts every pipeline as built.
 * The thread that draws lets only a frame with a nonzero count draw before its own builds end.
 */
export const FrameBuilt0 = 115;
export const FrameBuilt1 = 116;
/**
 * Nonzero under the ?bounce-counts=on test switch of a development build: a held frame whose
 * bounce light the verdict measures in HDR color also counts the 8-bit path's estimate of it.
 */
export const BounceCounts = 117;
/**
 * Under that switch, the held frame's counts, each one more than the texels counted, or 0 while
 * none came: HDR color's measure and the 8-bit path's estimate, and the texels that each read.
 */
export const BounceHdrCount = 118;
export const BounceEstimateCount = 119;
export const BounceCountTexels = 120;
/**
 * The `upscale` word of the page's address, a trial, or 0 without it: the canvas's size over the
 * drawn picture's, each way, in thousandths, with the word's settings in the bits above them.
 */
export const Upscale = 121;
