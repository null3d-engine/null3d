package dev.null3d.nativehost;

import android.view.KeyEvent;
import android.view.MotionEvent;

import java.util.HashMap;
import java.util.Map;

/**
 * Turns Android pointer, key, hover and scroll events into the host's scene input records. A scene
 * view passes only events that the scene owns. Coordinates are reported in CSS pixels.
 */
public final class SceneInput {
    private static final int EVENT_POINTER_MOVE = 1;
    private static final int EVENT_POINTER_DOWN = 2;
    private static final int EVENT_POINTER_UP = 3;
    private static final int EVENT_KEY_DOWN = 4;
    private static final int EVENT_KEY_UP = 5;
    private static final int EVENT_WHEEL = 6;
    private static final int EVENT_POINTER_LEAVE = 9;

    private static final int FLAG_SHIFT = 1;
    private static final int FLAG_CONTROL = 2;
    private static final int FLAG_ALT = 4;
    private static final int FLAG_META = 8;

    private static final int POINTER_MOUSE = 0;
    private static final int POINTER_PEN = 1;
    private static final int POINTER_TOUCH = 2;

    /** Pixels reported for one normalized mouse wheel axis unit. */
    private static final float WHEEL_PIXELS_PER_UNIT = 100f;

    private static final class HeldPointer {
        float x;
        float y;
        int button;
        int buttons;
        int modifiers;
        int kind;
        boolean primary;
    }

    /** Receives translated scene input records. */
    public interface Sink {
        void sendInputEvent(
                int type,
                float x,
                float y,
                int pointerId,
                int button,
                int buttons,
                int modifiers,
                int pointerKind,
                boolean primary,
                boolean locked,
                String key,
                boolean repeat,
                float wheelX,
                float wheelY,
                float movementX,
                float movementY);

        default void sendInputEvent(
                int type,
                float x,
                float y,
                int pointerId,
                int button,
                int buttons,
                int modifiers,
                int pointerKind,
                boolean primary,
                boolean locked,
                String key,
                boolean repeat,
                float wheelX,
                float wheelY) {
            sendInputEvent(
                    type,
                    x,
                    y,
                    pointerId,
                    button,
                    buttons,
                    modifiers,
                    pointerKind,
                    primary,
                    locked,
                    key,
                    repeat,
                    wheelX,
                    wheelY,
                    0f,
                    0f);
        }
    }

    private final Sink host;
    private final float density;
    private final Map<Integer, HeldPointer> held = new HashMap<>();
    private final Map<Integer, String> heldKeys = new HashMap<>();
    private int primaryPointerId = -1;

    public SceneInput(NativeHost host, float density) {
        this(host == null ? null : host::sendInputEvent, density);
    }

    public SceneInput(Sink sink, float density) {
        if (sink == null) throw new IllegalArgumentException("host is null");
        this.host = sink;
        this.density = density > 0f && Float.isFinite(density) ? density : 1f;
    }

