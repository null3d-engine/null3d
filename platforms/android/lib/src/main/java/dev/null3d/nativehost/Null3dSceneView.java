package dev.null3d.nativehost;

import android.content.Context;
import android.graphics.Matrix;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.Set;

/**
 * The plain scene view on Android. It owns a scene SurfaceView below a click-through label layer and
 * a native component overlay, forwards view and lifecycle input through the scene surface view, and
 * carries the raw UI message endpoint and the UI bridge callbacks for one attached host.
 */
public final class Null3dSceneView extends FrameLayout implements NativeUiBridge {
    private static final String TAG = "Null3DSceneView";

    /** Receives validated sketch messages on the UI thread. */
    public interface MessageListener {
        void onMessage(String name, String json);
    }

    private final SceneSurfaceView sceneView;
    private final FrameLayout labelLayer;
    private final TouchableOverlayLayer overlayLayer;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final NativeMessageQueue messages = new NativeMessageQueue();
    private final Set<String> loggedErrors = new HashSet<>();

    private NativeHost host;
    private boolean uiDetached;
    private boolean sketchStopped;
    private long uiGeneration;
    private LabelSnapshot.Snapshot lastLabelSnapshot;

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
        labelLayer = new ClickThroughLayer(context);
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
        if (target == null) return;
        target.setUiBridge(this);
        sceneView.bindHost(target);
    }

    /** Detaches the host, releases input, and clears listeners, messages and label state. */
    public void unbindHost() {
        requireMainThread();
        final NativeHost current = host;
        if (current == null) return;
        sceneView.unbindHost();
        clearUiState(current, true);
        host = null;
    }

    /** Stops accepting UI messages, such as when a sketch start fails or stops. */
    public void setSketchStopped(boolean stopped) {
        requireMainThread();
        sketchStopped = stopped;
        if (stopped) {
            final NativeHost current = host;
            if (current != null) clearUiState(current, false);
        }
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

    /** True when a view or its overlay ancestor takes touches. */
    public boolean isTouchable(View view) {
        return overlayLayer.isTouchable(view);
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
        current.sendUiMessage(name, json);
    }

    @Override
    public void onUiMessage(String name, String json) {
        final String incomingName = name == null ? "" : name;
        final String incomingJson = json == null ? "" : json;
        final long generation = uiGeneration;
        main.post(() -> {
            if (generation != uiGeneration) return;
            handleIncomingMessage(incomingName, incomingJson);
        });
    }

    @Override
    public void onLabelFrame(int viewToken, int bindingEpoch, int presentedFrame, byte[] bytes) {
        final byte[] data = bytes == null ? new byte[0] : bytes;
        final long generation = uiGeneration;
        main.post(() -> {
            if (generation != uiGeneration) return;
            handleLabelFrame(viewToken, bindingEpoch, presentedFrame, data);
        });
    }

    @Override
    public void clearLabels(int viewToken) {
        final long generation = uiGeneration;
        main.post(() -> {
            if (generation != uiGeneration) return;
            if (viewToken == viewToken() || viewToken == 0) lastLabelSnapshot = null;
        });
    }

    /** The last parsed label snapshot, for label-sink tests and the next presentation step. */
    LabelSnapshot.Snapshot lastLabelSnapshot() {
        return lastLabelSnapshot;
    }

    SceneSurfaceView sceneSurfaceView() {
        return sceneView;
    }

    FrameLayout labelLayer() {
        return labelLayer;
    }

    FrameLayout overlayLayer() {
        return overlayLayer;
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        uiDetached = false;
        final NativeHost current = host;
        if (current != null) current.setUiBridge(this);
    }

    @Override
    protected void onDetachedFromWindow() {
        uiDetached = true;
        final NativeHost current = host;
        if (current != null) clearUiState(current, true);
        super.onDetachedFromWindow();
    }

    private void clearUiState(NativeHost current, boolean detachBridge) {
        uiGeneration++;
        final int dropped = messages.clear();
        if (dropped > 0) {
            try {
                current.recordMessageDroppedPreStart(dropped);
            } catch (RuntimeException ignored) {
            }
        }
        lastLabelSnapshot = null;
        if (detachBridge) {
            try {
                current.setUiBridge(null);
            } catch (RuntimeException ignored) {
            }
        }
    }

    private void handleIncomingMessage(String name, String json) {
        if (uiDetached || sketchStopped) return;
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

    private void handleLabelFrame(
            int token, int bindingEpoch, int presentedFrame, byte[] bytes) {
        if (uiDetached || token != viewToken()) return;
        try {
            final LabelSnapshot.Snapshot snapshot = LabelSnapshot.parse(bytes);
            if (snapshot.header.viewToken != token ||
                snapshot.header.presentedFrame != presentedFrame ||
                snapshot.header.bindingEpoch != bindingEpoch) {
                throw new IllegalArgumentException("label frame header does not match the view token");
            }
            lastLabelSnapshot = snapshot;
        } catch (IllegalArgumentException error) {
            final NativeHost current = host;
            if (current != null) {
                try {
                    current.recordLabelMalformed(1);
                } catch (RuntimeException ignored) {
                }
            }
            logOnce("label:" + error.getMessage(), "rejected invalid label frame: " + error.getMessage());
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

    private static final class ClickThroughLayer extends FrameLayout {
        ClickThroughLayer(Context context) {
            super(context);
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent event) {
            return false;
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

        private static boolean canReceive(View child) {
            return child != null
                    && child.getVisibility() == VISIBLE
                    && child.isEnabled()
                    && child.getAlpha() > 0f;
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
