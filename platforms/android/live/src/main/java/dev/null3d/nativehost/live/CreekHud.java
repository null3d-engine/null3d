package dev.null3d.nativehost.live;

import dev.null3d.nativehost.StrictJson;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * The control model that a showcase sketch posts in its hud message. The parser keeps the sketch's
 * state on the sketch: a control action names the message and JSON value that the sketch already
 * answers, and the next hud message carries the updated state back.
 */
final class CreekHud {
    private static final int MAX_GROUPS = 32;
    private static final int MAX_BUTTONS = 64;

    private CreekHud() {}

    /** One message to the sketch, with its name and strict JSON value. */
    static final class Action {
        final String name;
        final String json;

        Action(String name, String json) {
            this.name = name;
            this.json = json;
        }
    }

    /** One button of a control group, as the sketch described it. */
    static final class Button {
        final String id;
        final String label;
        final String name;
        final String tip;
        final String key;
        final String reason;
        final boolean active;
        final boolean disabled;

        Button(
                String id,
                String label,
                String name,
                String tip,
                String key,
                String reason,
                boolean active,
                boolean disabled) {
            this.id = id;
            this.label = label;
            this.name = name;
            this.tip = tip;
            this.key = key;
            this.reason = reason;
            this.active = active;
            this.disabled = disabled;
        }
    }

    /** One continuous control of a group. */
    static final class Slider {
        final double min;
        final double max;
        final double step;
        final double value;
        final boolean live;
        final String tip;
        final String readout;

        Slider(
                double min,
                double max,
                double step,
                double value,
                boolean live,
                String tip,
                String readout) {
            this.min = min;
            this.max = max;
            this.step = step;
            this.value = value;
            this.live = live;
            this.tip = tip;
            this.readout = readout;
        }

        /** The number of whole slider steps between the two ends, bounded for the native track. */
        int maxProgress() {
            final double span = max - min;
            final double raw = step > 0 ? span / step : 100;
            if (!(raw > 0) || !Double.isFinite(raw)) return 100;
            return Math.max(1, Math.min(1000, (int) Math.round(raw)));
        }

        /** The slider position for a value, clamped to the track. */
        int progressFor(double input) {
            final double clamped = Math.min(max, Math.max(min, input));
            final int progressMax = maxProgress();
            return Math.max(0, Math.min(progressMax, (int) Math.round((clamped - min) / (max - min) * progressMax)));
        }

        /** The value at a slider position, snapped to the declared step. */
        double valueAt(int progress) {
            final int progressMax = maxProgress();
            final int clamped = Math.max(0, Math.min(progressMax, progress));
            final double span = max - min;
            final double raw = min + span * clamped / progressMax;
            final double snapped =
                    step > 0 ? min + Math.round((raw - min) / step) * step : raw;
            return round6(Math.min(max, Math.max(min, snapped)));
        }

        boolean contains(double input) {
            return Double.isFinite(input) && input >= min && input <= max;
        }
    }

    /** One named group of controls, such as the camera modes or the effects. */
    static final class Group {
        final String name;
        final String title;
        final boolean radio;
        final List<Button> buttons;
        final List<Button> extras;
        final Slider slider;

        Group(
                String name,
                String title,
                boolean radio,
                List<Button> buttons,
                List<Button> extras,
                Slider slider) {
            this.name = name;
            this.title = title;
            this.radio = radio;
            this.buttons = Collections.unmodifiableList(buttons);
            this.extras = Collections.unmodifiableList(extras);
            this.slider = slider;
        }

        Action buttonAction(Button button) {
            if (button == null || button.disabled) return null;
            final String message = button.name == null || button.name.isEmpty() ? name : button.name;
            return new Action(message, stringJson(button.id));
        }

        Action sliderAction(double value) {
            if (slider == null || !Double.isFinite(value)) return null;
            final double clamped = Math.min(slider.max, Math.max(slider.min, value));
            return new Action(name, numberJson(round6(clamped)));
        }
    }

    /** One hud message's complete control model. */
    static final class Model {
        final boolean visible;
        final List<Group> groups;

        Model(boolean visible, List<Group> groups) {
            this.visible = visible;
            this.groups = Collections.unmodifiableList(groups);
        }

        /** The parts that need a new view tree when they change. */
        String signature() {
            final StringBuilder out = new StringBuilder();
            for (Group group : groups) {
                out.append("g\u001f")
                        .append(group.name)
                        .append('\u001e')
                        .append(group.title)
                        .append('\u001e')
                        .append(group.radio ? '1' : '0');
                for (Button button : group.buttons) appendButton(out, button, false);
                for (Button button : group.extras) appendButton(out, button, true);
                if (group.slider != null) {
                    final Slider slider = group.slider;
                    out.append("|s\u001f")
                            .append(slider.min)
                            .append('\u001e')
                            .append(slider.max)
                            .append('\u001e')
                            .append(slider.step);
                }
            }
            return out.toString();
        }

        private static void appendButton(StringBuilder out, Button button, boolean extra) {
            out.append("|b\u001f")
                    .append(extra ? '1' : '0')
                    .append('\u001e')
                    .append(button.id)
                    .append('\u001e')
                    .append(button.label)
                    .append('\u001e')
                    .append(button.key == null ? "" : button.key);
        }
    }

