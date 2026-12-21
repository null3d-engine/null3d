package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Exercises the text, log and button decisions of the view's failure screens. */
public final class SceneFailureTest {
    @Test
    public void choosesTheStartTextForTheVulkanFeature() {
        assertEquals(
                R.string.null3d_start_failed, Null3dSceneView.startFailureMessage(true));
        assertEquals(R.string.null3d_no_vulkan, Null3dSceneView.startFailureMessage(false));
    }

    @Test
    public void choosesTheTooHeavyTextOnlyForThatCause() {
        assertEquals(R.string.null3d_too_heavy, Null3dSceneView.stopFailureMessage(true));
        assertEquals(R.string.null3d_stopped, Null3dSceneView.stopFailureMessage(false));
    }

    @Test
    public void givesTheEngineCodeOnlyWhenTheErrorHasOne() {
        assertEquals("This game could not start.", Null3dSceneView.failureText("This game could not start.", ""));
        assertEquals(
                "The graphics of this game stopped. (E1302)",
                Null3dSceneView.failureText("The graphics of this game stopped.", "E1302"));
    }

    @Test
    public void namesTheModelAndFailureInEachLogLine() {
        assertEquals(
                "NULL3D_START_FAILED on Pixel 9: TypeError: no surface",
                Null3dSceneView.startFailureLog("Pixel 9", "TypeError: no surface"));
        assertEquals("NULL3D_SCENE_TOO_HEAVY on Pixel 9", Null3dSceneView.tooHeavyLog("Pixel 9"));
        assertEquals(
                "NULL3D_SCENE_STOPPED on Pixel 9: E1302: the GPU did not come back",
                Null3dSceneView.stopLog("Pixel 9", "E1302: the GPU did not come back", false));
        assertEquals(
                "NULL3D_SCENE_TOO_HEAVY on Pixel 9: E1302: the GPU did not come back",
                Null3dSceneView.stopLog("Pixel 9", "E1302: the GPU did not come back", true));
        assertNull(Null3dSceneView.stopLog("Pixel 9", null, false));
        assertNull(Null3dSceneView.stopLog("Pixel 9", "", true));
    }

    @Test
    public void addsTheCloseButtonOnlyWhenAnActivityCanEnd() {
        assertTrue(Null3dSceneView.addsCloseButton(true));
        assertFalse(Null3dSceneView.addsCloseButton(false));
    }
}
