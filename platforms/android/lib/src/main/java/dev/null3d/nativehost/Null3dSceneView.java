package dev.null3d.nativehost;

import android.content.Context;
import android.graphics.Matrix;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Choreographer;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * The plain scene view on Android. It owns a scene SurfaceView below a label layer and a native
 * component overlay, forwards view, lifecycle and scene input through the scene surface view, and
 * carries the message endpoint, label binding endpoint and asynchronous sketch lifecycle.
 */
public final class Null3dSceneView extends FrameLayout implements NativeUiBridge {
    private static final String TAG = "Null3DSceneView";
    public static final int MAX_LABEL_BINDINGS = LabelSnapshot.MAX_LABEL_BINDINGS;

    private static final int OP_BIND = 0;
    private static final int OP_UNBIND = 1;
    private static final int OP_DETACH = 2;

    private static final int SKETCH_IDLE = 0;
    private static final int SKETCH_STARTING = 1;
    private static final int SKETCH_READY = 2;
    private static final int SKETCH_ERROR = 3;
    private static final int SKETCH_STOPPING = 4;

    private static final AtomicInteger NEXT_START_TOKEN = new AtomicInteger(1);
    private static final AtomicLong NEXT_BINDING_HANDLE = new AtomicLong(1);

    /** Receives validated sketch messages on the UI thread. */
    public interface MessageListener {
        void onMessage(String name, String json);
    }

    /** Receives the result of an asynchronous sketch start on the UI thread. */
    public interface StartCallback {
        void onReady();
        void onError(String message);
    }

    /** Receives the result of an asynchronous sketch stop on the UI thread. */
    public interface StopCallback {
        void onStopped();
        void onError(String message);
    }

    /** Options for one native sketch start. */
    public static final class StartOptions {
        /** The asset path of the built sketch entry. */
        public String entry = "sketch.js";
        /** The query string that the entry reads from the start options global. */
        public String urlOptions = "";
        /** The quality preset passed to the engine. */
        public String preset = "low";
        /** True to forward scene input to the engine. */
        public boolean input = true;
        /** An optional asset script to run instead of the built-in start call. */
        public String startScript = "";
    }

    /** Options for one bound label view. */
    public static final class LabelOptions {
        /** Whether the label view claims touches instead of clicking through to the scene. */
        public boolean touchable = false;

        public LabelOptions() {}

        public LabelOptions(boolean touchable) {
            this.touchable = touchable;
        }

        public LabelOptions setTouchable(boolean value) {
            touchable = value;
            return this;
        }
    }

    /** A label binding handle; unbinding twice is safe. */
    public final class LabelBinding {
        private final int handle;
        private final String id;
        private boolean active = true;

        LabelBinding(int handle, String id) {
            this.handle = handle;
            this.id = id;
        }

        public int handle() {
            return handle;
        }

        public String id() {
            return id;
        }

        public boolean isActive() {
            return active && bindingsByHandle.containsKey(handle);
        }

        /** Hides the view, removes it from the label table and tells JS to drop the binding. */
        public void unbind() {
            requireMainThread();
            if (!active) return;
            active = false;
            unbindLabel(handle);
        }
    }

    private final class ActiveLabelBinding {
        final int handle;
        final String id;
        final int epoch;
        final int order;
        final WeakReference<View> viewRef;
        final View.OnAttachStateChangeListener attachListener;
        boolean touchable;
        boolean shown;
        int kind;
        float[] pixelMatrix;
        float depth;
        int depthRank;

        ActiveLabelBinding(
                int handle, String id, int epoch, int order, View view, boolean touchable) {
            this.handle = handle;
            this.id = id;
            this.epoch = epoch;
            this.order = order;
            this.viewRef = new WeakReference<>(view);
            this.touchable = touchable;
            this.attachListener = new View.OnAttachStateChangeListener() {
                @Override
                public void onViewAttachedToWindow(View attached) {}

                @Override
                public void onViewDetachedFromWindow(View detached) {
                    unbindLabel(handle);
                }
            };
            view.addOnAttachStateChangeListener(this.attachListener);
        }

        View view() {
            return viewRef.get();
        }

        void hide() {
            final View view = view();
            if (view == null) return;
            view.setVisibility(INVISIBLE);
            view.setAnimationMatrix(null);
            view.setTranslationX(0f);
            view.setTranslationY(0f);
            view.setTranslationZ(0f);
            shown = false;
            kind = LabelSnapshot.KIND_HIDDEN;
            pixelMatrix = null;
            depth = 0f;
            depthRank = 0;
        }

        void detach() {
            hide();
            final View view = view();
            if (view == null) return;
            view.removeOnAttachStateChangeListener(attachListener);
            labelLayer.removeLabel(view);
        }
    }

    private final SceneSurfaceView sceneView;
    private final LabelLayer labelLayer;
    private final TouchableOverlayLayer overlayLayer;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final NativeMessageQueue messages = new NativeMessageQueue();
    private final Set<String> loggedErrors = new HashSet<>();
    private final Map<Integer, ActiveLabelBinding> bindingsByHandle = new HashMap<>();
    private final Map<String, ActiveLabelBinding> bindingsById = new HashMap<>();
    private final IdentityHashMap<View, ActiveLabelBinding> bindingsByView =
            new IdentityHashMap<>();
    private final Map<Integer, LabelSnapshot.Record> recordsByHandle = new HashMap<>();
    private final Object labelFrameLock = new Object();

