package dev.null3d.nativehost.live;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

/** Checks the native control model parser and the action mapping back to the sketch's messages. */
public final class CreekHudTest {
    private static final String HUD =
            "{"
                    + "\"visible\":true,"
                    + "\"groups\":["
                    + "{\"name\":\"camera\",\"title\":\"Camera\",\"radio\":true,"
                    + "\"buttons\":["
                    + "{\"id\":\"Auto\",\"label\":\"Auto\",\"tip\":\"Fly the route.\",\"active\":true},"
                    + "{\"id\":\"Manual\",\"label\":\"Manual\",\"tip\":\"Take the camera.\",\"key\":\"C\"},"
                    + "{\"id\":\"Reset\",\"label\":\"Reset\",\"tip\":\"Return to the opening view.\"}"
                    + "],\"slider\":{\"min\":0,\"max\":180,\"step\":0.25,\"value\":12.25,\"live\":true,"
                    + "\"readout\":\"0:12\",\"tip\":\"Move along the route.\"}},"
                    + "{\"name\":\"hour\",\"title\":\"Time of day\",\"radio\":false,"
                    + "\"buttons\":["
                    + "{\"id\":\"Auto\",\"label\":\"Auto\",\"name\":\"mood\",\"tip\":\"Move the hour.\",\"active\":true},"
                    + "{\"id\":\"Studio\",\"label\":\"Studio\",\"name\":\"mood\",\"tip\":\"Studio light.\"}"
                    + "],\"slider\":{\"min\":0,\"max\":24,\"step\":0.05,\"value\":12.5,\"live\":true,"
                    + "\"tip\":\"Turn to any hour.\"}},"
                    + "{\"name\":\"atmosphere\",\"title\":\"Atmosphere\",\"radio\":false,"
                    + "\"buttons\":["
                    + "{\"id\":\"fog\",\"label\":\"Fog\",\"tip\":\"Haze.\",\"active\":true},"
                    + "{\"id\":\"rain\",\"label\":\"Rain\",\"tip\":\"Rain.\"}"
                    + "]},"
                    + "{\"name\":\"quality\",\"title\":\"Quality\",\"radio\":true,"
                    + "\"buttons\":["
                    + "{\"id\":\"low\",\"label\":\"Low\",\"tip\":\"Light.\",\"active\":true},"
                    + "{\"id\":\"ultra\",\"label\":\"Ultra\",\"tip\":\"Heavy.\",\"disabled\":true,"
                    + "\"reason\":\"Not available on this device.\"}"
                    + "],\"extras\":[{\"id\":\"lod\",\"label\":\"LOD\",\"tip\":\"Simplify distance.\",\"active\":true}]}"
                    + "]"
                    + "}";

    @Test
    public void parsesTheSketchControlModel() {
        final CreekHud.Model model = CreekHud.parse(HUD);
        assertTrue(model.visible);
        assertEquals(4, model.groups.size());

        final CreekHud.Group camera = model.groups.get(0);
        assertEquals("camera", camera.name);
        assertEquals("Camera", camera.title);
        assertTrue(camera.radio);
        assertEquals(3, camera.buttons.size());
        assertEquals("Manual", camera.buttons.get(1).id);
        assertEquals("C", camera.buttons.get(1).key);
        assertTrue(camera.buttons.get(0).active);
        assertNotNull(camera.slider);
        assertEquals(0, camera.slider.min, 0);
        assertEquals(180, camera.slider.max, 0);
        assertEquals(0.25, camera.slider.step, 0);
        assertEquals(12.25, camera.slider.value, 0);
        assertTrue(camera.slider.live);
        assertEquals("0:12", camera.slider.readout);

        final CreekHud.Group hour = model.groups.get(1);
        assertEquals("mood", hour.buttons.get(0).name);
        assertEquals("Time of day", hour.title);
        assertNotNull(hour.slider);
        assertEquals(480, hour.slider.maxProgress());

        final CreekHud.Group quality = model.groups.get(3);
        assertTrue(quality.buttons.get(1).disabled);
        assertEquals("Not available on this device.", quality.buttons.get(1).reason);
        assertEquals(1, quality.extras.size());
        assertEquals("lod", quality.extras.get(0).id);
    }

