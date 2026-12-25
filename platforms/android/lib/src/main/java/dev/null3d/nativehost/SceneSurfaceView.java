package dev.null3d.nativehost;

import android.content.Context;
import android.content.res.Configuration;
import android.graphics.PixelFormat;
import android.hardware.input.InputManager;
import android.os.Handler;
import android.os.Looper;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewParent;
import android.view.WindowInsets;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The scene surface view on Android. It forwards scene-owned touch, hover, wheel, key, gamepad and
 * captured pointer events to a bound native host, reports view metrics and lifecycle changes, and
 * answers pointer capture requests on the UI thread.
 */
public final class SceneSurfaceView extends SurfaceView
        implements InputManager.InputDeviceListener, View.OnCapturedPointerListener {
    private static final AtomicInteger NEXT_VIEW_TOKEN = new AtomicInteger(1);
    /** What an Activity resume should do with the scene view after its host and surface state settle. */
    public enum ResumeAction {
        NONE,
        SHOW,
        PAUSE,
    }

    public static ResumeAction resumeAction(
            boolean destroyed, boolean hasHost, boolean surfaceValid, boolean pausedHere) {
        if (destroyed) return ResumeAction.NONE;
        if (!hasHost || surfaceValid) return ResumeAction.SHOW;
        return pausedHere ? ResumeAction.PAUSE : ResumeAction.NONE;
    }

    private static final int GAMEPAD_SLOTS = 4;
    private static final int GAMEPAD_BUTTON_COUNT = 17;
    private static final int GAMEPAD_AXIS_COUNT = 4;

    private static final class GamepadState {
        final float[] buttons = new float[GAMEPAD_BUTTON_COUNT];
        final float[] axes = new float[GAMEPAD_AXIS_COUNT];
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final InputManager inputManager;
    private final int viewToken = NEXT_VIEW_TOKEN.getAndIncrement();
    private final Map<Integer, Integer> gamepadSlots = new HashMap<>();
    private final Map<Integer, GamepadState> gamepadStates = new HashMap<>();

    private NativeHost host;
    private SceneInput input;
    private float density = 1f;
    private boolean deviceListenerRegistered;
    private boolean activityPaused;
    private boolean captured;
    private boolean captureRequestPending;
    private boolean captureReleasePending;
    private int unexpectedCaptureReleases;
    private long captureRequestId = -1;
    private WindowInsets appliedInsets;

    public SceneSurfaceView(Context context) {
        super(context);
        setFocusable(true);
        setFocusableInTouchMode(true);
        setOnCapturedPointerListener(this);
        getHolder().setFormat(PixelFormat.RGBA_8888);
        inputManager = (InputManager) context.getSystemService(Context.INPUT_SERVICE);
    }

    public int viewToken() {
        return viewToken;
    }

    /** True while a pointer capture release waits for the platform callback. */
    public boolean pointerCaptureReleasePending() {
        return captureReleasePending;
    }

    /** Number of unexpected pointer capture grants this view has released. */
    public int unexpectedCaptureReleases() {
        return unexpectedCaptureReleases;
    }

    /** Binds the host whose input, view and lifecycle hooks this view feeds. */
    public void bindHost(NativeHost host) {
        requireMainThread();
        if (this.host == host) return;
        if (this.host != null) unbindHost();
        this.host = host;
        if (host == null) return;
        captured = false;
        captureRequestPending = false;
        captureRequestId = -1;
        density = hostPixelRatio(host);
        input = new SceneInput(host, density);
        final NativeHost bound = host;
        host.setPointerLockHandler(
                (locked, unadjustedMovement, requestId) ->
                        main.post(
                                () ->
                                        handlePointerLockRequest(
                                                bound, locked, unadjustedMovement, requestId)));
        registerDeviceListener();
        if (isAttachedToWindow()) requestFocus();
        refreshMetrics();
        syncConnectedGamepads();
    }

    /** Detaches the current host and releases all input it still holds. */
    public void unbindHost() {
        requireMainThread();
        final NativeHost current = host;
        if (current == null) return;
        if (input != null) input.releaseAll();
        if (captured) {
            captured = false;
            captureReleasePending = true;
            releasePointerCapture();
            sendPointerLockChange(current, false);
        }
        if (captureRequestPending) {
            finishPointerLock(current, captureRequestId, false, "the scene view was detached");
            captureRequestPending = false;
            captureRequestId = -1;
        }
        unregisterDeviceListener();
        disconnectGamepads(current);
        try {
            current.setPointerLockHandler(null);
        } catch (RuntimeException ignored) {
        }
        host = null;
        input = null;
        setViewMetricsDetached(current);
    }

    /** Releases held keys, buttons and pointers for an engine stop. */
    void releaseInput() {
        requireMainThread();
        if (input != null) input.releaseAll();
    }

    public void onActivityResumed() {
        requireMainThread();
        activityPaused = false;
        final NativeHost current = host;
        if (current == null) {
            refreshMetrics();
            return;
        }
        current.emitLifecycle(NativeHost.LIFECYCLE_SHOWN);
        refreshMetrics();
        syncConnectedGamepads();
    }

    public void onActivityPaused() {
        requireMainThread();
        activityPaused = true;
        final NativeHost current = host;
        if (current == null) return;
        if (input != null) input.releaseAll();
        releaseCapture(current);
        releaseGamepads(current);
        current.emitLifecycle(NativeHost.LIFECYCLE_HIDDEN);
        refreshMetrics();
    }

    public void onActivityConfigurationChanged() {
        updateDensity();
        refreshMetrics();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        updateDensity();
        refreshMetrics();
    }

    @Override
    public WindowInsets onApplyWindowInsets(WindowInsets insets) {
        final WindowInsets result = super.onApplyWindowInsets(insets);
        appliedInsets = insets;
        refreshMetrics();
        return result;
    }

    private float hostPixelRatio(NativeHost target) {
        if (target != null && target.hasDevicePixelRatioOverride()) {
            final float override = target.devicePixelRatio();
            if (override > 0f && Float.isFinite(override)) return override;
        }
        float ratio = getResources().getDisplayMetrics().density;
        if (!(ratio > 0f) || !Float.isFinite(ratio)) {
            ratio = target == null ? 0f : target.devicePixelRatio();
        }
        return ratio > 0f && Float.isFinite(ratio) ? ratio : 1f;
    }

    private void updateDensity() {
        final float next = hostPixelRatio(host);
        if (next == density) return;
        if (input != null) input.releaseAll();
        density = next;
        if (host != null) input = new SceneInput(host, density);
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        refreshMetrics();
    }

    @Override
    protected void onDetachedFromWindow() {
        final NativeHost current = host;
        if (current != null) {
            if (input != null) input.releaseAll();
            releaseCapture(current);
            releaseGamepads(current);
        }
        super.onDetachedFromWindow();
        refreshMetrics();
    }

    @Override
    protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        super.onSizeChanged(width, height, oldWidth, oldHeight);
        refreshMetrics();
    }

    @Override
    protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
        super.onLayout(changed, left, top, right, bottom);
        if (changed) refreshMetrics();
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        super.onWindowVisibilityChanged(visibility);
        final NativeHost current = host;
        if (visibility == GONE && current != null) current.leftScreen();
    }

    @Override
    protected void onVisibilityChanged(View changedView, int visibility) {
        super.onVisibilityChanged(changedView, visibility);
        if (visibility != VISIBLE) {
            final NativeHost current = host;
            if (current != null) {
                if (input != null) input.releaseAll();
                releaseCapture(current);
                releaseGamepads(current);
            }
        }
        refreshMetrics();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        final NativeHost current = host;
        if (current != null) {
            if (!hasFocus) {
                if (input != null) input.releaseAll();
                releaseCapture(current);
                releaseGamepads(current);
                current.emitLifecycle(NativeHost.LIFECYCLE_FOCUS_LOST);
            } else {
                current.emitLifecycle(NativeHost.LIFECYCLE_FOCUS_GAINED);
            }
        }
        refreshMetrics();
    }

    @Override
    protected void onFocusChanged(
            boolean gainFocus, int direction, android.graphics.Rect previouslyFocusedRect) {
        super.onFocusChanged(gainFocus, direction, previouslyFocusedRect);
        if (!gainFocus) {
            final NativeHost current = host;
            if (input != null) input.releaseAll();
            if (current != null) {
                releaseCapture(current);
                releaseGamepads(current);
            }
        }
        refreshMetrics();
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        final SceneInput current = input;
        if (current == null) return super.onTouchEvent(event);
        final boolean handled = current.onTouchEvent(event);
        if (handled) {
            final boolean ownsPointers = current.hasPointers();
            final ViewParent parent = getParent();
            if (parent != null) parent.requestDisallowInterceptTouchEvent(ownsPointers);
            return true;
        }
        return super.onTouchEvent(event);
    }

    @Override
    public boolean onHoverEvent(MotionEvent event) {
        final SceneInput current = input;
        if (current != null && current.onHoverEvent(event)) return true;
        return super.onHoverEvent(event);
    }

    @Override
    public boolean onGenericMotionEvent(MotionEvent event) {
        final SceneInput current = input;
        if (current == null) return super.onGenericMotionEvent(event);
        final int source = event.getSource();
        if (isGamepadSource(source)) {
            handleGamepadMotion(event);
            return true;
        }
        final int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_SCROLL && current.onGenericMotionEvent(event)) {
            return true;
        }
        if ((action == MotionEvent.ACTION_HOVER_MOVE || action == MotionEvent.ACTION_HOVER_EXIT)
                && current.onHoverEvent(event)) {
            return true;
        }
        return super.onGenericMotionEvent(event);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (handleGamepadKey(event, true)) return true;
        final SceneInput current = input;
        if (current != null && current.onKeyEvent(event)) return true;
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (handleGamepadKey(event, false)) return true;
        final SceneInput current = input;
        if (current != null && current.onKeyEvent(event)) return true;
        return super.onKeyUp(keyCode, event);
    }

    @Override
    public boolean onCapturedPointer(View view, MotionEvent event) {
        final SceneInput current = input;
        return current != null && current.onCapturedPointerEvent(event);
    }

    @Override
    public void onPointerCaptureChange(boolean hasCapture) {
        super.onPointerCaptureChange(hasCapture);
        final NativeHost current = host;
        if (hasCapture) {
            if (captured) return;
            if (!captureRequestPending || captureReleasePending || current == null) {
                captured = false;
                captureReleasePending = true;
                ++unexpectedCaptureReleases;
                releasePointerCapture();
                return;
            }
            captured = true;
            final long requestId = captureRequestId;
            captureRequestPending = false;
            captureRequestId = -1;
            finishPointerLock(current, requestId, true, "");
            return;
        }
        captureReleasePending = false;
        final boolean wasCaptured = captured;
        captured = false;
        if (captureRequestPending) {
            final long requestId = captureRequestId;
            captureRequestPending = false;
            captureRequestId = -1;
            if (current != null) {
                finishPointerLock(current, requestId, false, "the view refused pointer capture");
            }
        }
        if (wasCaptured && current != null) sendPointerLockChange(current, false);
    }

    private void handlePointerLockRequest(
            NativeHost requestedBy, boolean locked, boolean unadjustedMovement, long requestId) {
        if (host != requestedBy) {
            finishPointerLock(
                    requestedBy, requestId, false, "the scene view is no longer attached");
            return;
        }
        if (!locked) {
            if (captureRequestPending) {
                finishPointerLock(
                        requestedBy,
                        captureRequestId,
                        false,
                        "the pointer lock request was cancelled");
                captureRequestPending = false;
                captureRequestId = -1;
            }
            if (captured) {
                captured = false;
                captureReleasePending = true;
                releasePointerCapture();
            }
            finishPointerLock(requestedBy, requestId, true, "");
            return;
        }
        if (unadjustedMovement) {
            finishPointerLock(
                    requestedBy, requestId, false, "unadjusted movement is not supported");
            return;
        }
        if (!isAttachedToWindow()) {
            finishPointerLock(requestedBy, requestId, false, "the scene view is not attached");
            return;
        }
        if (captured) {
            finishPointerLock(requestedBy, requestId, true, "");
            return;
        }
        if (captureReleasePending) {
            finishPointerLock(
                    requestedBy,
                    requestId,
                    false,
                    "the previous pointer capture is still releasing");
            return;
        }
        if (captureRequestPending) {
            finishPointerLock(
                    requestedBy, requestId, false, "a pointer capture request is already pending");
            return;
        }
        if (!hasWindowFocus()) {
            finishPointerLock(
                    requestedBy, requestId, false, "the scene view does not have window focus");
            return;
        }
        if (!requestFocus()) {
            finishPointerLock(requestedBy, requestId, false, "the scene view cannot take focus");
            return;
        }
        captureRequestPending = true;
        captureRequestId = requestId;
        try {
            requestPointerCapture();
        } catch (RuntimeException failure) {
            captureRequestPending = false;
            captureRequestId = -1;
            finishPointerLock(requestedBy, requestId, false, "the view cannot capture the pointer");
            return;
        }
        final boolean scheduled =
                main.postDelayed(
                        () -> {
                            if (host == requestedBy
                                    && captureRequestPending
                                    && captureRequestId == requestId) {
                                captureRequestPending = false;
                                captureRequestId = -1;
                                finishPointerLock(
                                        requestedBy,
                                        requestId,
                                        false,
                                        "the view did not grant pointer capture");
                            }
                        },
                        1000);
        if (!scheduled && captureRequestPending && captureRequestId == requestId) {
            captureRequestPending = false;
            captureRequestId = -1;
            finishPointerLock(
                    requestedBy, requestId, false, "the view could not schedule the request");
        }
    }

    private void releaseCapture(NativeHost current) {
        if (captureRequestPending) {
            finishPointerLock(
                    current, captureRequestId, false, "the pointer lock request was cancelled");
            captureRequestPending = false;
            captureRequestId = -1;
        }
        if (captured) {
            captured = false;
            captureReleasePending = true;
            releasePointerCapture();
            sendPointerLockChange(current, false);
        }
    }

    private static void sendPointerLockChange(NativeHost current, boolean locked) {
        try {
            current.sendPointerLockChange(locked);
        } catch (RuntimeException ignored) {
        }
    }

    private static void finishPointerLock(
            NativeHost target, long requestId, boolean ok, String reason) {
        try {
            target.finishPointerLock(requestId, ok, reason);
        } catch (RuntimeException ignored) {
        }
    }

    private void refreshMetrics() {
        final NativeHost current = host;
        if (current == null) return;
        final boolean attached = isAttachedToWindow();
        if (!attached) {
            setViewMetricsDetached(current);
            return;
        }
        final int widthPixels = getWidth();
        final int heightPixels = getHeight();
        final float left = insetsPixels(true, true);
        final float top = insetsPixels(false, true);
        final float right = insetsPixels(true, false);
        final float bottom = insetsPixels(false, false);
        final boolean visible =
                !activityPaused
                        && isShown()
                        && getWindowVisibility() == VISIBLE
                        && getVisibility() == VISIBLE;
        final boolean landscape = widthPixels >= heightPixels;
        try {
            current.setViewMetrics(
                    viewToken,
                    widthPixels / density,
                    heightPixels / density,
                    density,
                    top / density,
                    right / density,
                    bottom / density,
                    left / density,
                    landscape,
                    visible,
                    hasWindowFocus());
        } catch (RuntimeException ignored) {
        }
    }

    private void setViewMetricsDetached(NativeHost current) {
        try {
            current.setViewMetrics(0, 0, 0, density, 0, 0, 0, 0, false, false, false);
        } catch (RuntimeException ignored) {
        }
    }

    @SuppressWarnings("deprecation")
    private float insetsPixels(boolean horizontal, boolean leading) {
        final WindowInsets insets =
                appliedInsets != null ? appliedInsets : getRootWindowInsets();
        if (insets == null) return 0f;
        if (horizontal) {
            return leading ? insets.getSystemWindowInsetLeft() : insets.getSystemWindowInsetRight();
        }
        return leading ? insets.getSystemWindowInsetTop() : insets.getSystemWindowInsetBottom();
    }

    private void registerDeviceListener() {
        if (deviceListenerRegistered || inputManager == null) return;
        inputManager.registerInputDeviceListener(this, main);
        deviceListenerRegistered = true;
    }

    private void unregisterDeviceListener() {
        if (!deviceListenerRegistered || inputManager == null) return;
        inputManager.unregisterInputDeviceListener(this);
        deviceListenerRegistered = false;
    }

    private void syncConnectedGamepads() {
        final NativeHost current = host;
        if (current == null || inputManager == null) return;
        boolean republished = false;
        for (int deviceId : inputManager.getInputDeviceIds()) {
            if (deviceId < 0) continue;
            final InputDevice device = inputManager.getInputDevice(deviceId);
            if (!isGamepadDevice(device)) continue;
            if (!gamepadSlots.containsKey(deviceId)) {
                attachGamepad(deviceId);
                continue;
            }
            final Integer slot = gamepadSlots.get(deviceId);
            final GamepadState state = gamepadStates.get(deviceId);
            if (slot == null || state == null) continue;
            try {
                current.setGamepad(slot, true, state.buttons, state.axes);
                republished = true;
            } catch (RuntimeException ignored) {
            }
        }
        if (republished) {
            try {
                current.emitGamepadChange();
            } catch (RuntimeException ignored) {
            }
        }
    }

    private void releaseGamepads(NativeHost current) {
        if (gamepadSlots.isEmpty()) return;
        boolean changed = false;
        for (Map.Entry<Integer, Integer> entry : gamepadSlots.entrySet()) {
            final GamepadState state = gamepadStates.get(entry.getKey());
            if (state == null) continue;
            java.util.Arrays.fill(state.buttons, 0f);
            java.util.Arrays.fill(state.axes, 0f);
            try {
                current.setGamepad(entry.getValue(), true, state.buttons, state.axes);
                changed = true;
            } catch (RuntimeException ignored) {
            }
        }
        if (!changed) return;
        try {
            current.emitGamepadChange();
        } catch (RuntimeException ignored) {
        }
    }

    private void disconnectGamepads(NativeHost current) {
        if (!gamepadSlots.isEmpty()) {
            final float[] zerosButtons = new float[GAMEPAD_BUTTON_COUNT];
            final float[] zerosAxes = new float[GAMEPAD_AXIS_COUNT];
            for (int slot : gamepadSlots.values()) {
                try {
                    current.setGamepad(slot, false, zerosButtons, zerosAxes);
                } catch (RuntimeException ignored) {
                }
            }
            try {
                current.emitGamepadChange();
            } catch (RuntimeException ignored) {
            }
        }
        gamepadSlots.clear();
        gamepadStates.clear();
    }

    private static boolean isGamepadSource(int source) {
        return (source & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
                || (source & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD;
    }

    private static boolean isGamepadDevice(InputDevice device) {
        return device != null && isGamepadSource(device.getSources());
    }

    private void attachGamepad(int deviceId) {
        final NativeHost current = host;
        if (current == null || gamepadSlots.containsKey(deviceId)) return;
        final int slot = freeGamepadSlot();
        if (slot < 0) return;
        gamepadSlots.put(deviceId, slot);
        final GamepadState state = new GamepadState();
        gamepadStates.put(deviceId, state);
        try {
            current.setGamepad(
                    slot,
                    true,
                    state.buttons,
                    state.axes);
            current.emitGamepadChange();
        } catch (RuntimeException ignored) {
        }
    }

    private int freeGamepadSlot() {
        for (int slot = 0; slot < GAMEPAD_SLOTS; slot++) {
            if (!gamepadSlots.containsValue(slot)) return slot;
        }
        return -1;
    }

    @Override
    public void onInputDeviceAdded(int deviceId) {
        if (isGamepadDevice(inputManager == null ? null : inputManager.getInputDevice(deviceId))) {
            attachGamepad(deviceId);
        }
    }

    @Override
    public void onInputDeviceRemoved(int deviceId) {
        final Integer slot = gamepadSlots.remove(deviceId);
        if (slot == null) return;
        gamepadStates.remove(deviceId);
        final NativeHost current = host;
        if (current != null) {
            try {
                current.setGamepad(
                        slot,
                        false,
                        new float[GAMEPAD_BUTTON_COUNT],
                        new float[GAMEPAD_AXIS_COUNT]);
                current.emitGamepadChange();
            } catch (RuntimeException ignored) {
            }
        }
    }

    @Override
    public void onInputDeviceChanged(int deviceId) {
        final NativeHost current = host;
        if (current == null) return;
        if (!gamepadSlots.containsKey(deviceId)
                && isGamepadDevice(inputManager == null ? null : inputManager.getInputDevice(deviceId))) {
            attachGamepad(deviceId);
        }
    }

    private boolean handleGamepadMotion(MotionEvent event) {
        final NativeHost current = host;
        if (current == null) return false;
        final int deviceId = event.getDeviceId();
        Integer slot = gamepadSlots.get(deviceId);
        GamepadState state = gamepadStates.get(deviceId);
        if (slot == null || state == null) {
            attachGamepad(deviceId);
            slot = gamepadSlots.get(deviceId);
            state = gamepadStates.get(deviceId);
            if (slot == null || state == null) return true;
        }
        state.axes[0] = clampAxis(event.getAxisValue(MotionEvent.AXIS_X));
        state.axes[1] = clampAxis(event.getAxisValue(MotionEvent.AXIS_Y));
        state.axes[2] = clampAxis(gamepadAxis(event, MotionEvent.AXIS_Z, MotionEvent.AXIS_RX));
        state.axes[3] = clampAxis(gamepadAxis(event, MotionEvent.AXIS_RZ, MotionEvent.AXIS_RY));
        final float hatX = event.getAxisValue(MotionEvent.AXIS_HAT_X);
        final float hatY = event.getAxisValue(MotionEvent.AXIS_HAT_Y);
        state.buttons[12] = hatY < -0.5f ? 1f : 0f;
        state.buttons[13] = hatY > 0.5f ? 1f : 0f;
        state.buttons[14] = hatX < -0.5f ? 1f : 0f;
        state.buttons[15] = hatX > 0.5f ? 1f : 0f;
        state.buttons[6] =
                clampTrigger(
                        Math.max(
                                event.getAxisValue(MotionEvent.AXIS_LTRIGGER),
                                event.getAxisValue(MotionEvent.AXIS_BRAKE)));
        state.buttons[7] =
                clampTrigger(
                        Math.max(
                                event.getAxisValue(MotionEvent.AXIS_RTRIGGER),
                                event.getAxisValue(MotionEvent.AXIS_GAS)));
        try {
            current.setGamepad(slot, true, state.buttons, state.axes);
        } catch (RuntimeException ignored) {
        }
        return true;
    }

    private boolean handleGamepadKey(KeyEvent event, boolean down) {
        if (!isGamepadSource(event.getSource())) return false;
        final NativeHost current = host;
        if (current == null) return true;
        final int button = gamepadButton(event.getKeyCode());
        if (button < 0) return true;
        final int deviceId = event.getDeviceId();
        Integer slot = gamepadSlots.get(deviceId);
        GamepadState state = gamepadStates.get(deviceId);
        if (slot == null || state == null) {
            attachGamepad(deviceId);
            slot = gamepadSlots.get(deviceId);
            state = gamepadStates.get(deviceId);
            if (slot == null || state == null) return true;
        }
        state.buttons[button] = down ? 1f : 0f;
        try {
            current.setGamepad(slot, true, state.buttons, state.axes);
        } catch (RuntimeException ignored) {
        }
        return true;
    }

    private static int gamepadButton(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_BUTTON_A:
                return 0;
            case KeyEvent.KEYCODE_BUTTON_B:
                return 1;
            case KeyEvent.KEYCODE_BUTTON_X:
                return 2;
            case KeyEvent.KEYCODE_BUTTON_Y:
                return 3;
            case KeyEvent.KEYCODE_BUTTON_L1:
                return 4;
            case KeyEvent.KEYCODE_BUTTON_R1:
                return 5;
            case KeyEvent.KEYCODE_BUTTON_L2:
                return 6;
            case KeyEvent.KEYCODE_BUTTON_R2:
                return 7;
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_BUTTON_SELECT:
                return 8;
            case KeyEvent.KEYCODE_BUTTON_START:
                return 9;
            case KeyEvent.KEYCODE_BUTTON_THUMBL:
                return 10;
            case KeyEvent.KEYCODE_BUTTON_THUMBR:
                return 11;
            case KeyEvent.KEYCODE_DPAD_UP:
                return 12;
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return 13;
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return 14;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return 15;
            case KeyEvent.KEYCODE_BUTTON_MODE:
                return 16;
            default:
                return -1;
        }
    }

    private static float gamepadAxis(MotionEvent event, int primary, int fallback) {
        final InputDevice device = event.getDevice();
        if (device != null) {
            if (device.getMotionRange(primary) != null) return event.getAxisValue(primary);
            if (device.getMotionRange(fallback) != null) return event.getAxisValue(fallback);
        }
        final float primaryValue = event.getAxisValue(primary);
        if (primaryValue != 0f) return primaryValue;
        return event.getAxisValue(fallback);
    }

    private static float clampAxis(float value) {
        if (!Float.isFinite(value)) return 0f;
        return Math.max(-1f, Math.min(1f, value));
    }

    private static float clampTrigger(float value) {
        if (!Float.isFinite(value)) return 0f;
        return Math.max(0f, Math.min(1f, value));
    }

    private static void requireMainThread() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            throw new IllegalStateException("scene view host calls must run on the UI thread");
        }
    }
}