    private NativeHost host;
    private NativeHost lastHost;
    private volatile long uiGeneration;
    private boolean uiDetached;
    private boolean sketchStopped;
    private int bindingEpoch;
    private int bindingOrder;
    private int lastAppliedEpoch;
    private boolean hasAppliedFrame;
    private int lastAppliedFrame;
    private LabelSnapshot.Snapshot lastLabelSnapshot;
    private boolean labelApplyScheduled;
    private int pendingLabelViewToken;
    private int pendingLabelBindingEpoch;
    private int pendingLabelPresentedFrame;
    private byte[] pendingLabelBytes;
    private long pendingLabelGeneration;
    private boolean labelFrameCallbackScheduled;
    private final Choreographer.FrameCallback labelFrameCallback = frameTimeNanos -> {
        labelFrameCallbackScheduled = false;
        applyPendingLabelFrame();
    };
    private int sketchState = SKETCH_IDLE;
    private boolean scriptContextFresh = true;
    private int currentStartToken;
    private StartCallback currentStartCallback;
    private StartOptions pendingStartOptions;
    private StartCallback pendingStartCallback;

    public Null3dSceneView(Context context) {
        super(context);
        setClipChildren(true);
        setClipToPadding(true);
        sceneView = new SceneSurfaceView(context);
        sceneView.setZOrderOnTop(false);
        addView(
                sceneView,
                new FrameLayout.LayoutParams(
                        LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        labelLayer = new LabelLayer(context);
        labelLayer.setClipChildren(true);
        labelLayer.setClipToPadding(true);
        addView(
                labelLayer,
                new FrameLayout.LayoutParams(
                        LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        overlayLayer = new TouchableOverlayLayer(context);
        overlayLayer.setClipChildren(true);
        overlayLayer.setClipToPadding(true);
        addView(
                overlayLayer,
                new FrameLayout.LayoutParams(
                        LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    /** The view token of the scene surface this view owns. */
    public int viewToken() {
        return sceneView.viewToken();
    }

    /** Binds the host whose view, input and UI hooks this scene view feeds. */
    public void bindHost(NativeHost target) {
        requireMainThread();
        if (host == target) return;
        if (host != null) unbindHost();
        host = target;
        if (target == null) {
            uiDetached = true;
            return;
        }
        lastHost = target;
        uiDetached = !isAttachedToWindow();
        target.setUiBridge(this);
        sceneView.bindHost(target);
        runPendingStartIfReady();
    }

    /** Detaches the host, releases input, and clears listeners, messages and label state. */
    public void unbindHost() {
        requireMainThread();
        final NativeHost current = host;
        if (current == null) return;
        uiDetached = true;
        clearUiState(current, true);
        cancelStart("the scene view detached");
        sceneView.unbindHost();
        host = null;
    }

    /** Stops accepting UI messages, such as when a sketch start fails or stops. */
    public void setSketchStopped(boolean stopped) {
        requireMainThread();
        if (!stopped) {
            sketchStopped = false;
            return;
        }
        if (pendingStartCallback != null) {
            final StartCallback callback = pendingStartCallback;
            pendingStartCallback = null;
            pendingStartOptions = null;
            callback.onError("the sketch was stopped before it started");
        }
        if (sketchState == SKETCH_STARTING && currentStartCallback != null) {
            final StartCallback callback = currentStartCallback;
            currentStartCallback = null;
            currentStartToken = 0;
            callback.onError("the sketch was stopped before it became ready");
        }
        sketchStopped = true;
        sketchState = SKETCH_IDLE;
        scriptContextFresh = false;
        final NativeHost current = host;
        if (current != null) clearUiState(current, false);
    }

    /**
     * Starts the built sketch entry asynchronously. Before attach the view keeps one pending start.
     * Returns immediately; the callback runs on the UI thread after the first presented frame or
     * with the failure.
     */
    public void start(StartOptions options, StartCallback callback) {
        requireMainThread();
        if (callback == null) throw new IllegalArgumentException("a start callback is required");
        final StartOptions chosen = options == null ? new StartOptions() : options;
        if (sketchState == SKETCH_STARTING
                || sketchState == SKETCH_READY
                || sketchState == SKETCH_STOPPING) {
            callback.onError("the sketch is already running or starting");
            return;
        }
        if (pendingStartCallback != null) {
            callback.onError("another sketch start is already pending");
            return;
        }
        if (sketchStopped && !scriptContextFresh) {
            callback.onError("stop the sketch before starting another");
            return;
        }
        if (!isAttachedToWindow() || host == null || getWidth() <= 0 || getHeight() <= 0) {
            pendingStartOptions = chosen;
            pendingStartCallback = callback;
            return;
        }
        runStart(chosen, callback);
    }

    /**
     * Stops the sketch asynchronously, clears input, messages and labels, and starts a fresh script
     * context. The callback runs on the UI thread once the context restart finishes.
     */
    public void stopSketch(StopCallback callback) {
        requireMainThread();
        if (callback == null) throw new IllegalArgumentException("a stop callback is required");
        if (pendingStartCallback != null) {
            final StartCallback cancelled = pendingStartCallback;
            pendingStartCallback = null;
            pendingStartOptions = null;
            cancelled.onError("the sketch was stopped before it started");
        }
        if (sketchState == SKETCH_IDLE && scriptContextFresh) {
            sketchStopped = true;
            sceneView.releaseInput();
            final NativeHost current = host;
            if (current != null) clearUiState(current, false);
            callback.onStopped();
            return;
        }
        if (sketchState == SKETCH_STOPPING) {
            callback.onError("the sketch is already stopping");
            return;
        }
        final NativeHost current = host;
        final StartCallback starting = currentStartCallback;
        currentStartCallback = null;
        currentStartToken = 0;
        if (sketchState == SKETCH_STARTING && starting != null)
            starting.onError("the sketch was stopped before it became ready");
        sketchState = SKETCH_STOPPING;
        sketchStopped = true;
        sceneView.releaseInput();
        if (current != null) clearUiState(current, false);
        if (current == null) {
            sketchState = SKETCH_IDLE;
            scriptContextFresh = true;
            callback.onStopped();
            return;
        }
        Thread worker = new Thread(
                () -> {
                    String failure;
                    try {
                        failure = current.restartScriptContext();
                    } catch (RuntimeException error) {
                        failure = error.getMessage() == null
                                ? error.toString()
                                : error.getMessage();
                    }
                    final String result = failure;
                    main.post(
                            () -> {
                                if (sketchState == SKETCH_STOPPING) {
                                    sketchState = result == null ? SKETCH_IDLE : SKETCH_ERROR;
                                    if (result == null) scriptContextFresh = true;
                                }
                                if (result == null) callback.onStopped();
                                else callback.onError(result);
                            });
                },
                "null3d-stop-sketch");
        worker.start();
    }

    private void runPendingStartIfReady() {
        if (pendingStartCallback == null
                || host == null
                || !isAttachedToWindow()
                || getWidth() <= 0
                || getHeight() <= 0) {
            return;
        }
        final StartOptions options = pendingStartOptions;
        final StartCallback callback = pendingStartCallback;
        pendingStartOptions = null;
        pendingStartCallback = null;
        runStart(options == null ? new StartOptions() : options, callback);
    }

    private void runStart(StartOptions options, StartCallback callback) {
        final NativeHost current = host;
        if (current == null || !isAttachedToWindow() || uiDetached) {
            callback.onError("the scene view is not attached");
            return;
        }
        final int token = nextStartToken();
        currentStartToken = token;
        currentStartCallback = callback;
        sketchState = SKETCH_STARTING;
        sketchStopped = false;
        scriptContextFresh = false;
        final boolean posted;
        try {
            posted = current.startSketch(
                    token,
                    options.entry,
                    options.urlOptions,
                    options.preset,
                    options.input,
                    options.startScript);
        } catch (RuntimeException error) {
            sketchState = SKETCH_ERROR;
            currentStartToken = 0;
            currentStartCallback = null;
            callback.onError(error.getMessage() == null ? error.toString() : error.getMessage());
            return;
        }
        if (!posted) {
            sketchState = SKETCH_ERROR;
            currentStartToken = 0;
            currentStartCallback = null;
            callback.onError("the host could not start the sketch");
        }
    }

    private void cancelStart(String reason) {
        if (pendingStartCallback != null) {
            final StartCallback callback = pendingStartCallback;
            pendingStartCallback = null;
            pendingStartOptions = null;
            callback.onError(reason);
        }
        if (sketchState == SKETCH_STARTING && currentStartCallback != null) {
            final StartCallback callback = currentStartCallback;
            currentStartCallback = null;
            currentStartToken = 0;
            sketchState = SKETCH_ERROR;
            scriptContextFresh = false;
            callback.onError(reason);
        }
    }

    private static int nextStartToken() {
        int token;
        do {
            token = NEXT_START_TOKEN.getAndIncrement();
        } while (token <= 0);
        return token;
    }

    public void onActivityResumed() {
        requireMainThread();
        sceneView.onActivityResumed();
    }

    public void onActivityPaused() {
        requireMainThread();
        sceneView.onActivityPaused();
    }

    public void onActivityConfigurationChanged() {
        requireMainThread();
        sceneView.onActivityConfigurationChanged();
    }

    /**
     * Adds a native component above the scene. The component takes touches only when touchable is
     * true; otherwise it is click-through to the scene and to lower overlays.
     */
    public void addOverlayView(View view, boolean touchable) {
        addOverlayView(
                view,
                new FrameLayout.LayoutParams(
                        LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT),
                touchable);
    }

    /** Adds a native component above the scene with explicit layout parameters. */
    public void addOverlayView(
            View view, FrameLayout.LayoutParams params, boolean touchable) {
        requireMainThread();
        if (view == null) throw new IllegalArgumentException("an overlay view is required");
        if (params == null) throw new IllegalArgumentException("overlay layout parameters are required");
        overlayLayer.addView(view, params);
        overlayLayer.setTouchable(view, touchable);
    }

    /** Marks a view or overlay subtree as touchable or click-through. */
    public void setTouchable(View view, boolean touchable) {
        requireMainThread();
        overlayLayer.setTouchable(view, touchable);
    }

    /** True when a view, label or overlay ancestor takes touches. */
    public boolean isTouchable(View view) {
        return labelLayer.isTouchable(view) || overlayLayer.isTouchable(view);
    }

    /**
     * Binds a native view to a tracked label id. Returns null when the view already has the maximum
     * number of bindings. A replacement id invalidates the old handle immediately.
     */
    public LabelBinding bindLabel(String id, View view) {
        return bindLabel(id, view, null);
    }

    /** Binds a native view with touch and visibility options. */
    public LabelBinding bindLabel(String id, View view, LabelOptions options) {
        requireMainThread();
        if (id == null || id.isEmpty()) throw new IllegalArgumentException("a label id is required");
        if (view == null) throw new IllegalArgumentException("a label view is required");
        final NativeHost current = host;
        if (current == null || uiDetached || !isAttachedToWindow() || sketchStopped) {
            throw new IllegalStateException("the scene view is not attached to a running sketch");
        }
        final ActiveLabelBinding oldViewBinding = bindingsByView.get(view);
        if (oldViewBinding != null && !oldViewBinding.id.equals(id)) {
            unbindLabel(oldViewBinding.handle);
        }
        final ActiveLabelBinding replacing = bindingsById.get(id);
        if (replacing == null && bindingsByHandle.size() >= MAX_LABEL_BINDINGS) {
            logOnce(
                    "label:capacity",
                    "dropped a label bind: " + MAX_LABEL_BINDINGS + " bindings are active");
            recordLabelBindingCapacityDropped(1);
            return null;
        }
        final ViewGroup.LayoutParams existingParams = view.getLayoutParams();
        if (view.getParent() instanceof ViewGroup) {
            ((ViewGroup) view.getParent()).removeView(view);
        }
        if (replacing != null) {
            if (bindingsById.get(id) == replacing) bindingsById.remove(id);
            bindingsByHandle.remove(replacing.handle);
            final View oldView = replacing.view();
            if (oldView != null && bindingsByView.get(oldView) == replacing) {
                bindingsByView.remove(oldView);
            }
            replacing.detach();
        }
        bindingEpoch++;
        final int handle = allocateBindingHandle();
        final ActiveLabelBinding binding = new ActiveLabelBinding(
                handle, id, bindingEpoch, ++bindingOrder, view, options != null && options.touchable);
        bindingsByHandle.put(handle, binding);
        bindingsById.put(id, binding);
        bindingsByView.put(view, binding);
        labelLayer.addLabel(view, existingParams, binding);
        binding.hide();
        boolean accepted;
        try {
            accepted = current.emitLabelBinding(
                    viewToken(), handle, bindingEpoch, OP_BIND, id);
        } catch (RuntimeException error) {
            accepted = false;
        }
        if (!accepted) {
            bindingsByHandle.remove(handle);
            if (bindingsById.get(id) == binding) bindingsById.remove(id);
            if (bindingsByView.get(view) == binding) bindingsByView.remove(view);
            binding.detach();
            logOnce(
                    "label:bind:" + id,
                    "the host rejected the label bind for \"" + id + "\"");
            return null;
        }
        return new LabelBinding(handle, id);
    }

    private void unbindLabel(int handle) {
        final ActiveLabelBinding binding = bindingsByHandle.remove(handle);
        if (binding == null) return;
        if (bindingsById.get(binding.id) == binding) bindingsById.remove(binding.id);
        final View view = binding.view();
        if (view != null && bindingsByView.get(view) == binding) bindingsByView.remove(view);
        binding.detach();
        bindingEpoch++;
        final NativeHost current = host;
        if (current != null && !uiDetached) {
            try {
                current.emitLabelBinding(
                        viewToken(), handle, bindingEpoch, OP_UNBIND, binding.id);
            } catch (RuntimeException ignored) {
            }
        }
    }

    private static int allocateBindingHandle() {
        int handle;
        do {
            handle = (int) NEXT_BINDING_HANDLE.getAndIncrement();
        } while (handle <= 0);
        return handle;
    }

    private void detachLabels(NativeHost current, boolean notifyJs) {
        final boolean hadBindings = !bindingsByHandle.isEmpty();
        final int token = viewToken();
        if (hadBindings) {
            final List<ActiveLabelBinding> all = new ArrayList<>(bindingsByHandle.values());
            bindingsByHandle.clear();
            bindingsById.clear();
            bindingsByView.clear();
            for (ActiveLabelBinding binding : all) binding.detach();
            bindingEpoch++;
            if (notifyJs && current != null && token > 0) {
                try {
                    current.emitLabelBinding(token, 0, bindingEpoch, OP_DETACH, "");
                } catch (RuntimeException ignored) {
                }
            }
        }
        recordsByHandle.clear();
        lastAppliedEpoch = 0;
        hasAppliedFrame = false;
        lastAppliedFrame = 0;
        lastLabelSnapshot = null;
    }

    private void clearLabelsLocally() {
        if (!bindingsByHandle.isEmpty()) {
            final List<ActiveLabelBinding> all = new ArrayList<>(bindingsByHandle.values());
            bindingsByHandle.clear();
            bindingsById.clear();
            bindingsByView.clear();
            for (ActiveLabelBinding binding : all) binding.detach();
            bindingEpoch++;
        }
        if (labelFrameCallbackScheduled) {
            Choreographer.getInstance().removeFrameCallback(labelFrameCallback);
            labelFrameCallbackScheduled = false;
        }
        boolean hadPendingFrame;
        synchronized (labelFrameLock) {
            hadPendingFrame = pendingLabelBytes != null;
            labelApplyScheduled = false;
            pendingLabelBytes = null;
        }
        if (hadPendingFrame) recordLabelSnapshotsDropped(1);
        recordsByHandle.clear();
        lastAppliedEpoch = 0;
        hasAppliedFrame = false;
        lastAppliedFrame = 0;
        lastLabelSnapshot = null;
    }

    /**
     * Registers an independent sketch-message listener on the UI thread. The first listener gets
     * messages queued before it attached. Returns an idempotent unregister action.
     */
    public Runnable addMessageListener(MessageListener listener) {
        requireMainThread();
        if (listener == null) throw new IllegalArgumentException("a message listener is required");
        return messages.addListener(listener::onMessage);
    }

    /**
     * Replaces the previous message listener with one listener. Returns an idempotent unregister
     * action.
     */
    public Runnable setMessageListener(MessageListener listener) {
        requireMainThread();
        return messages.setListener(listener == null ? null : listener::onMessage);
    }

    /**
     * Sends one raw name and JSON message to the sketch. Invalid arguments throw
     * IllegalArgumentException and count in host.ui.stats(). A detached or stopped view throws
     * IllegalStateException.
     */
    public void sendMessage(String name, String json) {
        requireMainThread();
        final NativeHost current = host;
        if (current == null || sketchStopped || uiDetached || !isAttachedToWindow()) {
            throw new IllegalStateException("the scene view is not attached to a running sketch");
        }
        try {
            StrictJson.validateMessage(name, json);
        } catch (IllegalArgumentException error) {
            reportMessageError(name, error);
            throw error;
        }
        current.sendUiMessage(viewToken(), name, json);
    }

    @Override
    public void onUiMessage(String name, String json) {
        if (uiDetached || sketchStopped) {
            recordMessageDroppedPreStart(1);
            return;
        }
        final String incomingName = name == null ? "" : name;
        final String incomingJson = json == null ? "" : json;
        final long generation = uiGeneration;
        main.post(() -> {
            if (generation != uiGeneration) {
                recordMessageDroppedPreStart(1);
                return;
            }
            handleIncomingMessage(incomingName, incomingJson);
        });
    }

    @Override
    public void onLabelFrame(int viewToken, int bindingEpoch, int presentedFrame, byte[] bytes) {
        if (uiDetached || sketchStopped) {
            recordLabelStaleDropped(1);
            return;
        }
        final byte[] data = bytes == null ? new byte[0] : bytes;
        final long generation = uiGeneration;
        boolean replaced = false;
        boolean schedule = false;
        synchronized (labelFrameLock) {
            if (labelApplyScheduled) replaced = true;
            pendingLabelViewToken = viewToken;
            pendingLabelBindingEpoch = bindingEpoch;
            pendingLabelPresentedFrame = presentedFrame;
            pendingLabelBytes = data;
            pendingLabelGeneration = generation;
            if (!labelApplyScheduled) {
                labelApplyScheduled = true;
                schedule = true;
            }
        }
        if (replaced) recordLabelSnapshotsDropped(1);
        if (schedule) main.post(this::scheduleLabelFrameApply);
    }

    @Override
    public void clearLabels(int viewToken) {
        final long generation = uiGeneration;
        main.post(() -> {
            if (generation != uiGeneration) {
                recordLabelStaleDropped(1);
                return;
            }
            if (viewToken == viewToken() || viewToken == 0) clearLabelsLocally();
        });
    }

    @Override
    public void onStartResult(int token, boolean ok, String error) {
        final long generation = uiGeneration;
        main.post(() -> {
            if (generation != uiGeneration) return;
            if (sketchState != SKETCH_STARTING || token != currentStartToken) return;
            final StartCallback callback = currentStartCallback;
            currentStartCallback = null;
            currentStartToken = 0;
            if (ok) {
                sketchState = SKETCH_READY;
                if (callback != null) callback.onReady();
                return;
            }
            sketchState = SKETCH_ERROR;
            sketchStopped = true;
            final NativeHost current = host;
            if (current != null) clearUiState(current, false);
            if (callback != null) {
                callback.onError(
                        error == null || error.isEmpty()
                                ? "the sketch did not start"
                                : error);
            }
        });
    }

    @Override
    public void onSketchStopped() {
        final long generation = uiGeneration;
        main.post(() -> {
            if (generation != uiGeneration) return;
            if (sketchState == SKETCH_STOPPING) return;
            if (sketchState == SKETCH_STARTING && currentStartCallback != null) {
                final StartCallback callback = currentStartCallback;
                currentStartCallback = null;
                currentStartToken = 0;
                sketchState = SKETCH_ERROR;
                sketchStopped = true;
                scriptContextFresh = false;
                final NativeHost current = host;
                if (current != null) clearUiState(current, false);
                callback.onError("the sketch stopped before it became ready");
                return;
            }
            sketchStopped = true;
            sketchState = SKETCH_IDLE;
            scriptContextFresh = false;
            final NativeHost current = host;
            if (current != null) clearUiState(current, false);
        });
    }

    /** The last parsed label snapshot, for label-sink tests and the next presentation step. */
    LabelSnapshot.Snapshot lastLabelSnapshot() {
        return lastLabelSnapshot;
    }

    /** The scene surface beneath the label and overlay layers. */
    public SceneSurfaceView surfaceView() {
        return sceneView;
    }

    FrameLayout labelLayer() {
        return labelLayer;
    }

    FrameLayout overlayLayer() {
        return overlayLayer;
    }

    @Override
    protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
        super.onLayout(changed, left, top, right, bottom);
        runPendingStartIfReady();
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        uiDetached = false;
        final NativeHost current = host;
        if (current != null) current.setUiBridge(this);
        runPendingStartIfReady();
    }

    @Override
    protected void onDetachedFromWindow() {
        uiDetached = true;
        cancelStart("the scene view detached");
        final NativeHost current = host;
        if (current != null) clearUiState(current, true);
        super.onDetachedFromWindow();
    }

    private void clearUiState(NativeHost current, boolean detachBridge) {
        uiGeneration++;
        if (labelFrameCallbackScheduled) {
            Choreographer.getInstance().removeFrameCallback(labelFrameCallback);
            labelFrameCallbackScheduled = false;
        }
        boolean hadPendingFrame;
        synchronized (labelFrameLock) {
            hadPendingFrame = pendingLabelBytes != null;
            labelApplyScheduled = false;
            pendingLabelBytes = null;
        }
        if (hadPendingFrame) recordLabelSnapshotsDropped(1);
        detachLabels(current, true);
        final int dropped = messages.clear();
        if (dropped > 0) {
            try {
                current.recordMessageDroppedPreStart(dropped);
            } catch (RuntimeException ignored) {
            }
        }
        if (detachBridge) {
            try {
                current.setUiBridge(null);
            } catch (RuntimeException ignored) {
            }
        }
    }

    private void handleIncomingMessage(String name, String json) {
        if (uiDetached || sketchStopped) {
            recordMessageDroppedPreStart(1);
            return;
        }
        try {
            StrictJson.validateMessage(name, json);
        } catch (IllegalArgumentException error) {
            reportMessageError(name, error);
            return;
        }
        final boolean dropped = messages.deliver(name, json);
        if (dropped) {
            final NativeHost current = host;
            if (current != null) {
                try {
                    current.recordMessageDroppedPreStart(1);
                } catch (RuntimeException ignored) {
                }
            }
        }
    }

    private void scheduleLabelFrameApply() {
        if (labelFrameCallbackScheduled) return;
        labelFrameCallbackScheduled = true;
        Choreographer.getInstance().postFrameCallback(labelFrameCallback);
    }

    private void applyPendingLabelFrame() {
        final int token;
        final int epoch;
        final int frame;
        final byte[] bytes;
        final long generation;
        synchronized (labelFrameLock) {
            if (!labelApplyScheduled || pendingLabelBytes == null) {
                recordLabelStaleDropped(1);
                return;
            }
            token = pendingLabelViewToken;
            epoch = pendingLabelBindingEpoch;
            frame = pendingLabelPresentedFrame;
            bytes = pendingLabelBytes;
            generation = pendingLabelGeneration;
            pendingLabelBytes = null;
            labelApplyScheduled = false;
        }
        if (generation != uiGeneration) {
            recordLabelStaleDropped(1);
            return;
        }
        handleLabelFrame(token, epoch, frame, bytes);
    }

    private void handleLabelFrame(
            int token, int bindingEpoch, int presentedFrame, byte[] bytes) {
        if (uiDetached || sketchStopped) {
            recordLabelStaleDropped(1);
            return;
        }
        final LabelSnapshot.Snapshot snapshot;
        try {
            snapshot = LabelSnapshot.parse(bytes);
            if (snapshot.header.viewToken != token
                    || snapshot.header.presentedFrame != presentedFrame
                    || snapshot.header.bindingEpoch != bindingEpoch) {
                throw new IllegalArgumentException("label frame header does not match its arguments");
            }
        } catch (IllegalArgumentException error) {
            final NativeHost current = host;
            if (current != null) {
                try {
                    current.recordLabelMalformed(1);
                } catch (RuntimeException ignored) {
                }
            }
            logOnce(
                    "label:" + error.getMessage(),
                    "rejected invalid label frame: " + error.getMessage());
            return;
        }
        if (token != viewToken() || viewToken() == 0) {
            recordLabelStaleDropped(1);
            return;
        }
        lastLabelSnapshot = snapshot;
        applyLabelSnapshot(snapshot);
    }

    private void applyLabelSnapshot(LabelSnapshot.Snapshot snapshot) {
        if (snapshot.header.bindingEpoch < lastAppliedEpoch) {
            recordLabelStaleDropped(1);
            return;
        }
        if (hasAppliedFrame
                && !LabelTransform.frameAfter(
                        snapshot.header.presentedFrame, lastAppliedFrame)) {
            recordLabelStaleDropped(1);
            return;
        }
        lastAppliedEpoch = snapshot.header.bindingEpoch;
        lastAppliedFrame = snapshot.header.presentedFrame;
        hasAppliedFrame = true;
        recordsByHandle.clear();
        for (LabelSnapshot.Record record : snapshot.records) {
            recordsByHandle.put(record.handle, record);
        }
        final NativeHost current = host;
        final float density = current == null ? 1f : current.devicePixelRatio();
        final float safeDensity =
                density > 0f && Float.isFinite(density) ? density : 1f;
        List<ActiveLabelBinding> visible3d = null;
        for (ActiveLabelBinding binding : bindingsByHandle.values()) {
            final View view = binding.view();
            if (view == null) continue;
            if (binding.epoch > snapshot.header.bindingEpoch) continue;
            final LabelSnapshot.Record record = recordsByHandle.get(binding.handle);
            if (record == null || !record.shown()) {
                binding.hide();
                continue;
            }
            if (record.kind == LabelSnapshot.KIND_SCREEN) {
                final float[] translation = LabelTransform.screenTranslation(
                        record.x, record.y, safeDensity, view.getWidth(), view.getHeight());
                view.setAnimationMatrix(null);
                view.setTranslationX(translation[0] - view.getLeft());
                view.setTranslationY(translation[1] - view.getTop());
                view.setTranslationZ(0f);
                view.setVisibility(VISIBLE);
                binding.shown = true;
                binding.kind = record.kind;
                binding.pixelMatrix = null;
                binding.depth = 0f;
                binding.depthRank = 0;
                continue;
            }
            if (record.kind == LabelSnapshot.KIND_3D) {
                final float widthCss = view.getWidth() / safeDensity;
                final float heightCss = view.getHeight() / safeDensity;
                if (LabelTransform.crossesBehind(record.matrix, widthCss, heightCss)) {
                    binding.hide();
                    recordLabelCrossingHidden(1);
                    continue;
                }
                final float[] pixelMatrix = LabelTransform.pixelHomography(
                        record.matrix, view.getWidth(), view.getHeight(), safeDensity);
                if (pixelMatrix == null) {
                    binding.hide();
                    continue;
                }
                final Matrix matrix = new Matrix();
                matrix.setValues(pixelMatrix);
                view.setVisibility(VISIBLE);
                view.setTranslationX(0f);
                view.setTranslationY(0f);
                view.setAnimationMatrix(matrix);
                binding.shown = true;
                binding.kind = record.kind;
                binding.pixelMatrix = pixelMatrix;
                binding.depth = record.matrix[8];
                binding.depthRank = 0;
                if (visible3d == null) visible3d = new ArrayList<>();
                visible3d.add(binding);
                continue;
            }
            binding.hide();
        }
        if (visible3d != null) {
            visible3d.sort((left, right) ->
                    LabelTransform.compareDepth(left.depth, left.order, right.depth, right.order));
            final int count = visible3d.size();
            for (int index = 0; index < count; index++) {
                final ActiveLabelBinding binding = visible3d.get(index);
                final int rank = count - index;
                if (binding.depthRank == rank) continue;
                binding.depthRank = rank;
                final View view = binding.view();
                if (view != null) view.setTranslationZ((float) rank);
            }
        }
    }

    private void recordLabelCrossingHidden(int count) {
        final NativeHost current = host != null ? host : lastHost;
        if (current == null) return;
        try {
            current.recordLabelCrossingHidden(count);
        } catch (RuntimeException ignored) {
        }
    }

    private void recordLabelStaleDropped(int count) {
        final NativeHost current = host != null ? host : lastHost;
        if (current == null) return;
        try {
            current.recordLabelStaleDropped(count);
        } catch (RuntimeException ignored) {
        }
    }

    private void recordLabelSnapshotsDropped(int count) {
        final NativeHost current = host != null ? host : lastHost;
        if (current == null) return;
        try {
            current.recordLabelSnapshotsDropped(count);
        } catch (RuntimeException ignored) {
        }
    }

    private void recordLabelBindingCapacityDropped(int count) {
        final NativeHost current = host != null ? host : lastHost;
        if (current == null) return;
        try {
            current.recordLabelBindingCapacityDropped(count);
        } catch (RuntimeException ignored) {
        }
    }

    private void recordMessageDroppedPreStart(int count) {
        final NativeHost current = host != null ? host : lastHost;
        if (current == null) return;
        try {
            current.recordMessageDroppedPreStart(count);
        } catch (RuntimeException ignored) {
        }
    }

    private void reportMessageError(String name, IllegalArgumentException error) {
        final NativeHost current = host;
        if (current != null) {
            try {
                current.recordUiMessageError();
            } catch (RuntimeException ignored) {
            }
        }
        logOnce(
                "message:" + name + ":" + error.getMessage(),
                "dropped invalid UI message \"" + name + "\": " + error.getMessage());
    }

    private void logOnce(String key, String message) {
        if (!loggedErrors.add(key)) return;
        Log.w(TAG, message);
    }

    private static void requireMainThread() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            throw new IllegalStateException("scene view calls must run on the UI thread");
        }
    }

    private static boolean canReceive(View child) {
        return child != null
                && child.getVisibility() == VISIBLE
                && child.isEnabled()
                && child.getAlpha() > 0f;
    }

    private final class LabelLayer extends FrameLayout {
        private final IdentityHashMap<View, ActiveLabelBinding> owners = new IdentityHashMap<>();
        private View activeTarget;

        LabelLayer(Context context) {
            super(context);
        }

        void addLabel(
                View view, ViewGroup.LayoutParams existing, ActiveLabelBinding binding) {
            owners.put(view, binding);
            final int width = existing == null ? LayoutParams.WRAP_CONTENT : existing.width;
            final int height = existing == null ? LayoutParams.WRAP_CONTENT : existing.height;
            addView(view, new FrameLayout.LayoutParams(width, height));
        }

        void removeLabel(View view) {
            owners.remove(view);
            removeView(view);
        }

        boolean isTouchable(View view) {
            final ActiveLabelBinding binding = owners.get(view);
            return binding != null && binding.touchable;
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent event) {
            final int action = event.getActionMasked();
            if (activeTarget != null) {
                final View target = activeTarget;
                final ActiveLabelBinding binding = owners.get(target);
                if (binding == null || !canReceive(target)) {
                    activeTarget = null;
                    return false;
                }
                final MotionEvent copy = transformEvent(event, binding, target);
                target.dispatchTouchEvent(copy);
                copy.recycle();
                if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                    activeTarget = null;
                }
                return true;
            }
            if (action != MotionEvent.ACTION_DOWN && action != MotionEvent.ACTION_POINTER_DOWN) {
                return false;
            }
            final float[] local = new float[2];
            View chosen = null;
            ActiveLabelBinding chosenBinding = null;
            for (int index = getChildCount() - 1; index >= 0; index--) {
                final View child = getChildAt(index);
                final ActiveLabelBinding binding = owners.get(child);
                if (binding == null
                        || !binding.touchable
                        || !canReceive(child)
                        || !pointInLabel(binding, child, event.getX(), event.getY(), local)) {
                    continue;
                }
                if (chosenBinding == null || binding.depthRank > chosenBinding.depthRank) {
                    chosen = child;
                    chosenBinding = binding;
                }
            }
            if (chosen != null) {
                final MotionEvent copy = transformEvent(event, chosenBinding, chosen);
                final boolean handled = chosen.dispatchTouchEvent(copy);
                copy.recycle();
                if (handled) {
                    activeTarget = chosen;
                    return true;
                }
            }
            return false;
        }

        private boolean pointInLabel(
                ActiveLabelBinding binding,
                View view,
                float x,
                float y,
                float[] out) {
            float localX = x + getScrollX() - view.getLeft();
            float localY = y + getScrollY() - view.getTop();
            if (binding.kind == LabelSnapshot.KIND_3D && binding.pixelMatrix != null) {
                final float[] point = new float[2];
                if (!LabelTransform.inverseHomographyPoint(
                        binding.pixelMatrix, localX, localY, point)) {
                    return false;
                }
                localX = point[0];
                localY = point[1];
            } else {
                localX -= view.getTranslationX();
                localY -= view.getTranslationY();
            }
            out[0] = localX;
            out[1] = localY;
            return localX >= 0f
                    && localY >= 0f
                    && localX < view.getWidth()
                    && localY < view.getHeight();
        }

        private MotionEvent transformEvent(
                MotionEvent event, ActiveLabelBinding binding, View view) {
            final MotionEvent copy = MotionEvent.obtain(event);
            copy.offsetLocation(
                    getScrollX() - view.getLeft(), getScrollY() - view.getTop());
            if (binding.kind == LabelSnapshot.KIND_3D && binding.pixelMatrix != null) {
                final Matrix matrix = new Matrix();
                matrix.setValues(binding.pixelMatrix);
                final Matrix inverse = new Matrix();
                if (matrix.invert(inverse)) copy.transform(inverse);
            } else {
                copy.offsetLocation(-view.getTranslationX(), -view.getTranslationY());
            }
            return copy;
        }
    }

    private static final class TouchableOverlayLayer extends FrameLayout {
        private final IdentityHashMap<View, Boolean> touchableViews = new IdentityHashMap<>();
        private View activeTarget;

        TouchableOverlayLayer(Context context) {
            super(context);
        }

        void setTouchable(View view, boolean touchable) {
            if (view == null) throw new IllegalArgumentException("a view is required");
            touchableViews.put(view, touchable);
        }

        boolean isTouchable(View view) {
            View current = view;
            while (current != null && current != this) {
                final Boolean flag = touchableViews.get(current);
                if (flag != null) return flag;
                final ViewGroup parent = current.getParent() instanceof ViewGroup
                        ? (ViewGroup) current.getParent()
                        : null;
                if (parent == this) break;
                current = parent;
            }
            return false;
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent event) {
            final int action = event.getActionMasked();
            if (activeTarget != null) {
                final View target = activeTarget;
                final MotionEvent copy = transformEvent(event, target);
                target.dispatchTouchEvent(copy);
                copy.recycle();
                if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                    activeTarget = null;
                }
                return true;
            }
            if (action != MotionEvent.ACTION_DOWN && action != MotionEvent.ACTION_POINTER_DOWN) {
                return false;
            }
            for (int index = getChildCount() - 1; index >= 0; index--) {
                final View child = getChildAt(index);
                if (!canReceive(child) || !isTouchable(child) || !pointInChild(child, event)) {
                    continue;
                }
                final MotionEvent copy = transformEvent(event, child);
                final boolean handled = child.dispatchTouchEvent(copy);
                copy.recycle();
                if (handled) {
                    activeTarget = child;
                    return true;
                }
            }
            return false;
        }

        private boolean pointInChild(View child, MotionEvent event) {
            float x = event.getX() + getScrollX() - child.getLeft();
            float y = event.getY() + getScrollY() - child.getTop();
            final Matrix matrix = child.getMatrix();
            if (!matrix.isIdentity()) {
                final Matrix inverse = new Matrix();
                if (!matrix.invert(inverse)) return false;
                final float[] point = {x, y};
                inverse.mapPoints(point);
                x = point[0];
                y = point[1];
            }
            return x >= 0f && y >= 0f && x < child.getWidth() && y < child.getHeight();
        }

        private MotionEvent transformEvent(MotionEvent event, View child) {
            final MotionEvent copy = MotionEvent.obtain(event);
            copy.offsetLocation(
                    getScrollX() - child.getLeft(), getScrollY() - child.getTop());
            final Matrix matrix = child.getMatrix();
            if (!matrix.isIdentity()) {
                final Matrix inverse = new Matrix();
                if (matrix.invert(inverse)) copy.transform(inverse);
            }
            return copy;
        }
    }
}
