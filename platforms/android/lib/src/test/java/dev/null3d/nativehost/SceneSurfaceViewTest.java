package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** Exercises the Activity resume decision for the scene view lifecycle. */
public final class SceneSurfaceViewTest {
    @Test
    public void choosesResumeActionForHostAndSurfaceState() {
        assertEquals(
                SceneSurfaceView.ResumeAction.NONE,
                SceneSurfaceView.resumeAction(true, true, true, false));
        assertEquals(
                SceneSurfaceView.ResumeAction.SHOW,
                SceneSurfaceView.resumeAction(false, false, false, false));
        assertEquals(
                SceneSurfaceView.ResumeAction.SHOW,
                SceneSurfaceView.resumeAction(false, true, true, false));
        assertEquals(
                SceneSurfaceView.ResumeAction.PAUSE,
                SceneSurfaceView.resumeAction(false, true, false, true));
        assertEquals(
                SceneSurfaceView.ResumeAction.NONE,
                SceneSurfaceView.resumeAction(false, true, false, false));
    }

    @Test
    public void findsTheEnginesCodeInAnError() {
        assertEquals("E1301", Null3dSceneView.errorCode("E1301: no usable GPU path."));
        assertEquals("E1405", Null3dSceneView.errorCode("Error: E1405: the worker did not start."));
        assertEquals("", Null3dSceneView.errorCode("the model E1405x did not load"));
        assertEquals("", Null3dSceneView.errorCode(null));
    }
}
