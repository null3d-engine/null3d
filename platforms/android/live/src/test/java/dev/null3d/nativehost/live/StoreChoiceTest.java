package dev.null3d.nativehost.live;

import static org.junit.Assert.assertEquals;

import dev.null3d.nativehost.ShaderStore;
import java.util.Set;
import org.junit.Test;

/** Checks which store setting each kind of live app start gets. */
public final class StoreChoiceTest {
    @Test
    public void aPlainHandLaunchKeepsTheStoreOn() {
        assertEquals(ShaderStore.ON, StoreChoice.choose(null, Set.of()));
    }

    @Test
    public void everyTestExtraTurnsTheStoreOffUnlessTheStartAsksForIt() {
        for (String extra :
                new String[] {
                    "capture",
                    "hold_seconds",
                    "invalid_call",
                    "load_probe",
                    "inline_workers",
                    "ts_replay",
                    "steady_probe",
                    "steady_seconds",
                    "url_options",
                    "preset",
                    "input_probe",
                    "interaction_probe",
                    "finger_probe",
                    "start_off_screen",
                    "too_heavy",
                    "scene_stopped"
                }) {
            assertEquals(extra, ShaderStore.OFF, StoreChoice.choose(null, Set.of(extra)));
        }
        assertEquals(
                ShaderStore.OFF,
                StoreChoice.choose(null, Set.of("interaction_probe", "finger_probe")));
    }

    @Test
    public void theStoreOptionWinsOverEveryTestExtra() {
        assertEquals(
                ShaderStore.ON,
                StoreChoice.choose("on", Set.of("interaction_probe", "input_probe")));
        assertEquals(
                ShaderStore.EMPTY,
                StoreChoice.choose("empty", Set.of("steady_probe", "preset")));
        assertEquals(
                ShaderStore.OFF, StoreChoice.choose("off", Set.of("interaction_probe")));
    }
}
