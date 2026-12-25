package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import android.view.KeyEvent;
import android.view.MotionEvent;
import org.junit.Test;

/** Exercises the key, button, modifier and wheel translations of the Android input producer. */
public final class SceneInputTest {
    @Test
    public void mapsLetterDigitFunctionAndNumpadKeyRanges() {
        assertEquals("KeyA", SceneInput.keyName(KeyEvent.KEYCODE_A));
        assertEquals("KeyZ", SceneInput.keyName(KeyEvent.KEYCODE_Z));
        assertEquals("Digit0", SceneInput.keyName(KeyEvent.KEYCODE_0));
        assertEquals("Digit9", SceneInput.keyName(KeyEvent.KEYCODE_9));
        assertEquals("F1", SceneInput.keyName(KeyEvent.KEYCODE_F1));
        assertEquals("F12", SceneInput.keyName(KeyEvent.KEYCODE_F12));
        assertEquals("Numpad0", SceneInput.keyName(KeyEvent.KEYCODE_NUMPAD_0));
        assertEquals("Numpad9", SceneInput.keyName(KeyEvent.KEYCODE_NUMPAD_9));
    }

    @Test
    public void mapsTheSharedInternationalKeys() {
        assertEquals("Backslash", SceneInput.keyName(KeyEvent.KEYCODE_BACKSLASH));
        assertEquals(
                "IntlBackslash", SceneInput.keyName(KeyEvent.KEYCODE_BACKSLASH, 86));
        assertEquals("IntlRo", SceneInput.keyName(KeyEvent.KEYCODE_RO));
        assertEquals("IntlYen", SceneInput.keyName(KeyEvent.KEYCODE_YEN));
        assertEquals("Lang1", SceneInput.keyName(KeyEvent.KEYCODE_LANGUAGE_SWITCH));
        assertEquals("Lang2", SceneInput.keyName(KeyEvent.KEYCODE_ZENKAKU_HANKAKU));
        assertEquals("KanaMode", SceneInput.keyName(KeyEvent.KEYCODE_KANA));
        assertNull(SceneInput.keyName(KeyEvent.KEYCODE_VOLUME_UP));
    }

    @Test
    public void mapsModifiersButtonsAndPointerKinds() {
        assertEquals(0, SceneInput.modifiersOf(0));
        assertEquals(1, SceneInput.modifiersOf(KeyEvent.META_SHIFT_ON));
        assertEquals(2, SceneInput.modifiersOf(KeyEvent.META_CTRL_ON));
        assertEquals(4, SceneInput.modifiersOf(KeyEvent.META_ALT_ON));
        assertEquals(8, SceneInput.modifiersOf(KeyEvent.META_META_ON));
        assertEquals(
                15,
                SceneInput.modifiersOf(
                        KeyEvent.META_SHIFT_ON
                                | KeyEvent.META_CTRL_ON
                                | KeyEvent.META_ALT_ON
                                | KeyEvent.META_META_ON));
        assertEquals(0, SceneInput.webButton(MotionEvent.BUTTON_PRIMARY));
        assertEquals(1, SceneInput.webButton(MotionEvent.BUTTON_TERTIARY));
        assertEquals(2, SceneInput.webButton(MotionEvent.BUTTON_SECONDARY));
        assertEquals(3, SceneInput.webButton(MotionEvent.BUTTON_BACK));
        assertEquals(4, SceneInput.webButton(MotionEvent.BUTTON_FORWARD));
        assertEquals(0, SceneInput.pointerKindOf(MotionEvent.TOOL_TYPE_MOUSE));
        assertEquals(1, SceneInput.pointerKindOf(MotionEvent.TOOL_TYPE_STYLUS));
        assertEquals(1, SceneInput.pointerKindOf(MotionEvent.TOOL_TYPE_ERASER));
        assertEquals(2, SceneInput.pointerKindOf(MotionEvent.TOOL_TYPE_FINGER));
    }

    @Test
    public void mapsScrollAxesLikeChromesDefaultWheelPixels() {
        assertEquals(0f, SceneInput.wheelDeltaX(0f), 0f);
        assertEquals(100f, SceneInput.wheelDeltaX(1f), 0f);
        assertEquals(-100f, SceneInput.wheelDeltaX(-1f), 0f);
        assertEquals(100f, SceneInput.wheelDeltaY(-1f), 0f);
        assertEquals(-100f, SceneInput.wheelDeltaY(1f), 0f);
    }
}