    /** Handles a touch, mouse button or pen contact event that belongs to the scene. */
    public boolean onTouchEvent(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN: {
                final int id = event.getPointerId(0);
                primaryPointerId = id;
                final int index = event.getActionIndex();
                sendDown(event, index, id == primaryPointerId);
                return true;
            }
            case MotionEvent.ACTION_POINTER_DOWN: {
                final int index = event.getActionIndex();
                final int id = event.getPointerId(index);
                sendDown(event, index, id == primaryPointerId);
                return true;
            }
            case MotionEvent.ACTION_MOVE: {
                for (int h = 0; h < event.getHistorySize(); h++) {
                    for (int index = 0; index < event.getPointerCount(); index++) {
                        sendMove(
                                event,
                                index,
                                event.getHistoricalX(index, h),
                                event.getHistoricalY(index, h),
                                event.getButtonState());
                    }
                }
                final int buttons = event.getButtonState();
                for (int index = 0; index < event.getPointerCount(); index++) {
                    sendMove(event, index, event.getX(index), event.getY(index), buttons);
                }
                return true;
            }
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_POINTER_UP: {
                final int index = event.getActionIndex();
                final int id = event.getPointerId(index);
                sendUp(event, index, id);
                if (id == primaryPointerId) primaryPointerId = -1;
                return true;
            }
            case MotionEvent.ACTION_CANCEL:
                releasePointers();
                return true;
            default:
                return false;
        }
    }

    /** Handles a scroll event that belongs to the scene. */
    public boolean onGenericMotionEvent(MotionEvent event) {
        if (event.getActionMasked() != MotionEvent.ACTION_SCROLL) return false;
        final float horizontal = event.getAxisValue(MotionEvent.AXIS_HSCROLL);
        final float vertical = event.getAxisValue(MotionEvent.AXIS_VSCROLL);
        final float wheelX = wheelDeltaX(horizontal);
        final float wheelY = wheelDeltaY(vertical);
        if (wheelX == 0f && wheelY == 0f) return false;
        host.sendInputEvent(
                EVENT_WHEEL,
                0f,
                0f,
                0,
                0,
                0,
                modifiersOf(event.getMetaState()),
                POINTER_MOUSE,
                false,
                false,
                "",
                false,
                wheelX,
                wheelY);
        return true;
    }

    /** True while any pointer contact is still held by the scene. */
    public boolean hasPointers() {
        return !held.isEmpty();
    }

    /** Handles relative mouse movement and buttons while the view holds pointer capture. */
    public boolean onCapturedPointerEvent(MotionEvent event) {
        final int action = event.getActionMasked();
        final float dx = event.getAxisValue(MotionEvent.AXIS_RELATIVE_X) / density;
        final float dy = event.getAxisValue(MotionEvent.AXIS_RELATIVE_Y) / density;
        final int modifiers = modifiersOf(event.getMetaState());
        final int buttons = event.getButtonState();
        switch (action) {
            case MotionEvent.ACTION_MOVE:
            case MotionEvent.ACTION_HOVER_MOVE:
                host.sendInputEvent(
                        EVENT_POINTER_MOVE,
                        0f,
                        0f,
                        0,
                        0,
                        buttons,
                        modifiers,
                        POINTER_MOUSE,
                        true,
                        true,
                        "",
                        false,
                        0f,
                        0f,
                        dx,
                        dy);
                return true;
            case MotionEvent.ACTION_DOWN:
            case MotionEvent.ACTION_BUTTON_PRESS: {
                final int button = webButton(event.getActionButton());
                HeldPointer state = held.get(0);
                if (state == null) {
                    state = new HeldPointer();
                    held.put(0, state);
                    primaryPointerId = 0;
                }
                state.x = 0f;
                state.y = 0f;
                state.button = button;
                state.buttons = buttons;
                state.modifiers = modifiers;
                state.kind = POINTER_MOUSE;
                state.primary = true;
                host.sendInputEvent(
                        EVENT_POINTER_DOWN,
                        0f,
                        0f,
                        0,
                        button,
                        buttons,
                        modifiers,
                        POINTER_MOUSE,
                        true,
                        true,
                        "",
                        false,
                        0f,
                        0f,
                        dx,
                        dy);
                return true;
            }
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_BUTTON_RELEASE: {
                final int button = webButton(event.getActionButton());
                held.remove(0);
                if (primaryPointerId == 0) primaryPointerId = -1;
                host.sendInputEvent(
                        EVENT_POINTER_UP,
                        0f,
                        0f,
                        0,
                        button,
                        buttons,
                        modifiers,
                        POINTER_MOUSE,
                        true,
                        true,
                        "",
                        false,
                        0f,
                        0f,
                        dx,
                        dy);
                return true;
            }
            default:
                return false;
        }
    }

    /** Handles mouse and pen hover movement and leaving the scene. */
    public boolean onHoverEvent(MotionEvent event) {
        final int action = event.getActionMasked();
        if (action != MotionEvent.ACTION_HOVER_MOVE && action != MotionEvent.ACTION_HOVER_EXIT) {
            return false;
        }
        final int kind = pointerKindOf(event.getToolType(0));
        final float x = event.getX(0) / density;
        final float y = event.getY(0) / density;
        if (action == MotionEvent.ACTION_HOVER_EXIT) {
            host.sendInputEvent(
                    EVENT_POINTER_LEAVE,
                    x,
                    y,
                    event.getPointerId(0),
                    0,
                    event.getButtonState(),
                    modifiersOf(event.getMetaState()),
                    kind,
                    false,
                    false,
                    "",
                    false,
                    0f,
                    0f);
            return true;
        }
        host.sendInputEvent(
                EVENT_POINTER_MOVE,
                x,
                y,
                event.getPointerId(0),
                0,
                event.getButtonState(),
                modifiersOf(event.getMetaState()),
                kind,
                false,
                false,
                "",
                false,
                0f,
                0f);
        return true;
    }

    /** Handles a keyboard event that belongs to the scene. */
    public boolean onKeyEvent(KeyEvent event) {
        final int action = event.getAction();
        if (action != KeyEvent.ACTION_DOWN && action != KeyEvent.ACTION_UP) return false;
        final String code = keyName(event.getKeyCode(), event.getScanCode());
        if (code == null) return false;
        final boolean down = action == KeyEvent.ACTION_DOWN;
        if (down) heldKeys.put(event.getKeyCode(), code);
        else heldKeys.remove(event.getKeyCode());
        host.sendInputEvent(
                down ? EVENT_KEY_DOWN : EVENT_KEY_UP,
                0f,
                0f,
                0,
                0,
                0,
                modifiersOf(event.getMetaState()),
                POINTER_MOUSE,
                false,
                false,
                code,
                down && event.getRepeatCount() > 0,
                0f,
                0f);
        return true;
    }

    /** Releases every pointer and key that the scene still owns, as on pause or focus loss. */
    public void releaseAll() {
        releasePointers();
        for (String code : heldKeys.values()) {
            host.sendInputEvent(
                    EVENT_KEY_UP,
                    0f,
                    0f,
                    0,
                    0,
                    0,
                    0,
                    POINTER_MOUSE,
                    false,
                    false,
                    code,
                    false,
                    0f,
                    0f);
        }
        heldKeys.clear();
    }

    private void releasePointers() {
        for (Map.Entry<Integer, HeldPointer> entry : held.entrySet()) {
            final HeldPointer pointer = entry.getValue();
            host.sendInputEvent(
                    EVENT_POINTER_UP,
                    pointer.x,
                    pointer.y,
                    entry.getKey(),
                    pointer.button,
                    0,
                    pointer.modifiers,
                    pointer.kind,
                    pointer.primary,
                    false,
                    "",
                    false,
                    0f,
                    0f);
        }
        held.clear();
        primaryPointerId = -1;
    }

    private void sendDown(MotionEvent event, int index, boolean primary) {
        final int id = event.getPointerId(index);
        final int kind = pointerKindOf(event.getToolType(index));
        final int button = webButton(event.getActionButton());
        final int sampledButtons = event.getButtonState();
        final int buttons =
                sampledButtons == 0 && kind == POINTER_TOUCH ? 1 : sampledButtons;
        final int modifiers = modifiersOf(event.getMetaState());
        final float x = event.getX(index) / density;
        final float y = event.getY(index) / density;
        HeldPointer state = held.get(id);
        if (state == null) {
            state = new HeldPointer();
            held.put(id, state);
        }
        state.x = x;
        state.y = y;
        state.button = button;
        state.buttons = buttons;
        state.modifiers = modifiers;
        state.kind = kind;
        state.primary = primary;
        host.sendInputEvent(
                EVENT_POINTER_DOWN,
                x,
                y,
                id,
                button,
                buttons,
                modifiers,
                kind,
                primary,
                false,
                "",
                false,
                0f,
                0f);
    }

    private void sendMove(MotionEvent event, int index, float rawX, float rawY, int buttons) {
        final int id = event.getPointerId(index);
        final int kind = pointerKindOf(event.getToolType(index));
        final int modifiers = modifiersOf(event.getMetaState());
        final float x = rawX / density;
        final float y = rawY / density;
        final boolean primary = id == primaryPointerId;
        final HeldPointer state = held.get(id);
        final int heldButtons =
                buttons == 0 && state != null && kind == POINTER_TOUCH ? 1 : buttons;
        if (state != null) {
            state.x = x;
            state.y = y;
            state.buttons = heldButtons;
            state.modifiers = modifiers;
            state.kind = kind;
            state.primary = primary;
        }
        host.sendInputEvent(
                EVENT_POINTER_MOVE,
                x,
                y,
                id,
                0,
                heldButtons,
                modifiers,
                kind,
                primary,
                false,
                "",
                false,
                0f,
                0f);
    }

    private void sendUp(MotionEvent event, int index, int id) {
        final int kind = pointerKindOf(event.getToolType(index));
        final int button = webButton(event.getActionButton());
        final int sampledButtons = event.getButtonState();
        final int buttons = kind == POINTER_TOUCH ? 0 : sampledButtons;
        final int modifiers = modifiersOf(event.getMetaState());
        final float x = event.getX(index) / density;
        final float y = event.getY(index) / density;
        final boolean primary = id == primaryPointerId;
        held.remove(id);
        host.sendInputEvent(
                EVENT_POINTER_UP,
                x,
                y,
                id,
                button,
                buttons,
                modifiers,
                kind,
                primary,
                false,
                "",
                false,
                0f,
                0f);
    }

    /** Converts Android's horizontal scroll axis, where right is positive, to pixels. */
    static float wheelDeltaX(float horizontal) {
        return horizontal * WHEEL_PIXELS_PER_UNIT;
    }

    /** Converts Android's vertical scroll axis, where up is positive, to web wheel pixels. */
    static float wheelDeltaY(float vertical) {
        return -vertical * WHEEL_PIXELS_PER_UNIT;
    }

    static int modifiersOf(int metaState) {
        int flags = 0;
        if ((metaState & KeyEvent.META_SHIFT_ON) != 0) flags |= FLAG_SHIFT;
        if ((metaState & KeyEvent.META_CTRL_ON) != 0) flags |= FLAG_CONTROL;
        if ((metaState & KeyEvent.META_ALT_ON) != 0) flags |= FLAG_ALT;
        if ((metaState & KeyEvent.META_META_ON) != 0) flags |= FLAG_META;
        return flags;
    }

    static int pointerKindOf(int toolType) {
        if (toolType == MotionEvent.TOOL_TYPE_MOUSE) return POINTER_MOUSE;
        if (toolType == MotionEvent.TOOL_TYPE_STYLUS || toolType == MotionEvent.TOOL_TYPE_ERASER) {
            return POINTER_PEN;
        }
        return POINTER_TOUCH;
    }

    static int webButton(int androidButton) {
        switch (androidButton) {
            case MotionEvent.BUTTON_PRIMARY:
                return 0;
            case MotionEvent.BUTTON_TERTIARY:
                return 1;
            case MotionEvent.BUTTON_SECONDARY:
                return 2;
            case MotionEvent.BUTTON_BACK:
                return 3;
            case MotionEvent.BUTTON_FORWARD:
                return 4;
            default:
                return 0;
        }
    }

    /** Maps an Android key code to its KeyboardEvent.code name, or null when the engine ignores it. */
    static String keyName(int keyCode) {
        return keyName(keyCode, 0);
    }

    /**
     * Maps an Android key event to its KeyboardEvent.code name, using the Linux scan code to
     * tell the ISO backslash key apart from the ANSI one.
     */
    static String keyName(int keyCode, int scanCode) {
        if (keyCode == KeyEvent.KEYCODE_BACKSLASH && scanCode == 86) {
            return "IntlBackslash";
        }
        if (keyCode >= KeyEvent.KEYCODE_A && keyCode <= KeyEvent.KEYCODE_Z) {
            return "Key" + (char) ('A' + (keyCode - KeyEvent.KEYCODE_A));
        }
        if (keyCode >= KeyEvent.KEYCODE_0 && keyCode <= KeyEvent.KEYCODE_9) {
            return "Digit" + (keyCode - KeyEvent.KEYCODE_0);
        }
        if (keyCode >= KeyEvent.KEYCODE_F1 && keyCode <= KeyEvent.KEYCODE_F12) {
            return "F" + (1 + (keyCode - KeyEvent.KEYCODE_F1));
        }
        if (keyCode >= KeyEvent.KEYCODE_NUMPAD_0 && keyCode <= KeyEvent.KEYCODE_NUMPAD_9) {
            return "Numpad" + (keyCode - KeyEvent.KEYCODE_NUMPAD_0);
        }
        switch (keyCode) {
            case KeyEvent.KEYCODE_GRAVE: return "Backquote";
            case KeyEvent.KEYCODE_MINUS: return "Minus";
            case KeyEvent.KEYCODE_EQUALS: return "Equal";
            case KeyEvent.KEYCODE_LEFT_BRACKET: return "BracketLeft";
            case KeyEvent.KEYCODE_RIGHT_BRACKET: return "BracketRight";
            case KeyEvent.KEYCODE_BACKSLASH: return "Backslash";
            case KeyEvent.KEYCODE_SEMICOLON: return "Semicolon";
            case KeyEvent.KEYCODE_APOSTROPHE: return "Quote";
            case KeyEvent.KEYCODE_COMMA: return "Comma";
            case KeyEvent.KEYCODE_PERIOD: return "Period";
            case KeyEvent.KEYCODE_SLASH: return "Slash";
            case KeyEvent.KEYCODE_SPACE: return "Space";
            case KeyEvent.KEYCODE_ENTER: return "Enter";
            case KeyEvent.KEYCODE_TAB: return "Tab";
            case KeyEvent.KEYCODE_DEL: return "Backspace";
            case KeyEvent.KEYCODE_ESCAPE: return "Escape";
            case KeyEvent.KEYCODE_CAPS_LOCK: return "CapsLock";
            case KeyEvent.KEYCODE_SHIFT_LEFT: return "ShiftLeft";
            case KeyEvent.KEYCODE_SHIFT_RIGHT: return "ShiftRight";
            case KeyEvent.KEYCODE_CTRL_LEFT: return "ControlLeft";
            case KeyEvent.KEYCODE_CTRL_RIGHT: return "ControlRight";
            case KeyEvent.KEYCODE_ALT_LEFT: return "AltLeft";
            case KeyEvent.KEYCODE_ALT_RIGHT: return "AltRight";
            case KeyEvent.KEYCODE_META_LEFT: return "MetaLeft";
            case KeyEvent.KEYCODE_META_RIGHT: return "MetaRight";
            case KeyEvent.KEYCODE_MENU: return "ContextMenu";
            case KeyEvent.KEYCODE_FUNCTION: return "Fn";
            case KeyEvent.KEYCODE_DPAD_UP: return "ArrowUp";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "ArrowDown";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "ArrowLeft";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "ArrowRight";
            case KeyEvent.KEYCODE_INSERT: return "Insert";
            case KeyEvent.KEYCODE_FORWARD_DEL: return "Delete";
            case KeyEvent.KEYCODE_MOVE_HOME: return "Home";
            case KeyEvent.KEYCODE_MOVE_END: return "End";
            case KeyEvent.KEYCODE_PAGE_UP: return "PageUp";
            case KeyEvent.KEYCODE_PAGE_DOWN: return "PageDown";
            case KeyEvent.KEYCODE_HELP: return "Help";
            case KeyEvent.KEYCODE_SYSRQ: return "PrintScreen";
            case KeyEvent.KEYCODE_SCROLL_LOCK: return "ScrollLock";
            case KeyEvent.KEYCODE_BREAK: return "Pause";
            case KeyEvent.KEYCODE_NUM_LOCK: return "NumLock";
            case KeyEvent.KEYCODE_NUMPAD_ADD: return "NumpadAdd";
            case KeyEvent.KEYCODE_NUMPAD_SUBTRACT: return "NumpadSubtract";
            case KeyEvent.KEYCODE_NUMPAD_MULTIPLY: return "NumpadMultiply";
            case KeyEvent.KEYCODE_NUMPAD_DIVIDE: return "NumpadDivide";
            case KeyEvent.KEYCODE_NUMPAD_DOT: return "NumpadDecimal";
            case KeyEvent.KEYCODE_NUMPAD_COMMA: return "NumpadComma";
            case KeyEvent.KEYCODE_NUMPAD_ENTER: return "NumpadEnter";
            case KeyEvent.KEYCODE_NUMPAD_EQUALS: return "NumpadEqual";
            case KeyEvent.KEYCODE_HENKAN: return "Convert";
            case KeyEvent.KEYCODE_MUHENKAN: return "NonConvert";
            case KeyEvent.KEYCODE_KATAKANA_HIRAGANA:
            case KeyEvent.KEYCODE_KANA:
                return "KanaMode";
            case KeyEvent.KEYCODE_YEN: return "IntlYen";
            case KeyEvent.KEYCODE_RO: return "IntlRo";
            case KeyEvent.KEYCODE_LANGUAGE_SWITCH: return "Lang1";
            case KeyEvent.KEYCODE_ZENKAKU_HANKAKU: return "Lang2";
            default: return null;
        }
    }
}