    /** Parses one hud message. Throws IllegalArgumentException when its shape is wrong. */
    static Model parse(String json) {
        final Object parsed = StrictJson.parse(json);
        if (!(parsed instanceof Map<?, ?>)) {
            throw new IllegalArgumentException("the hud message must be a JSON object.");
        }
        final Map<?, ?> root = (Map<?, ?>) parsed;
        boolean visible = true;
        if (root.containsKey("visible")) {
            final Object value = root.get("visible");
            if (!(value instanceof Boolean)) {
                throw new IllegalArgumentException("the hud visible field must be a boolean.");
            }
            visible = (Boolean) value;
        }
        final Object rawGroups = root.get("groups");
        if (!(rawGroups instanceof List<?>)) {
            throw new IllegalArgumentException("the hud message must hold a groups list.");
        }
        final List<Group> groups = new ArrayList<>();
        for (Object raw : (List<?>) rawGroups) {
            if (groups.size() >= MAX_GROUPS) break;
            if (!(raw instanceof Map<?, ?>)) continue;
            final Group group = parseGroup((Map<?, ?>) raw);
            if (group != null) groups.add(group);
        }
        return new Model(visible, groups);
    }

    private static Group parseGroup(Map<?, ?> map) {
        final String name = string(map.get("name"));
        if (name == null || name.isEmpty()) return null;
        final String titleValue = string(map.get("title"));
        final String title = titleValue == null || titleValue.isEmpty() ? name : titleValue;
        final boolean radio = bool(map.get("radio"));
        final List<Button> buttons = parseButtons(map.get("buttons"));
        final List<Button> extras = parseButtons(map.get("extras"));
        Slider slider = null;
        final Object rawSlider = map.get("slider");
        if (rawSlider instanceof Map<?, ?>) slider = parseSlider((Map<?, ?>) rawSlider);
        return new Group(name, title, radio, buttons, extras, slider);
    }

    private static List<Button> parseButtons(Object rawList) {
        final List<Button> buttons = new ArrayList<>();
        if (!(rawList instanceof List<?>)) return buttons;
        for (Object raw : (List<?>) rawList) {
            if (buttons.size() >= MAX_BUTTONS) break;
            if (!(raw instanceof Map<?, ?>)) continue;
            final Map<?, ?> map = (Map<?, ?>) raw;
            final String id = string(map.get("id"));
            if (id == null || id.isEmpty()) continue;
            final String labelValue = string(map.get("label"));
            final String label = labelValue == null || labelValue.isEmpty() ? id : labelValue;
            final String name = nonEmptyString(map.get("name"));
            final String tip = stringOrEmpty(map.get("tip"));
            final String key = nonEmptyString(map.get("key"));
            final String reason = nonEmptyString(map.get("reason"));
            buttons.add(
                    new Button(
                            id,
                            label,
                            name,
                            tip,
                            key,
                            reason,
                            bool(map.get("active")),
                            bool(map.get("disabled"))));
        }
        return buttons;
    }

    private static Slider parseSlider(Map<?, ?> map) {
        final Double min = number(map.get("min"));
        final Double max = number(map.get("max"));
        final Double step = number(map.get("step"));
        final Double value = number(map.get("value"));
        if (min == null || max == null || step == null || value == null) return null;
        if (!(max > min) || !(step > 0)) return null;
        return new Slider(
                min,
                max,
                step,
                Math.min(max, Math.max(min, value)),
                bool(map.get("live")),
                stringOrEmpty(map.get("tip")),
                nonEmptyString(map.get("readout")));
    }

    private static String string(Object value) {
        return value instanceof String ? (String) value : null;
    }

    private static String stringOrEmpty(Object value) {
        final String text = string(value);
        return text == null ? "" : text;
    }

    private static String nonEmptyString(Object value) {
        final String text = string(value);
        return text == null || text.isEmpty() ? null : text;
    }

    private static boolean bool(Object value) {
        return value instanceof Boolean && (Boolean) value;
    }

    private static Double number(Object value) {
        if (!(value instanceof Number)) return null;
        final double result = ((Number) value).doubleValue();
        return Double.isFinite(result) ? result : null;
    }

    private static double round6(double value) {
        return Math.round(value * 1_000_000d) / 1_000_000d;
    }

    /** A JSON string literal for a control value. */
    static String stringJson(String value) {
        final StringBuilder out = new StringBuilder(value.length() + 2);
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            final char ch = value.charAt(i);
            switch (ch) {
                case '"':
                    out.append("\\\"");
                    break;
                case '\\':
                    out.append("\\\\");
                    break;
                case '\b':
                    out.append("\\b");
                    break;
                case '\f':
                    out.append("\\f");
                    break;
                case '\n':
                    out.append("\\n");
                    break;
                case '\r':
                    out.append("\\r");
                    break;
                case '\t':
                    out.append("\\t");
                    break;
                default:
                    if (ch < 0x20) {
                        out.append(String.format("\\u%04x", (int) ch));
                    } else {
                        out.append(ch);
                    }
            }
        }
        out.append('"');
        return out.toString();
    }

    /** A JSON number literal for a finite control value. */
    static String numberJson(double value) {
        if (!Double.isFinite(value)) throw new IllegalArgumentException("a finite number is required.");
        if (value == Math.rint(value) && Math.abs(value) < 1e15) {
            return Long.toString((long) value);
        }
        return Double.toString(value);
    }
}
