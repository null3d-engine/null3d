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
}
