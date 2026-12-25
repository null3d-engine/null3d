package dev.null3d.nativehost;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Matrix;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.util.TypedValue;
import android.view.Choreographer;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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

    /** The engine's code at the start of one of its errors. */
    private static final Pattern ERROR_CODE = Pattern.compile("\\bE\\d{4}(?=:)");
    /** Vulkan 1.1, as Android writes versions. */
    private static final int VULKAN_1_1 = 0x0040_1000;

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
        /**
         * The quality preset that the engine runs. Empty lets the engine choose from the device, as it
         * does on the web.
         */
        public String preset = "";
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
        final float[] pixelMatrixBuffer = new float[9];
        final Matrix animationMatrix = new Matrix();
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
    /** The text that tells the player why there is no scene, while it shows. */
    private ScrollView failureView;
    private final PointerOwnership<View> touchOwners = new PointerOwnership<>();
    private boolean sceneInterception;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final NativeMessageQueue messages = new NativeMessageQueue();
    private final Set<String> loggedErrors = new HashSet<>();
    private final Map<Integer, ActiveLabelBinding> bindingsByHandle = new HashMap<>();
    private final Map<String, ActiveLabelBinding> bindingsById = new HashMap<>();
    private final IdentityHashMap<View, ActiveLabelBinding> bindingsByView =
            new IdentityHashMap<>();
    private final ArrayList<ActiveLabelBinding> bindingList = new ArrayList<>();
    private static final int RECORD_TABLE_SIZE = 2048;
    private static final int RECORD_TABLE_MASK = RECORD_TABLE_SIZE - 1;
    private final int[] recordTableStamps = new int[RECORD_TABLE_SIZE];
    private final int[] recordTableKeys = new int[RECORD_TABLE_SIZE];
    private final int[] recordTableValues = new int[RECORD_TABLE_SIZE];
    private int recordTableGeneration;
    private final LabelSnapshot.Reader labelFrameReader = new LabelSnapshot.Reader();
    private final ActiveLabelBinding[] visible3dBindings =
            new ActiveLabelBinding[MAX_LABEL_BINDINGS];
    private final float[] translationScratch = new float[2];
    private final Object labelFrameLock = new Object();

    private NativeHost host;
    private NativeHost lastHost;
    private volatile long uiGeneration;
    private boolean uiDetached;
    private boolean hostClosing;
    private boolean sketchStopped;
    private int bindingEpoch;
    private int bindingOrder;
    private int lastAppliedEpoch;
    private boolean hasAppliedFrame;
    int lastAppliedFrame;
    private boolean lastLabelValid;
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
    private final Runnable scheduleLabelFrameApplyRunnable = this::scheduleLabelFrameApply;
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

    /**
     * Ends the sketch and closes its host off the UI thread. Then it unbinds the host and runs the
     * callback on the UI thread. Until the host has closed, the messages of the sketch still reach
     * their listeners, also when the view has left its window, so a game can save when the player
     * leaves. An activity that finishes calls this from its last pause, because Android can send
     * onDestroy ten seconds later, and a new opening of the game waits for the close.
     */
    public void closeHost(NativeHost closing, Runnable closed) {
        requireMainThread();
        if (closing == null || closed == null) {
            throw new IllegalArgumentException("a host and a callback are required");
        }
        if (hostClosing) throw new IllegalStateException("the host is already closing");
        hostClosing = true;
        closing.leave();
        cancelStart("the scene closed");
        sceneView.releaseInput();
        // The system may take the window back before the script has ended.
        closing.releaseSurface();
        new Thread(
                        () -> {
                            closing.close();
                            main.post(
                                    () -> {
                                        hostClosing = false;
                                        if (host == closing) unbindHost();
                                        closed.run();
                                    });
                        },
                        "null3d-close-host")
                .start();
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
        hideFailure();
        final int token = nextStartToken();
        currentStartToken = token;
        currentStartCallback = callback;
        sketchState = SKETCH_STARTING;
        sketchStopped = false;
        if (!reportsVulkan()) {
            // Some drivers below Vulkan 1.1 end the app inside the first question that the host asks
            // them, so the host asks none here.
            onStartResult(token, false, "this device does not report Vulkan 1.1");
            return;
        }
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
        cancelOwnedPointers();
        sceneView.onActivityPaused();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus) cancelOwnedPointers();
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
            bindingList.remove(replacing);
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
        bindingList.add(binding);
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
            bindingList.remove(binding);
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
        bindingList.remove(binding);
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
            for (int index = 0; index < bindingList.size(); index++) {
                bindingList.get(index).detach();
            }
            bindingsByHandle.clear();
            bindingsById.clear();
            bindingsByView.clear();
            bindingList.clear();
            bindingEpoch++;
            if (notifyJs && current != null && token > 0) {
                try {
                    current.emitLabelBinding(token, 0, bindingEpoch, OP_DETACH, "");
                } catch (RuntimeException ignored) {
                }
            }
        }
        lastAppliedEpoch = 0;
        hasAppliedFrame = false;
        lastAppliedFrame = 0;
        lastLabelValid = false;
    }

    private void clearLabelsLocally() {
        if (!bindingsByHandle.isEmpty()) {
            for (int index = 0; index < bindingList.size(); index++) {
                bindingList.get(index).detach();
            }
            bindingsByHandle.clear();
            bindingsById.clear();
            bindingsByView.clear();
            bindingList.clear();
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
        lastAppliedEpoch = 0;
        hasAppliedFrame = false;
        lastAppliedFrame = 0;
        lastLabelValid = false;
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
        if (schedule) main.post(scheduleLabelFrameApplyRunnable);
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
            Log.e(TAG, startFailureLog(Build.MODEL, error));
            showFailure(startFailureMessage(reportsVulkan()), errorCode(error));
            if (callback != null) {
                callback.onError(
                        error == null || error.isEmpty()
                                ? "the sketch did not start"
                                : error);
            }
        });
    }

    /** True when the device's maker declares a driver with Vulkan 1.1, as the store's filter asks. */
    private boolean reportsVulkan() {
        return getContext()
                .getPackageManager()
                .hasSystemFeature(PackageManager.FEATURE_VULKAN_HARDWARE_VERSION, VULKAN_1_1);
    }

    /** The engine's code in an error, or an empty text when it has none. */
    static String errorCode(String error) {
        final Matcher code = ERROR_CODE.matcher(error == null ? "" : error);
        return code.find() ? code.group() : "";
    }

    /** The text resource of a start that failed: the no-Vulkan text below 1.1, else the start text. */
    static int startFailureMessage(boolean reportsVulkan) {
        return reportsVulkan ? R.string.null3d_start_failed : R.string.null3d_no_vulkan;
    }

    /** The text resource of a stop: the too-heavy text with its cause, else the stopped text. */
    static int stopFailureMessage(boolean tooHeavy) {
        return tooHeavy ? R.string.null3d_too_heavy : R.string.null3d_stopped;
    }

    /** The words of a failure text, with the engine's code in brackets when the error has one. */
    static String failureText(CharSequence words, String code) {
        return code.isEmpty() ? words.toString() : words + " (" + code + ")";
    }

    /** The log line of a start that failed. */
    static String startFailureLog(String model, String error) {
        return "NULL3D_START_FAILED on " + model + ": " + error;
    }

    /** The log line of a game that named its scene too heavy. */
    static String tooHeavyLog(String model) {
        return "NULL3D_SCENE_TOO_HEAVY on " + model;
    }

    /** The log line of a stop with a failure, or null when the stop reports none. */
    static String stopLog(String model, String failure, boolean tooHeavy) {
        if (failure == null || failure.isEmpty()) return null;
        return (tooHeavy ? "NULL3D_SCENE_TOO_HEAVY on " : "NULL3D_SCENE_STOPPED on ")
                + model
                + ": "
                + failure;
    }

    /** Whether a failure text has the Close button, which needs an activity to end. */
    static boolean addsCloseButton(boolean hasActivity) {
        return hasActivity;
    }

    /**
     * Stops the scene and tells the player that this device is too weak for it. A game calls this
     * when its lightest form is still too heavy, as the engine measures it. The next start takes the
     * text away.
     */
    public void showTooHeavy() {
        requireMainThread();
        Log.e(TAG, tooHeavyLog(Build.MODEL));
        // The text comes first, because the GPU can need seconds to end what it draws.
        showFailure(stopFailureMessage(true), "");
        stopSketch(
                new StopCallback() {
                    @Override
                    public void onStopped() {}

                    @Override
                    public void onError(String message) {
                        Log.w(TAG, "the scene that is too heavy did not stop: " + message);
                    }
                });
    }

    /**
     * Shows a text in place of the scene, below the app's own overlay, until the next start. The text
     * ends with the engine's code when the error has one, which a player can report. It has a Close
     * button that ends the app when the view sits in an activity's window. An app that shows its own
     * message leaves the string resource empty.
     */
    private void showFailure(int message, String code) {
        if (failureView != null) return;
        final CharSequence words = getContext().getText(message);
        if (words.length() == 0) return;
        final TextView text = new TextView(getContext());
        final int space =
                (int)
                        TypedValue.applyDimension(
                                TypedValue.COMPLEX_UNIT_DIP,
                                24,
                                getResources().getDisplayMetrics());
        text.setText(failureText(words, code));
        text.setTextColor(Color.WHITE);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        text.setGravity(Gravity.CENTER);
        text.setPadding(0, 0, 0, space);
        text.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        final LinearLayout column = new LinearLayout(getContext());
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);
        column.setPadding(space, space, space, space);
        column.addView(text);
        final Activity activity = activityOf((View) this);
        if (addsCloseButton(activity != null)) {
            final Button close = new Button(getContext());
            close.setText(R.string.null3d_close);
            close.setOnClickListener((button) -> activity.finishAndRemoveTask());
            column.addView(
                    close,
                    new LinearLayout.LayoutParams(
                            LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT));
        }
        // A long translation or a large font can need more room than the view has.
        final ScrollView view = new ScrollView(getContext());
        view.setBackgroundColor(Color.BLACK);
        view.setFillViewport(true);
        view.addView(column);
        addView(
                view,
                indexOfChild(overlayLayer),
                new FrameLayout.LayoutParams(
                        LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        failureView = view;
    }

    /** The activity that shows this view, through its own context or a parent's, or null. */
    private static Activity activityOf(View view) {
        for (View current = view; current != null; ) {
            final Activity activity = activityOf(current.getContext());
            if (activity != null) return activity;
            final ViewParent parent = current.getParent();
            current = parent instanceof View ? (View) parent : null;
        }
        return null;
    }

    /** The activity that shows a view of this context, or null when no activity does. */
    private static Activity activityOf(Context context) {
        while (context instanceof ContextWrapper) {
            if (context instanceof Activity) return (Activity) context;
            context = ((ContextWrapper) context).getBaseContext();
        }
        return null;
    }

    private void hideFailure() {
        if (failureView == null) return;
        if (touchOwners.idBitsFor(failureView) != 0) cancelOwnedPointers();
        removeView(failureView);
        failureView = null;
    }

    @Override
    public void onSketchStopped(String failure, boolean tooHeavy) {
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
            final String line = stopLog(Build.MODEL, failure, tooHeavy);
            if (line == null) return;
            Log.e(TAG, line);
            showFailure(stopFailureMessage(tooHeavy), tooHeavy ? "" : errorCode(failure));
        });
    }

    /** A copy of the last parsed label snapshot, for label-sink tests. */
    LabelSnapshot.Snapshot lastLabelSnapshot() {
        if (!lastLabelValid) return null;
        return LabelSnapshot.fromReader(labelFrameReader);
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
    public boolean dispatchTouchEvent(MotionEvent event) {
        final int action = event.getActionMasked();
        final int actionIndex = event.getActionIndex();
        final int pointerCount = event.getPointerCount();
        final int actionPointerId = event.getPointerId(actionIndex);
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN) {
            final float x = event.getX(actionIndex);
            final float y = event.getY(actionIndex);
            final View[] candidates = new View[] {overlayLayer, failureView, labelLayer, sceneView};
            for (View candidate : candidates) {
                if (candidate == null) continue;
                if (candidate == overlayLayer && !overlayLayer.acceptsTouchAt(x, y)) continue;
                if (candidate == labelLayer && !labelLayer.acceptsTouchAt(x, y)) continue;
                if (candidate == sceneView && !pointInView(candidate, x, y)) continue;
                final ArrayList<Integer> indexList = new ArrayList<>();
                for (int index = 0; index < pointerCount; index++) {
                    if (index == actionIndex
                            || touchOwners.ownerOf(event.getPointerId(index)) == candidate) {
                        indexList.add(index);
                    }
                }
                if (indexList.isEmpty()) continue;
                final int[] indices = toIndices(indexList);
                final boolean ownedBefore = touchOwners.idBitsFor(candidate) != 0;
                if (dispatchToChild(candidate, event, indices, actionIndex, ownedBefore)) {
                    touchOwners.claim(actionPointerId, candidate);
                    updateSceneInterception();
                    return true;
                }
            }
            return false;
        }
        if (action == MotionEvent.ACTION_MOVE
                || action == MotionEvent.ACTION_POINTER_UP
                || action == MotionEvent.ACTION_UP
                || action == MotionEvent.ACTION_CANCEL) {
            final LinkedHashMap<View, ArrayList<Integer>> groups = new LinkedHashMap<>();
            for (int index = 0; index < pointerCount; index++) {
                final View owner = touchOwners.ownerOf(event.getPointerId(index));
                if (owner == null) continue;
                ArrayList<Integer> indices = groups.get(owner);
                if (indices == null) {
                    indices = new ArrayList<>();
                    groups.put(owner, indices);
                }
                indices.add(index);
            }
            if (groups.isEmpty()) return false;
            boolean anyDispatched = false;
            for (Map.Entry<View, ArrayList<Integer>> group : groups.entrySet()) {
                dispatchToChild(
                        group.getKey(), event, toIndices(group.getValue()), actionIndex, true);
                anyDispatched = true;
            }
            if (action == MotionEvent.ACTION_CANCEL) {
                touchOwners.clear();
            } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP) {
                touchOwners.release(actionPointerId);
            }
            updateSceneInterception();
            return anyDispatched;
        }
        return super.dispatchTouchEvent(event);
    }

    /** Tells ancestors not to intercept while the scene owns any pointer. */
    private void updateSceneInterception() {
        final boolean owned = touchOwners.idBitsFor(sceneView) != 0;
        if (owned == sceneInterception) return;
        sceneInterception = owned;
        final ViewParent parent = getParent();
        if (parent != null) parent.requestDisallowInterceptTouchEvent(owned);
    }

    /** Cancels every owned pointer in the overlay, label and scene layers. */
    private void cancelOwnedPointers() {
        if (!touchOwners.isEmpty()) {
            final MotionEvent cancel = TouchSubset.cancel(touchOwners.pointerIds());
            if (cancel != null) {
                try {
                    dispatchTouchEvent(cancel);
                } finally {
                    cancel.recycle();
                }
            }
        }
        overlayLayer.cancelAllPointers();
        labelLayer.cancelAllPointers();
        touchOwners.clear();
        updateSceneInterception();
    }

    private boolean dispatchToChild(
            View child, MotionEvent event, int[] indices, int actionIndex, boolean ownedBefore) {
        final MotionEvent copy;
        if (indices.length == event.getPointerCount()) {
            copy = MotionEvent.obtain(event);
        } else {
            copy =
                    TouchSubset.create(
                            event,
                            indices,
                            actionIndex,
                            event.getActionMasked(),
                            ownedBefore);
        }
        copy.offsetLocation(-child.getLeft(), -child.getTop());
        try {
            return child.dispatchTouchEvent(copy);
        } finally {
            copy.recycle();
        }
    }

    private static int[] toIndices(List<Integer> indices) {
        final int[] array = new int[indices.size()];
        for (int k = 0; k < array.length; k++) array[k] = indices.get(k);
        return array;
    }

    private static boolean pointInView(View view, float x, float y) {
        if (view.getVisibility() != VISIBLE) return false;
        final float localX = x - view.getLeft();
        final float localY = y - view.getTop();
        return localX >= 0f
                && localY >= 0f
                && localX < view.getWidth()
                && localY < view.getHeight();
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
        cancelOwnedPointers();
        if (!hostClosing) {
            uiDetached = true;
            cancelStart("the scene view detached");
            final NativeHost current = host;
            if (current != null) clearUiState(current, true);
        }
        super.onDetachedFromWindow();
    }

    private void clearUiState(NativeHost current, boolean detachBridge) {
        cancelOwnedPointers();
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
        try {
            labelFrameReader.parse(bytes);
            if (labelFrameReader.viewToken != token
                    || labelFrameReader.presentedFrame != presentedFrame
                    || labelFrameReader.bindingEpoch != bindingEpoch) {
                throw new IllegalArgumentException("label frame header does not match its arguments");
            }
        } catch (IllegalArgumentException error) {
            lastLabelValid = false;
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
            lastLabelValid = false;
            recordLabelStaleDropped(1);
            return;
        }
        lastLabelValid = true;
        applyParsedLabelSnapshot(labelFrameReader);
    }

    void applyParsedLabelSnapshot(LabelSnapshot.Reader snapshot) {
        if (snapshot.bindingEpoch < lastAppliedEpoch) {
            recordLabelStaleDropped(1);
            return;
        }
        if (hasAppliedFrame
                && !LabelTransform.frameAfter(snapshot.presentedFrame, lastAppliedFrame)) {
            recordLabelStaleDropped(1);
            return;
        }
        lastAppliedEpoch = snapshot.bindingEpoch;
        lastAppliedFrame = snapshot.presentedFrame;
        hasAppliedFrame = true;
        indexRecords(snapshot);
        int visible3dCount = 0;
        final NativeHost current = host;
        final float density = current == null ? 1f : current.devicePixelRatio();
        final float safeDensity = density > 0f && Float.isFinite(density) ? density : 1f;
        for (int bindingIndex = 0; bindingIndex < bindingList.size(); bindingIndex++) {
            final ActiveLabelBinding binding = bindingList.get(bindingIndex);
            final View view = binding.view();
            if (view == null) continue;
            if (binding.epoch > snapshot.bindingEpoch) continue;
            final int recordIndex = recordIndex(snapshot, binding.handle);
            if (recordIndex < 0) {
                binding.hide();
                continue;
            }
            final int kind = snapshot.kinds[recordIndex] & 0xff;
            final int flags = snapshot.flags[recordIndex] & 0xff;
            final boolean shown = kind != LabelSnapshot.KIND_HIDDEN
                    && (flags & LabelSnapshot.FLAG_SHOWN) != 0;
            if (!shown) {
                binding.hide();
                continue;
            }
            if (kind == LabelSnapshot.KIND_SCREEN) {
                LabelTransform.screenTranslation(
                        snapshot.xs[recordIndex],
                        snapshot.ys[recordIndex],
                        safeDensity,
                        view.getWidth(),
                        view.getHeight(),
                        translationScratch);
                view.setAnimationMatrix(null);
                view.setTranslationX(translationScratch[0] - view.getLeft());
                view.setTranslationY(translationScratch[1] - view.getTop());
                view.setTranslationZ(0f);
                view.setVisibility(VISIBLE);
                binding.shown = true;
                binding.kind = kind;
                binding.pixelMatrix = null;
                binding.depth = 0f;
                binding.depthRank = 0;
                continue;
            }
            if (kind == LabelSnapshot.KIND_3D) {
                final int matrixOffset = recordIndex * 9;
                final float widthCss = view.getWidth() / safeDensity;
                final float heightCss = view.getHeight() / safeDensity;
                if (LabelTransform.crossesBehind(
                        snapshot.matrices, matrixOffset, widthCss, heightCss)) {
                    binding.hide();
                    recordLabelCrossingHidden(1);
                    continue;
                }
                if (!LabelTransform.pixelHomography(
                        snapshot.matrices,
                        matrixOffset,
                        view.getWidth(),
                        view.getHeight(),
                        safeDensity,
                        binding.pixelMatrixBuffer)) {
                    binding.hide();
                    continue;
                }
                binding.animationMatrix.setValues(binding.pixelMatrixBuffer);
                view.setVisibility(VISIBLE);
                view.setTranslationX(0f);
                view.setTranslationY(0f);
                view.setAnimationMatrix(binding.animationMatrix);
                binding.shown = true;
                binding.kind = kind;
                binding.pixelMatrix = binding.pixelMatrixBuffer;
                binding.depth = snapshot.matrices[matrixOffset + 8];
                binding.depthRank = 0;
                visible3dBindings[visible3dCount++] = binding;
                continue;
            }
            binding.hide();
        }
        if (visible3dCount > 0) {
            sortVisible3dBindings(visible3dBindings, visible3dCount);
            for (int index = 0; index < visible3dCount; index++) {
                final ActiveLabelBinding binding = visible3dBindings[index];
                final int rank = visible3dCount - index;
                if (binding.depthRank == rank) continue;
                binding.depthRank = rank;
                final View view = binding.view();
                if (view != null) view.setTranslationZ((float) rank);
            }
        }
    }

    private void indexRecords(LabelSnapshot.Reader snapshot) {
        int generation = recordTableGeneration + 1;
        if (generation == 0) {
            Arrays.fill(recordTableStamps, 0);
            generation = 1;
        }
        recordTableGeneration = generation;
        for (int index = 0; index < snapshot.recordCount; index++) {
            final int handle = snapshot.handles[index];
            int slot = mixRecordHandle(handle) & RECORD_TABLE_MASK;
            while (recordTableStamps[slot] == generation
                    && recordTableKeys[slot] != handle) {
                slot = (slot + 1) & RECORD_TABLE_MASK;
            }
            recordTableStamps[slot] = generation;
            recordTableKeys[slot] = handle;
            recordTableValues[slot] = index;
        }
    }

    private int recordIndex(LabelSnapshot.Reader snapshot, int handle) {
        final int generation = recordTableGeneration;
        int slot = mixRecordHandle(handle) & RECORD_TABLE_MASK;
        while (recordTableStamps[slot] == generation) {
            if (recordTableKeys[slot] == handle) return recordTableValues[slot];
            slot = (slot + 1) & RECORD_TABLE_MASK;
        }
        return -1;
    }

    private static int mixRecordHandle(int value) {
        value ^= value >>> 16;
        value *= 0x7feb352d;
        value ^= value >>> 15;
        return value;
    }

    private static int compareVisible3d(ActiveLabelBinding left, ActiveLabelBinding right) {
        return LabelTransform.compareDepth(left.depth, left.order, right.depth, right.order);
    }

    private static void sortVisible3dBindings(ActiveLabelBinding[] items, int count) {
        for (int index = (count >>> 1) - 1; index >= 0; index--) {
            siftDown(items, index, count);
        }
        for (int end = count - 1; end > 0; end--) {
            final ActiveLabelBinding swap = items[0];
            items[0] = items[end];
            items[end] = swap;
            siftDown(items, 0, end);
        }
    }

    private static void siftDown(ActiveLabelBinding[] items, int root, int count) {
        for (;;) {
            final int left = (root << 1) + 1;
            if (left >= count) return;
            int largest = root;
            if (compareVisible3d(items[largest], items[left]) < 0) largest = left;
            final int right = left + 1;
            if (right < count && compareVisible3d(items[largest], items[right]) < 0) {
                largest = right;
            }
            if (largest == root) return;
            final ActiveLabelBinding swap = items[root];
            items[root] = items[largest];
            items[largest] = swap;
            root = largest;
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
        private final PointerOwnership<View> pointerOwners = new PointerOwnership<>();

        LabelLayer(Context context) {
            super(context);
            setMotionEventSplittingEnabled(true);
        }

        void addLabel(
                View view, ViewGroup.LayoutParams existing, ActiveLabelBinding binding) {
            owners.put(view, binding);
            final int width = existing == null ? LayoutParams.WRAP_CONTENT : existing.width;
            final int height = existing == null ? LayoutParams.WRAP_CONTENT : existing.height;
            addView(view, new FrameLayout.LayoutParams(width, height));
        }

        void removeLabel(View view) {
            final List<Integer> owned = pointerOwners.releaseTarget(view);
            cancelTarget(view, owned);
            owners.remove(view);
            removeView(view);
        }

        boolean isTouchable(View view) {
            final ActiveLabelBinding binding = owners.get(view);
            return binding != null && binding.touchable;
        }

        boolean acceptsTouchAt(float x, float y) {
            return findLabelAt(x, y) != null;
        }

        private View findLabelAt(float x, float y) {
            View chosen = null;
            ActiveLabelBinding chosenBinding = null;
            for (int index = getChildCount() - 1; index >= 0; index--) {
                final View child = getChildAt(index);
                final ActiveLabelBinding binding = owners.get(child);
                if (binding == null
                        || !binding.touchable
                        || !canReceive(child)
                        || !pointInLabel(binding, child, x, y)) {
                    continue;
                }
                if (chosenBinding == null || binding.depthRank > chosenBinding.depthRank) {
                    chosen = child;
                    chosenBinding = binding;
                }
            }
            return chosen;
        }

        private boolean ownsUsableTarget(View target) {
            final ActiveLabelBinding binding = owners.get(target);
            return binding != null && binding.touchable && canReceive(target);
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent event) {
            final int action = event.getActionMasked();
            final int actionIndex = event.getActionIndex();
            final int pointerCount = event.getPointerCount();
            final int actionPointerId = event.getPointerId(actionIndex);
            final boolean downAction =
                    action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN;
            final LinkedHashMap<View, ArrayList<Integer>> groups = new LinkedHashMap<>();
            View downTarget = null;
            if (downAction) {
                downTarget = findLabelAt(event.getX(actionIndex), event.getY(actionIndex));
            }
            final LinkedHashMap<View, ArrayList<Integer>> cancelled = new LinkedHashMap<>();
            for (int index = 0; index < pointerCount; index++) {
                final int pointerId = event.getPointerId(index);
                final View target;
                if (downAction && index == actionIndex) {
                    target = downTarget;
                } else {
                    target = pointerOwners.ownerOf(pointerId);
                }
                if (target == null) continue;
                if (!ownsUsableTarget(target)) {
                    // A label that left the gesture is cancelled, never reassigned to the scene.
                    pointerOwners.release(pointerId);
                    ArrayList<Integer> ids = cancelled.get(target);
                    if (ids == null) {
                        ids = new ArrayList<>();
                        cancelled.put(target, ids);
                    }
                    ids.add(pointerId);
                    continue;
                }
                ArrayList<Integer> indices = groups.get(target);
                if (indices == null) {
                    indices = new ArrayList<>();
                    groups.put(target, indices);
                }
                indices.add(index);
            }
            for (Map.Entry<View, ArrayList<Integer>> entry : cancelled.entrySet()) {
                cancelTarget(entry.getKey(), entry.getValue());
            }
            if (action == MotionEvent.ACTION_CANCEL) {
                for (Map.Entry<View, ArrayList<Integer>> group : groups.entrySet()) {
                    dispatchSubset(
                            event,
                            group.getKey(),
                            toIndices(group.getValue()),
                            actionIndex,
                            true);
                }
                pointerOwners.clear();
                return !groups.isEmpty();
            }
            if (downAction) {
                if (downTarget == null) return false;
                final ArrayList<Integer> groupIndices = groups.get(downTarget);
                if (groupIndices == null) return false;
                final boolean ownedBefore = pointerOwners.idBitsFor(downTarget) != 0;
                final boolean handled =
                        dispatchSubset(
                                event,
                                downTarget,
                                toIndices(groupIndices),
                                actionIndex,
                                ownedBefore);
                if (handled) pointerOwners.claim(actionPointerId, downTarget);
                return handled;
            }
            if (action != MotionEvent.ACTION_MOVE
                    && action != MotionEvent.ACTION_POINTER_UP
                    && action != MotionEvent.ACTION_UP) {
                return false;
            }
            boolean dispatched = false;
            for (Map.Entry<View, ArrayList<Integer>> group : groups.entrySet()) {
                dispatchSubset(
                        event,
                        group.getKey(),
                        toIndices(group.getValue()),
                        actionIndex,
                        true);
                dispatched = true;
            }
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP) {
                pointerOwners.release(actionPointerId);
            }
            return dispatched;
        }

        void cancelAllPointers() {
            final List<Integer> ids = pointerOwners.pointerIds();
            if (ids.isEmpty()) return;
            final MotionEvent cancel = TouchSubset.cancel(ids);
            if (cancel != null) {
                try {
                    dispatchTouchEvent(cancel);
                } finally {
                    cancel.recycle();
                }
            }
            pointerOwners.clear();
        }

        private void cancelTarget(View target, List<Integer> pointerIds) {
            if (target == null || pointerIds == null || pointerIds.isEmpty()) return;
            final ActiveLabelBinding binding = owners.get(target);
            if (binding == null) return;
            final MotionEvent cancel = TouchSubset.cancel(pointerIds);
            if (cancel == null) return;
            try {
                transformForLabel(cancel, binding, target);
                target.dispatchTouchEvent(cancel);
            } finally {
                cancel.recycle();
            }
        }

        private void transformForLabel(
                MotionEvent copy, ActiveLabelBinding binding, View target) {
            copy.offsetLocation(getScrollX() - target.getLeft(), getScrollY() - target.getTop());
            if (binding.kind == LabelSnapshot.KIND_3D && binding.pixelMatrix != null) {
                final Matrix matrix = new Matrix();
                matrix.setValues(binding.pixelMatrix);
                final Matrix inverse = new Matrix();
                if (matrix.invert(inverse)) copy.transform(inverse);
            } else {
                copy.offsetLocation(-target.getTranslationX(), -target.getTranslationY());
            }
        }

        private boolean dispatchSubset(
                MotionEvent event,
                View target,
                int[] indices,
                int actionIndex,
                boolean ownedBefore) {
            final ActiveLabelBinding binding = owners.get(target);
            if (binding == null) return false;
            final MotionEvent copy;
            if (indices.length == event.getPointerCount()) {
                copy = MotionEvent.obtain(event);
            } else {
                copy =
                        TouchSubset.create(
                                event,
                                indices,
                                actionIndex,
                                event.getActionMasked(),
                                ownedBefore);
            }
            transformForLabel(copy, binding, target);
            try {
                return target.dispatchTouchEvent(copy);
            } finally {
                copy.recycle();
            }
        }

        private boolean pointInLabel(
                ActiveLabelBinding binding, View view, float x, float y) {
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
            return localX >= 0f
                    && localY >= 0f
                    && localX < view.getWidth()
                    && localY < view.getHeight();
        }
    }

    private static final class TouchableOverlayLayer extends FrameLayout {
        private final IdentityHashMap<View, Boolean> touchableViews = new IdentityHashMap<>();
        private final PointerOwnership<View> pointerOwners = new PointerOwnership<>();

        TouchableOverlayLayer(Context context) {
            super(context);
            setMotionEventSplittingEnabled(true);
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

        boolean acceptsTouchAt(float x, float y) {
            return findTouchableChild(x, y) != null;
        }

        private View findTouchableChild(float x, float y) {
            for (int index = getChildCount() - 1; index >= 0; index--) {
                final View child = getChildAt(index);
                if (!canReceive(child) || !isTouchable(child) || !pointInChild(child, x, y)) {
                    continue;
                }
                return child;
            }
            return null;
        }

        private boolean ownsUsableTarget(View target) {
            return target != null && isTouchable(target) && canReceive(target);
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent event) {
            final int action = event.getActionMasked();
            final int actionIndex = event.getActionIndex();
            final int pointerCount = event.getPointerCount();
            final int actionPointerId = event.getPointerId(actionIndex);
            final boolean downAction =
                    action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN;
            final LinkedHashMap<View, ArrayList<Integer>> groups = new LinkedHashMap<>();
            View downTarget = null;
            if (downAction) {
                downTarget =
                        findTouchableChild(event.getX(actionIndex), event.getY(actionIndex));
            }
            final LinkedHashMap<View, ArrayList<Integer>> cancelled = new LinkedHashMap<>();
            for (int index = 0; index < pointerCount; index++) {
                final int pointerId = event.getPointerId(index);
                final View target;
                if (downAction && index == actionIndex) {
                    target = downTarget;
                } else {
                    target = pointerOwners.ownerOf(pointerId);
                }
                if (target == null) continue;
                if (!ownsUsableTarget(target)) {
                    // An overlay view that left the gesture is cancelled, never reassigned.
                    pointerOwners.release(pointerId);
                    ArrayList<Integer> ids = cancelled.get(target);
                    if (ids == null) {
                        ids = new ArrayList<>();
                        cancelled.put(target, ids);
                    }
                    ids.add(pointerId);
                    continue;
                }
                ArrayList<Integer> indices = groups.get(target);
                if (indices == null) {
                    indices = new ArrayList<>();
                    groups.put(target, indices);
                }
                indices.add(index);
            }
            for (Map.Entry<View, ArrayList<Integer>> entry : cancelled.entrySet()) {
                cancelTarget(entry.getKey(), entry.getValue());
            }
            if (action == MotionEvent.ACTION_CANCEL) {
                for (Map.Entry<View, ArrayList<Integer>> group : groups.entrySet()) {
                    dispatchSubset(
                            event,
                            group.getKey(),
                            toIndices(group.getValue()),
                            actionIndex,
                            true);
                }
                pointerOwners.clear();
                return !groups.isEmpty();
            }
            if (downAction) {
                if (downTarget == null) return false;
                final ArrayList<Integer> groupIndices = groups.get(downTarget);
                if (groupIndices == null) return false;
                final boolean ownedBefore = pointerOwners.idBitsFor(downTarget) != 0;
                final boolean handled =
                        dispatchSubset(
                                event,
                                downTarget,
                                toIndices(groupIndices),
                                actionIndex,
                                ownedBefore);
                if (handled) pointerOwners.claim(actionPointerId, downTarget);
                return handled;
            }
            if (action != MotionEvent.ACTION_MOVE
                    && action != MotionEvent.ACTION_POINTER_UP
                    && action != MotionEvent.ACTION_UP) {
                return false;
            }
            boolean dispatched = false;
            for (Map.Entry<View, ArrayList<Integer>> group : groups.entrySet()) {
                dispatchSubset(
                        event,
                        group.getKey(),
                        toIndices(group.getValue()),
                        actionIndex,
                        true);
                dispatched = true;
            }
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP) {
                pointerOwners.release(actionPointerId);
            }
            return dispatched;
        }

        void cancelAllPointers() {
            final List<Integer> ids = pointerOwners.pointerIds();
            if (ids.isEmpty()) return;
            final MotionEvent cancel = TouchSubset.cancel(ids);
            if (cancel != null) {
                try {
                    dispatchTouchEvent(cancel);
                } finally {
                    cancel.recycle();
                }
            }
            pointerOwners.clear();
        }

        private void cancelTarget(View target, List<Integer> pointerIds) {
            if (target == null || pointerIds == null || pointerIds.isEmpty()) return;
            final MotionEvent cancel = TouchSubset.cancel(pointerIds);
            if (cancel == null) return;
            try {
                transformForTarget(cancel, target);
                target.dispatchTouchEvent(cancel);
            } finally {
                cancel.recycle();
            }
        }

        private void transformForTarget(MotionEvent copy, View child) {
            final Matrix matrix = child.getMatrix();
            copy.offsetLocation(
                    getScrollX() - child.getLeft(), getScrollY() - child.getTop());
            if (!matrix.isIdentity()) {
                final Matrix inverse = new Matrix();
                if (matrix.invert(inverse)) copy.transform(inverse);
            }
        }

        private boolean dispatchSubset(
                MotionEvent event,
                View child,
                int[] indices,
                int actionIndex,
                boolean ownedBefore) {
            final int action = event.getActionMasked();
            final MotionEvent copy;
            if (indices.length == event.getPointerCount()) {
                copy = MotionEvent.obtain(event);
            } else {
                copy = TouchSubset.create(event, indices, actionIndex, action, ownedBefore);
            }
            transformForTarget(copy, child);
            try {
                return child.dispatchTouchEvent(copy);
            } finally {
                copy.recycle();
            }
        }

        private boolean pointInChild(View child, float x, float y) {
            x += getScrollX() - child.getLeft();
            y += getScrollY() - child.getTop();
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
    }
}
