package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public final class StartOptionsTest {
    /** The engine reads a named preset as the author's wish and then never chooses one itself. */
    @Test
    public void anAppThatSetsNothingNamesNoPreset() {
        assertEquals("", new Null3dSceneView.StartOptions().preset);
    }
}
