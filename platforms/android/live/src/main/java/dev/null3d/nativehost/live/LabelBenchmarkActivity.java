package dev.null3d.nativehost.live;

import android.app.Activity;
import android.os.Bundle;
import android.os.Debug;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.widget.FrameLayout;

import dev.null3d.nativehost.LabelBenchmarkAccess;
import dev.null3d.nativehost.LabelSnapshot;
import dev.null3d.nativehost.NativeHost;
import dev.null3d.nativehost.Null3dSceneView;
import dev.null3d.nativehost.StrictJson;

import java.io.BufferedReader;
import java.io.FileReader;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * Measures the native label pipeline on a device through the production host UI bridge, label
 * presenter, JNI label copy and Android parse/apply paths. Logs JSON measurement lines with tag
 * Null3DLabelBench and finishes with NULL3D_LABEL_BENCH_OK or NULL3D_LABEL_BENCH_FAIL.
 */
public final class LabelBenchmarkActivity extends Activity {
    private static final String TAG = "Null3DLabelBench";
    private static final String RESULT_PREFIX = "NULL3D_LABEL_BENCH_JSON ";
    private static final long TIMEOUT_MS = 180_000;
    private static final int SCENE_WIDTH = 900;
    private static final int SCENE_HEIGHT = 800;
    private static final int[] COUNTS = {0, 1, 100, 256, 1024};
    private static final int PRODUCTION_FRAMES = 20;
    private static final int COALESCE_FRAMES = 32;
    private static final int JAVA_COALESCE_FRAMES = 8;
    private static final long FRAME_WAIT_MS = 150;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<View> views = new ArrayList<>();
    private final List<Null3dSceneView.LabelBinding> bindings = new ArrayList<>();
    private Null3dSceneView scene;
    private NativeHost host;
    private ViewTreeObserver.OnGlobalLayoutListener layoutListener;
    private boolean finished;
    private int activeIndex;
    private int currentCount;
    private boolean currentDepth;
    private int layoutWaitRetries;
    private int frameSteps;
    private int allocCalibrationDelta;
    private boolean allocCountingAvailable;
    private volatile int blackhole;
    private long layoutCount;
    private long layoutBaseForDepth;
    private float[] depthRanksBefore;
    private byte[] templateBytes;
    private Runnable templateWait;
    private long templateRequestId;
    private int templateToken;
    private int templateEpoch;
    private int templateFrame;
    private int templateRecords;
    private int lastJavaCoalesceFrame;
    private long javaCoalesceStartNs;
    private long javaCoalesceEndNs;
    private final LabelSnapshot.Reader templateReader = new LabelSnapshot.Reader();
    private final LabelSnapshot.Reader parseReader = new LabelSnapshot.Reader();
    private final LabelSnapshot.Reader applyReader = new LabelSnapshot.Reader();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        scene = new Null3dSceneView(this);
        setContentView(scene, new ViewGroup.LayoutParams(SCENE_WIDTH, SCENE_HEIGHT));
        scene.setMessageListener(this::onSceneMessage);
        main.postDelayed(
                () -> {
                    if (!finished) fail("the benchmark did not finish in time");
                },
                TIMEOUT_MS);
        new Thread(
                        () -> {
                            try {
                                final NativeHost created = new NativeHost(getAssets());
                                main.post(
                                        () ->
                                                run(
                                                        () -> {
                                                            host = created;
                                                            blackhole += created.hashCode();
                                                            scene.bindHost(created);
                                                            calibrateAllocationCounter();
                                                            main.postDelayed(
                                                                    () -> run(this::startSketch),
                                                                    300);
                                                        }));
                            } catch (Throwable failure) {
                                fail("host create: " + Log.getStackTraceString(failure));
                            }
                        },
                        "label-bench-host")
                .start();
    }

    @Override
    protected void onDestroy() {
        if (layoutListener != null && scene != null) {
            try {
                scene.getViewTreeObserver().removeOnGlobalLayoutListener(layoutListener);
            } catch (RuntimeException ignored) {
            }
            layoutListener = null;
        }
        if (scene != null) scene.unbindHost();
        final NativeHost current = host;
        host = null;
        if (current != null) new Thread(current::close, "label-bench-close").start();
        super.onDestroy();
    }

    private void startSketch() {
        installPresenterHook();
        final Null3dSceneView.StartOptions options = new Null3dSceneView.StartOptions();
        options.entry = "sketch.js";
        options.startScript = "label-probe-entry.js";
        options.preset = "";
        options.input = false;
        scene.start(
                options,
                new Null3dSceneView.StartCallback() {
                    @Override
                    public void onReady() {
                        main.postDelayed(() -> run(LabelBenchmarkActivity.this::beginBenchmark), 100);
                    }

                    @Override
                    public void onError(String message) {
                        fail("start error: " + message);
                    }
                });
    }

    private void installPresenterHook() {
        runJs(
                "globalThis.__null3dLabelProbeKit = null;\n"
                        + "globalThis.__null3dLabelHostProbe = (kit) => {\n"
                        + "  globalThis.__null3dLabelProbeKit = kit;\n"
                        + "};\n",
                "label-bench-setup.js");
    }

    private void beginBenchmark() {
        try {
            final String error = host.runAssetScript("label-bench.js");
            check(error == null, "benchmark script failed: " + error);
            layoutListener = () -> layoutCount++;
            scene.getViewTreeObserver().addOnGlobalLayoutListener(layoutListener);

            main.postDelayed(() -> run(() -> startCount(0)), 100);
        } catch (Throwable failure) {
            fail("benchmark setup: " + Log.getStackTraceString(failure));
        }
    }

    private void calibrateAllocationCounter() {
        try {
            Debug.startAllocCounting();
            try {
                final int before = Debug.getThreadAllocCount();
                final Object[] probe = new Object[64];
                int sum = 0;
                for (int index = 0; index < probe.length; index++) {
                    probe[index] = new Object();
                    sum += probe[index].hashCode();
                }
                blackhole += sum;
                final int after = Debug.getThreadAllocCount();
                allocCalibrationDelta = after - before;
            } finally {
                Debug.stopAllocCounting();
            }
        } catch (Throwable ignored) {
        }
        allocCountingAvailable = allocCalibrationDelta >= 32;
        logJson(
                "{\"kind\":\"java\",\"scenario\":\"setup\",\"count\":-1,"
                        + "\"phase\":\"calibration\",\"allocCounterDelta\":"
                        + allocCalibrationDelta
                        + ",\"allocCountingAvailable\":"
                        + allocCountingAvailable
                        + "}");
    }

    private int measureAllocDelta(Runnable action) {
        if (!allocCountingAvailable) return -1;
        Debug.startAllocCounting();
        try {
            final int before = Debug.getThreadAllocCount();
            action.run();
            return Debug.getThreadAllocCount() - before;
        } finally {
            try {
                Debug.stopAllocCounting();
            } catch (RuntimeException ignored) {
            }
        }
    }

    private void startCount(int index) {
        if (index >= COUNTS.length) {
            startDepthScenario();
            return;
        }
        activeIndex = index;
        currentCount = COUNTS[index];
        currentDepth = false;
        runJs("__labelBench.configure(" + currentCount + ", false)", "bench-configure");
        if (currentCount == 0) {
            main.postDelayed(() -> run(this::prepareScenario), 50);
            return;
        }
        makeViews(currentCount);
        runJs("__labelBench.resetBindStats()", "bench-reset-bind");
        final List<Null3dSceneView.LabelBinding> created = new ArrayList<>(currentCount);
        final long start = System.nanoTime();
        for (int i = 0; i < currentCount; i++) {
            final Null3dSceneView.LabelBinding binding =
                    scene.bindLabel(labelId(i), views.get(i));
            check(binding != null, "bind " + i + " failed");
            created.add(binding);
        }
        final long loopEnd = System.nanoTime();
        waitForScript(
                "if (__labelBench.bindingAppliedCount() < "
                        + currentCount
                        + ") throw new Error('PENDING');",
                5000,
                "bindings applied");
        final long end = System.nanoTime();
        bindings.clear();
        bindings.addAll(created);
        runJs("__labelBench.logBinding(" + currentCount + ", 'bind')", "bench-bind-js");
        logBindingJava("bind", (loopEnd - start) / 1e6, (end - start) / 1e6);
        main.postDelayed(() -> run(this::afterBindingsLaidOut), FRAME_WAIT_MS);
    }

    private void makeViews(int count) {
        views.clear();
        for (int i = 0; i < count; i++) {
            final View view = new View(this);
            view.setLayoutParams(new FrameLayout.LayoutParams(40, 20));
            views.add(view);
        }
    }

    private void afterBindingsLaidOut() {
        if (currentCount > 0 && views.get(0).getWidth() <= 0) {
            if (++layoutWaitRetries > 20) {
                throw new IllegalStateException("bound label views did not lay out");
            }
            main.postDelayed(() -> run(this::afterBindingsLaidOut), 100);
            return;
        }
        layoutWaitRetries = 0;
        runRebind();
    }

    private void runRebind() {
        final List<View> replacementViews = new ArrayList<>(currentCount);
        final List<Null3dSceneView.LabelBinding> replacementBindings =
                new ArrayList<>(currentCount);
        for (int i = 0; i < currentCount; i++) {
            final View view = new View(this);
            view.setLayoutParams(new FrameLayout.LayoutParams(40, 20));
            replacementViews.add(view);
        }
        runJs("__labelBench.resetBindStats()", "bench-reset-rebind");
        final long start = System.nanoTime();
        for (int i = 0; i < currentCount; i++) {
            final Null3dSceneView.LabelBinding binding =
                    scene.bindLabel(labelId(i), replacementViews.get(i));
            check(binding != null, "rebind " + i + " failed");
            replacementBindings.add(binding);
        }
        final long loopEnd = System.nanoTime();
        waitForScript(
                "if (__labelBench.bindingAppliedCount() < "
                        + currentCount
                        + ") throw new Error('PENDING');",
                5000,
                "rebindings applied");
        final long end = System.nanoTime();
        views.clear();
        views.addAll(replacementViews);
        bindings.clear();
        bindings.addAll(replacementBindings);
        runJs("__labelBench.logBinding(" + currentCount + ", 'rebind')", "bench-rebind-js");
        logBindingJava("rebind", (loopEnd - start) / 1e6, (end - start) / 1e6);
        main.postDelayed(() -> run(this::afterRebindLaidOut), FRAME_WAIT_MS);
    }

    private void afterRebindLaidOut() {
        if (views.get(0).getWidth() <= 0) {
            if (++layoutWaitRetries > 20) {
                throw new IllegalStateException("rebound label views did not lay out");
            }
            main.postDelayed(() -> run(this::afterRebindLaidOut), 100);
            return;
        }
        layoutWaitRetries = 0;
        prepareScenario();
    }

    private void prepareScenario() {
        if (currentCount == 0) {
            measureUnchanged();
            return;
        }
        runJs("__labelBench.frameRunStart()", "bench-initial-start");
        runJs("__labelBench.stepFrame(false)", "bench-initial-frame");
        main.postDelayed(() -> run(this::measureUnchanged), FRAME_WAIT_MS);
    }

    private void measureUnchanged() {
        final int iterations =
                currentCount >= 1024 ? 20_000 : (currentCount >= 256 ? 5000 : 3000);
        final String script = "__labelBench.unchanged(" + iterations + ")";
        final long pssBefore = readPssKb();
        final long rssBefore = readRssKb();
        final long nativeHeapBefore = Debug.getNativeHeapAllocatedSize();
        final long gcBefore = runtimeStatLong("art.gc.gc-count");
        NativeHost.setLabelFrameTimingEnabled(true);
        NativeHost.resetLabelFrameTiming();
        runJs(script, "bench-unchanged.js");
        final long[] timing = NativeHost.labelFrameTiming();
        NativeHost.setLabelFrameTimingEnabled(false);
        final long pssAfter = readPssKb();
        final long rssAfter = readRssKb();
        final long nativeHeapAfter = Debug.getNativeHeapAllocatedSize();
        final long gcAfter = runtimeStatLong("art.gc.gc-count");
        final String quietScript = "__labelBench.unchangedQuiet(" + iterations + ")";
        runJs("__labelBench.unchangedQuiet(1)", "bench-unchanged-alloc-warm.js");
        final int threadAllocDelta =
                measureAllocDelta(() -> runJs(quietScript, "bench-unchanged-alloc.js"));
        logJson(
                "{\"kind\":\"java\",\"scenario\":\""
                        + scenario()
                        + "\",\"count\":"
                        + currentCount
                        + ",\"phase\":\"unchanged\",\"iterations\":"
                        + iterations
                        + ",\"jniDeliveries\":"
                        + timing[0]
                        + ",\"threadAllocDelta\":"
                        + threadAllocDelta
                        + ",\"threadAllocPerFrame\":"
                        + num(threadAllocDelta < 0 ? -1 : threadAllocDelta / (double) iterations)
                        + ",\"allocCounterAvailable\":"
                        + allocCountingAvailable
                        + ",\"pssBeforeKb\":"
                        + pssBefore
                        + ",\"pssAfterKb\":"
                        + pssAfter
                        + ",\"rssBeforeKb\":"
                        + rssBefore
                        + ",\"rssAfterKb\":"
                        + rssAfter
                        + ",\"nativeHeapBeforeBytes\":"
                        + nativeHeapBefore
                        + ",\"nativeHeapAfterBytes\":"
                        + nativeHeapAfter
                        + ",\"gcCountDelta\":"
                        + (gcAfter < 0 || gcBefore < 0 ? -1 : gcAfter - gcBefore)
                        + "}");
        main.postDelayed(() -> run(this::runPresenterMicro), 50);
    }

    private void runPresenterMicro() {
        final int iterations =
                currentCount >= 256 ? 500 : (currentCount >= 100 ? 1500 : 4000);
        runJs("__labelBench.presenterNoop(" + iterations + ")", "bench-presenter");
        if (currentCount == 0) {
            requestTemplate(false);
            return;
        }
        runChangedFrames();
    }

    private void runChangedFrames() {
        frameSteps = 0;
        runJs("__labelBench.frameRunStart()", "bench-changed-start");
        NativeHost.setLabelFrameTimingEnabled(true);
        NativeHost.resetLabelFrameTiming();
        stepChangedFrame();
    }

    private void stepChangedFrame() {
        runJs("__labelBench.stepFrame(" + currentDepth + ")", "bench-changed-step");
        frameSteps++;
        main.postDelayed(
                () ->
                        run(
                                () -> {
                                    if (frameSteps < PRODUCTION_FRAMES) stepChangedFrame();
                                    else finishChangedFrames();
                                }),
                FRAME_WAIT_MS);
    }

    private void finishChangedFrames() {
        final long[] timing = takeTiming();
        check(
                timing[0] == PRODUCTION_FRAMES,
                "changed frames delivered " + timing[0] + " of " + PRODUCTION_FRAMES);
        runJs("__labelBench.logFrameRun('changed')", "bench-changed-js");
        logJni("changed", timing);
        NativeHost.setLabelFrameTimingEnabled(true);
        NativeHost.resetLabelFrameTiming();
        runJs("__labelBench.coalesce(" + COALESCE_FRAMES + ", false)", "bench-coalesce");
        main.postDelayed(() -> run(this::finishHostCoalesce), FRAME_WAIT_MS);
    }

    private void finishHostCoalesce() {
        final long[] timing = takeTiming();
        check(timing[0] == 1, "coalesced frames delivered " + timing[0] + " times");
        logJni("coalesce", timing);
        requestTemplate(false);
    }

    private void requestTemplate(boolean depth) {
        final long id = ++templateRequestId;
        templateBytes = null;
        templateWait = () -> onTemplate(depth);
        runJs(
                "__labelBench.requestTemplate(" + currentCount + ", " + depth + ")",
                "bench-template-request");
        main.postDelayed(
                () -> {
                    if (!finished && templateRequestId == id && templateWait != null) {
                        fail("the benchmark template message did not arrive");
                    }
                },
                10_000);
    }

    private void onTemplate(boolean depth) {
        templateReader.parse(templateBytes);
        check(
                templateReader.recordCount == currentCount,
                "template record count " + templateReader.recordCount + " != " + currentCount);
        templateToken = templateReader.viewToken;
        templateEpoch = templateReader.bindingEpoch;
        templateFrame = templateReader.presentedFrame;
        templateRecords = templateReader.recordCount;
        final int validateIterations = currentCount >= 256 ? 500 : 2000;
        runJs("__labelBench.validateBatch(" + validateIterations + ")", "bench-validate");
        NativeHost.setLabelFrameTimingEnabled(true);
        NativeHost.resetLabelFrameTiming();
        final int hostSendIterations = currentCount >= 256 ? 500 : 2000;
        runJs("__labelBench.hostSendBatch(" + hostSendIterations + ")", "bench-host-send");
        main.postDelayed(() -> run(() -> finishHostSend(depth)), 200);
    }

    private void finishHostSend(boolean depth) {
        final long[] timing = takeTiming();
        check(timing[0] == 1, "host send delivered " + timing[0] + " times");
        logJni("hostSend", timing);
        runJs("__labelBench.captureDropBaseline()", "bench-drop-baseline");
        startJavaCoalesce(depth);
    }

    private void startJavaCoalesce(boolean depth) {
        final int firstFrame = templateFrame + 1000;
        final byte[] bytes = templateBytes.clone();
        lastJavaCoalesceFrame = firstFrame + JAVA_COALESCE_FRAMES - 1;
        javaCoalesceStartNs = System.nanoTime();
        for (int i = 0; i < JAVA_COALESCE_FRAMES; i++) {
            final int frame = firstFrame + i;
            patchFrame(bytes, frame);
            scene.onLabelFrame(templateToken, templateEpoch, frame, bytes);
        }
        javaCoalesceEndNs = System.nanoTime();
        main.postDelayed(() -> run(() -> verifyJavaCoalesce(depth)), FRAME_WAIT_MS);
    }

    private void verifyJavaCoalesce(boolean depth) {
        final int applied = LabelBenchmarkAccess.lastAppliedFrame(scene);
        check(
                applied == lastJavaCoalesceFrame,
                "coalesced Java frames applied frame " + applied + " not " + lastJavaCoalesceFrame);
        runJs(
                "if (__labelBench.dropDelta() !== "
                        + (JAVA_COALESCE_FRAMES - 1)
                        + ") throw new Error('java coalescing dropped ' + __labelBench.dropDelta() + ' frames');",
                "bench-java-coalesce-check");
        final double totalUs = (javaCoalesceEndNs - javaCoalesceStartNs) / 1000.0;
        logJson(
                "{\"kind\":\"java\",\"scenario\":\""
                        + scenario()
                        + "\",\"count\":"
                        + currentCount
                        + ",\"phase\":\"javaCoalesce\",\"calls\":"
                        + JAVA_COALESCE_FRAMES
                        + ",\"totalUs\":"
                        + num(totalUs)
                        + ",\"perCallUs\":"
                        + num(totalUs / JAVA_COALESCE_FRAMES)
                        + ",\"droppedDelta\":"
                        + (JAVA_COALESCE_FRAMES - 1)
                        + ",\"appliedFrame\":"
                        + applied
                        + "}");
        runJavaApplyBenchmarks(depth);
    }

    private void runJavaApplyBenchmarks(boolean depth) {
        final int parseIterations =
                currentCount >= 256 ? 300 : (currentCount >= 100 ? 600 : 2000);
        for (int i = 0; i < 5; i++) parseReader.parse(templateBytes);
        final long[] parseSamples = new long[parseIterations];
        for (int i = 0; i < parseIterations; i++) {
            final long start = System.nanoTime();
            parseReader.parse(templateBytes);
            parseSamples[i] = System.nanoTime() - start;
        }
        final int parseAllocDelta =
                measureAllocDelta(
                        () -> {
                            for (int i = 0; i < parseIterations; i++) {
                                parseReader.parse(templateBytes);
                            }
                        });
        final double parseAllocPerFrame =
                parseAllocDelta < 0 ? -1 : parseAllocDelta / (double) parseIterations;
        logTimingStats(
                depth ? "parse-depth" : "parse",
                "parse",
                parseIterations,
                parseSamples,
                parseAllocPerFrame);

        final int[] screenIndices = new int[currentCount];
        final int[] threeDIndices = new int[currentCount];
        int screenCount = 0;
        int threeDCount = 0;
        for (int i = 0; i < currentCount; i++) {
            final int kind = templateBytes[32 + i * 64 + 4] & 0xff;
            if (kind == LabelSnapshot.KIND_SCREEN) screenIndices[screenCount++] = i;
            else if (kind == LabelSnapshot.KIND_3D) threeDIndices[threeDCount++] = i;
        }
        final int[] screens = Arrays.copyOf(screenIndices, screenCount);
        final int[] threeDs = Arrays.copyOf(threeDIndices, threeDCount);

        final int applyIterations = currentCount >= 256 ? 200 : 500;
        final int baseFrame = lastJavaCoalesceFrame + 1000;
        final byte[] work = new byte[templateBytes.length];
        final long[] applySamples = new long[applyIterations];
        boolean layoutRequested = false;
        for (int iter = 0; iter < applyIterations; iter++) {
            System.arraycopy(templateBytes, 0, work, 0, templateBytes.length);
            patchFrame(work, baseFrame + iter);
            rotateRecords(templateBytes, work, threeDs, iter + 1);
            rotateRecords(templateBytes, work, screens, iter + 1);
            applyReader.parse(work);
            final long start = System.nanoTime();
            LabelBenchmarkAccess.applyParsedLabelSnapshot(scene, applyReader);
            applySamples[iter] = System.nanoTime() - start;
            if (scene.isLayoutRequested()) layoutRequested = true;
        }
        final int applyAllocBase = baseFrame + applyIterations;
        final int applyAllocDelta =
                measureAllocDelta(
                        () -> {
                            for (int iter = 0; iter < applyIterations; iter++) {
                                System.arraycopy(templateBytes, 0, work, 0, templateBytes.length);
                                patchFrame(work, applyAllocBase + iter);
                                rotateRecords(templateBytes, work, threeDs, iter + 1);
                                rotateRecords(templateBytes, work, screens, iter + 1);
                                applyReader.parse(work);
                                LabelBenchmarkAccess.applyParsedLabelSnapshot(scene, applyReader);
                            }
                        });
        final double applyAllocPerFrame =
                applyAllocDelta < 0 ? -1 : applyAllocDelta / (double) applyIterations;
        logTimingStats(
                depth ? "apply-depth" : "apply",
                "apply",
                applyIterations,
                applySamples,
                applyAllocPerFrame);
        logJson(
                "{\"kind\":\"java\",\"scenario\":\""
                        + scenario()
                        + "\",\"count\":"
                        + currentCount
                        + ",\"phase\":\""
                        + (depth ? "apply-depth-detail" : "apply-detail")
                        + "\",\"screenRecords\":"
                        + screenCount
                        + ",\"threeDRecords\":"
                        + threeDCount
                        + ",\"layoutRequested\":"
                        + layoutRequested
                        + "}");
        final int nextBase =
                baseFrame + applyIterations + (applyAllocDelta < 0 ? 0 : applyIterations) + 1000;
        runJs("__labelBench.setFrameBase(" + nextBase + ")", "bench-frame-base");
        if (depth) {
            finishBenchmark();
        } else if (currentCount == 1024) {
            startDepthScenario();
        } else {
            cleanupScenario(() -> startCount(activeIndex + 1));
        }
    }

    private void startDepthScenario() {
        currentDepth = true;
        runJs("__labelBench.configure(" + currentCount + ", true)", "bench-depth-configure");
        runJs(
                "__labelBench.frameRunStart(); __labelBench.stepFrame(true);",
                "bench-depth-initial");
        main.postDelayed(() -> run(this::afterDepthInitial), FRAME_WAIT_MS);
    }

    private void afterDepthInitial() {
        depthRanksBefore = readRanks();
        if (!allViewsVisible()) {
            fail("some depth labels were not visible after the initial depth frame");
            return;
        }
        layoutBaseForDepth = layoutCount;
        frameSteps = 0;
        runJs("__labelBench.frameRunStart()", "bench-depth-start");
        NativeHost.setLabelFrameTimingEnabled(true);
        NativeHost.resetLabelFrameTiming();
        stepDepthFrame();
    }

    private void stepDepthFrame() {
        runJs("__labelBench.stepFrame(true)", "bench-depth-step");
        frameSteps++;
        main.postDelayed(
                () ->
                        run(
                                () -> {
                                    if (frameSteps < PRODUCTION_FRAMES) stepDepthFrame();
                                    else finishDepthFrames();
                                }),
                FRAME_WAIT_MS);
    }

    private void finishDepthFrames() {
        final long[] timing = takeTiming();
        check(
                timing[0] == PRODUCTION_FRAMES,
                "depth frames delivered " + timing[0] + " of " + PRODUCTION_FRAMES);
        runJs("__labelBench.logFrameRun('depth')", "bench-depth-js");
        logJni("depth", timing);
        final float[] ranksAfter = readRanks();
        final boolean visible = allViewsVisible();
        final boolean unique = uniqueRanks(ranksAfter);
        final boolean changed = ranksChanged(depthRanksBefore, ranksAfter);
        final long layoutChanges = layoutCount - layoutBaseForDepth;
        logJson(
                "{\"kind\":\"java\",\"scenario\":\""
                        + scenario()
                        + "\",\"count\":"
                        + currentCount
                        + ",\"phase\":\"depthOrder\",\"frames\":"
                        + PRODUCTION_FRAMES
                        + ",\"layoutChanges\":"
                        + layoutChanges
                        + ",\"allVisible\":"
                        + visible
                        + ",\"uniqueRanks\":"
                        + unique
                        + ",\"ranksChanged\":"
                        + changed
                        + "}");
        check(visible, "depth labels were not all visible");
        check(unique, "depth translationZ ranks were not unique");
        check(changed, "depth translationZ ranks did not change");
        check(layoutChanges == 0, "depth updates caused " + layoutChanges + " layout passes");
        requestTemplate(true);
    }

    private void cleanupScenario(Runnable next) {
        if (!bindings.isEmpty()) {
            for (Null3dSceneView.LabelBinding binding : bindings) binding.unbind();
            bindings.clear();
            waitForScript(
                    "if (__labelBench.bindingCount() !== 0) throw new Error('PENDING');",
                    5000,
                    "bindings cleared");
        }
        for (View view : views) {
            check(view.getParent() == null, "an unbound label view stayed attached");
        }
        views.clear();
        main.postDelayed(() -> run(next), 100);
    }

    private void finishBenchmark() {
        runJs("__labelBench.stop()", "bench-stop");
        finished = true;
        Log.i(TAG, "NULL3D_LABEL_BENCH_OK");
        finish();
    }

    private void onSceneMessage(String name, String json) {
        if (finished) return;
        if (!"bench-template".equals(name)) return;
        try {
            final Object value = StrictJson.parse(json);
            check(value instanceof String, "the benchmark template is not a JSON string");
            templateBytes = Base64.decode((String) value, Base64.DEFAULT);
            final Runnable next = templateWait;
            templateWait = null;
            if (next != null) main.post(() -> run(next));
        } catch (Throwable failure) {
            fail("template message: " + Log.getStackTraceString(failure));
        }
    }

    private long[] takeTiming() {
        final long[] timing = NativeHost.labelFrameTiming();
        NativeHost.setLabelFrameTimingEnabled(false);
        return timing;
    }

    private void logBindingJava(String phase, double javaLoopMs, double endToEndMs) {
        logJson(
                "{\"kind\":\"java\",\"scenario\":\""
                        + scenario()
                        + "\",\"count\":"
                        + currentCount
                        + ",\"phase\":\""
                        + phase
                        + "\",\"javaLoopMs\":"
                        + num(javaLoopMs)
                        + ",\"endToEndMs\":"
                        + num(endToEndMs)
                        + "}");
    }

    private void logJni(String phase, long[] timing) {
        final long count = timing[0];
        logJson(
                "{\"kind\":\"java\",\"scenario\":\""
                        + scenario()
                        + "\",\"count\":"
                        + currentCount
                        + ",\"phase\":\""
                        + phase
                        + "\",\"jniDeliveries\":"
                        + count
                        + ",\"jniCopyAvgUs\":"
                        + num(count > 0 ? timing[1] / (double) count / 1000.0 : 0)
                        + ",\"jniCopyMaxUs\":"
                        + num(timing[2] / 1000.0)
                        + ",\"jniCallAvgUs\":"
                        + num(count > 0 ? timing[3] / (double) count / 1000.0 : 0)
                        + ",\"jniCallMaxUs\":"
                        + num(timing[4] / 1000.0)
                        + "}");
    }

    private void logTimingStats(
            String phase,
            String prefix,
            int iterations,
            long[] samplesNs,
            double allocPerFrame) {
        final long[] sorted = samplesNs.clone();
        Arrays.sort(sorted);
        double sum = 0;
        for (long sample : samplesNs) sum += sample;
        final double avgUs = sum / iterations / 1000.0;
        final double p50Us = sorted[sorted.length / 2] / 1000.0;
        final double p95Us = sorted[Math.min(sorted.length - 1, (int) (sorted.length * 0.95))] / 1000.0;
        final double maxUs = sorted[sorted.length - 1] / 1000.0;
        final StringBuilder out = new StringBuilder();
        out.append("{\"kind\":\"java\",\"scenario\":\"")
                .append(scenario())
                .append("\",\"count\":")
                .append(currentCount)
                .append(",\"phase\":\"")
                .append(phase)
                .append("\",\"")
                .append(prefix)
                .append("Iterations\":")
                .append(iterations)
                .append(",\"")
                .append(prefix)
                .append("MinUs\":")
                .append(num(sorted[0] / 1000.0))
                .append(",\"")
                .append(prefix)
                .append("AvgUs\":")
                .append(num(avgUs))
                .append(",\"")
                .append(prefix)
                .append("P50Us\":")
                .append(num(p50Us))
                .append(",\"")
                .append(prefix)
                .append("P95Us\":")
                .append(num(p95Us))
                .append(",\"")
                .append(prefix)
                .append("MaxUs\":")
                .append(num(maxUs));
        out.append(",\"")
                .append(prefix)
                .append("AllocPerFrame\":")
                .append(num(allocPerFrame));
        out.append("}");
        logJson(out.toString());
    }

    private float[] readRanks() {
        final float[] ranks = new float[views.size()];
        for (int i = 0; i < views.size(); i++) ranks[i] = views.get(i).getTranslationZ();
        return ranks;
    }

    private boolean allViewsVisible() {
        for (View view : views) {
            if (view.getVisibility() != View.VISIBLE) return false;
        }
        return true;
    }

    private static boolean uniqueRanks(float[] ranks) {
        if (ranks.length <= 1) return true;
        final float[] sorted = ranks.clone();
        Arrays.sort(sorted);
        for (int i = 1; i < sorted.length; i++) {
            if (Math.abs(sorted[i] - sorted[i - 1]) < 1e-4f) return false;
        }
        return true;
    }

    private static boolean ranksChanged(float[] before, float[] after) {
        if (before == null || after == null || before.length != after.length) return true;
        for (int i = 0; i < before.length; i++) {
            if (Math.abs(before[i] - after[i]) > 1e-4f) return true;
        }
        return false;
    }

    private static void patchFrame(byte[] bytes, int frame) {
        bytes[16] = (byte) (frame & 0xff);
        bytes[17] = (byte) ((frame >>> 8) & 0xff);
        bytes[18] = (byte) ((frame >>> 16) & 0xff);
        bytes[19] = (byte) ((frame >>> 24) & 0xff);
    }

    private static void rotateRecords(byte[] source, byte[] dest, int[] indices, int shift) {
        final int count = indices.length;
        if (count < 2) return;
        final int offset = shift % count;
        for (int i = 0; i < count; i++) {
            final int sourceIndex = indices[(i + offset) % count];
            final int destIndex = indices[i];
            System.arraycopy(
                    source,
                    32 + sourceIndex * 64 + 4,
                    dest,
                    32 + destIndex * 64 + 4,
                    60);
        }
    }

    private static long readPssKb() {
        try {
            return Debug.getPss();
        } catch (Throwable ignored) {
            return -1;
        }
    }

    private static long readRssKb() {
        try (BufferedReader reader = new BufferedReader(new FileReader("/proc/self/status"))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.startsWith("VmRSS:")) {
                    final String[] parts = line.trim().split("\\s+");
                    if (parts.length >= 2) return Long.parseLong(parts[1]);
                }
            }
        } catch (Throwable ignored) {
        }
        return -1;
    }

    private static long runtimeStatLong(String key) {
        try {
            final String value = Debug.getRuntimeStat(key);
            if (value == null) return -1;
            return Long.parseLong(value.trim());
        } catch (Throwable ignored) {
            return -1;
        }
    }

    private String scenario() {
        return currentDepth ? currentCount + "-depth" : String.valueOf(currentCount);
    }

    private static String labelId(int index) {
        return "bench" + index;
    }

    private static String num(double value) {
        if (Double.isNaN(value) || Double.isInfinite(value)) return "null";
        return String.format(Locale.US, "%.4f", value);
    }

    private void logJson(String json) {
        Log.i(TAG, RESULT_PREFIX + json);
    }

    private void runJs(String script, String name) {
        final String error = host.runScript(script, name);
        if (error != null) throw new IllegalStateException("script " + name + " failed: " + error);
    }

    private void waitForScript(String script, long timeoutMs, String message) {
        final long deadline = System.currentTimeMillis() + timeoutMs;
        String error = "PENDING";
        while (System.currentTimeMillis() < deadline) {
            error = host.runScript(script, "label-bench-wait.js");
            if (error == null) return;
            if (!error.contains("PENDING")) {
                throw new IllegalStateException(message + ": " + error);
            }
            try {
                Thread.sleep(2);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(message + ": interrupted", interrupted);
            }
        }
        throw new IllegalStateException(message + " timed out: " + error);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    private void run(Runnable step) {
        if (finished) return;
        try {
            step.run();
        } catch (Throwable failure) {
            fail(Log.getStackTraceString(failure));
        }
    }

    private void fail(String message) {
        if (finished) return;
        finished = true;
        Log.e(TAG, "NULL3D_LABEL_BENCH_FAIL: " + message);
        main.post(this::finish);
    }
}