    @Test
    public void mapsButtonsSlidersAndDisabledControlsToSketchMessages() {
        final CreekHud.Model model = CreekHud.parse(HUD);
        final CreekHud.Group camera = model.groups.get(0);
        final CreekHud.Group hour = model.groups.get(1);
        final CreekHud.Group atmosphere = model.groups.get(2);
        final CreekHud.Group quality = model.groups.get(3);

        final CreekHud.Action manual = camera.buttonAction(camera.buttons.get(1));
        assertNotNull(manual);
        assertEquals("camera", manual.name);
        assertEquals("\"Manual\"", manual.json);

        final CreekHud.Action autoMood = hour.buttonAction(hour.buttons.get(0));
        assertNotNull(autoMood);
        assertEquals("mood", autoMood.name);
        assertEquals("\"Auto\"", autoMood.json);

        final CreekHud.Action fog = atmosphere.buttonAction(atmosphere.buttons.get(0));
        assertNotNull(fog);
        assertEquals("atmosphere", fog.name);
        assertEquals("\"fog\"", fog.json);

        final CreekHud.Action disabled = quality.buttonAction(quality.buttons.get(1));
        assertNull(disabled);
        final CreekHud.Action lod = quality.buttonAction(quality.extras.get(0));
        assertNotNull(lod);
        assertEquals("quality", lod.name);
        assertEquals("\"lod\"", lod.json);

        final CreekHud.Action hourAction = hour.sliderAction(18.4);
        assertNotNull(hourAction);
        assertEquals("hour", hourAction.name);
        assertEquals("18.4", hourAction.json);

        final CreekHud.Action route = camera.sliderAction(12.25);
        assertNotNull(route);
        assertEquals("camera", route.name);
        assertEquals("12.25", route.json);

        assertNull(camera.sliderAction(Double.NaN));
    }

    @Test
    public void mapsSliderPositionsBetweenTheDeclaredRange() {
        final CreekHud.Model model = CreekHud.parse(HUD);
        final CreekHud.Slider hour = model.groups.get(1).slider;
        assertEquals(0.0, hour.valueAt(0), 0.000001);
        assertEquals(24.0, hour.valueAt(hour.maxProgress()), 0.000001);
        assertEquals(12.5, hour.valueAt(hour.progressFor(12.5)), 0.000001);
        assertEquals(12.5, hour.valueAt(250), 0.000001);
        assertEquals(0, hour.progressFor(-10));
        assertEquals(hour.maxProgress(), hour.progressFor(100));
        assertEquals(0, hour.valueAt(-5), 0.000001);
        assertEquals(24, hour.valueAt(9999), 0.000001);

        final CreekHud.Slider route = model.groups.get(0).slider;
        assertEquals(720, route.maxProgress());
        assertEquals(12.25, route.valueAt(route.progressFor(12.25)), 0.000001);
    }

    @Test
    public void skipsMalformedEntriesAndRejectsAMalformedModel() {
        final CreekHud.Model model =
                CreekHud.parse(
                        "{\"visible\":true,\"groups\":["
                                + "{\"title\":\"No name\"},"
                                + "{\"name\":\"effects\",\"buttons\":["
                                + "{\"label\":\"No id\"},"
                                + "{\"id\":\"fog\",\"label\":\"Fog\"}]},"
                                + "{\"name\":\"broken\",\"slider\":{\"min\":2,\"max\":2,\"step\":0,\"value\":2}}"
                                + "]}");
        assertEquals(2, model.groups.size());
        assertEquals(1, model.groups.get(0).buttons.size());
        assertEquals("fog", model.groups.get(0).buttons.get(0).id);
        assertEquals("Fog", model.groups.get(0).buttons.get(0).label);
        assertNull(model.groups.get(1).slider);

        final CreekHud.Model hidden = CreekHud.parse("{\"visible\":false,\"groups\":[]}");
        assertFalse(hidden.visible);
        assertTrue(hidden.groups.isEmpty());

        for (String bad : new String[] {"[]", "{}", "{\"visible\":1,\"groups\":[]}", "{not json"}) {
            try {
                CreekHud.parse(bad);
                fail("accepted " + bad);
            } catch (IllegalArgumentException expected) {
                assertFalse(expected.getMessage().isEmpty());
            }
        }
    }

    @Test
    public void comparesTheStructureWithoutTheChangingSelectionState() {
        final CreekHud.Model first = CreekHud.parse(HUD);
        final CreekHud.Model same =
                CreekHud.parse(HUD.replace("\"active\":true", "\"active\":false"));
        assertEquals(first.signature(), same.signature());

        final CreekHud.Model changed = CreekHud.parse(HUD.replace("\"Manual\"", "\"Fly\""));
        assertFalse(first.signature().equals(changed.signature()));
    }

    @Test
    public void encodesControlValuesAsStrictJson() {
        assertEquals("\"plain\"", CreekHud.stringJson("plain"));
        assertEquals("\"a\\\"b\\\\c\\n\"", CreekHud.stringJson("a\"b\\c\n"));
        assertEquals("120", CreekHud.numberJson(120.0));
        assertEquals("12.5", CreekHud.numberJson(12.5));
        assertEquals("\"Manual\"", CreekHud.stringJson("Manual"));
    }
}
