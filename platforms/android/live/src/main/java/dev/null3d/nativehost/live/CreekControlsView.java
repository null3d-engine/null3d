package dev.null3d.nativehost.live;

import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * A native overlay that shows the control model of the running showcase sketch. It parses the hud
 * message and forwards a control's existing message and value back to the sketch, so the sketch
 * stays the only owner of the mask, time, effects and camera state.
 */
final class CreekControlsView extends FrameLayout {
    private static final String TAG = "Null3DCreekControls";

    private static final int COLOR_TEXT = 0xFFF1F5F9;
    private static final int COLOR_MUTED = 0xFFB8C4D0;
    private static final int COLOR_DISABLED = 0x80F1F5F9;
    private static final int COLOR_ACCENT = 0xFF3B82F6;
    private static final int COLOR_CONTROL = 0xFF2A3340;
    private static final int COLOR_CONTROL_PRESSED = 0xFF3D4B5C;
    private static final int COLOR_PANEL = 0xE61A1F27;
    private static final int COLOR_PANEL_EDGE = 0x55FFFFFF;

    private static final int PANEL_MAX_WIDTH_DP = 300;
    private static final int PANEL_MARGIN_DP = 12;

    /** Receives one validated control action for the sketch. */
    interface Sender {
        void send(String name, String json);
    }

    private static final class ButtonEntry {
        CreekHud.Group group;
        CreekHud.Button data;
        final Button view;
        final boolean extra;

        ButtonEntry(
                CreekHud.Group group, CreekHud.Button data, Button view, boolean extra) {
            this.group = group;
            this.data = data;
            this.view = view;
            this.extra = extra;
        }
    }

    private static final class SliderEntry {
        CreekHud.Group group;
        final SeekBar seek;
        final TextView readout;
        boolean dragging;

        SliderEntry(CreekHud.Group group, SeekBar seek, TextView readout) {
            this.group = group;
            this.seek = seek;
            this.readout = readout;
        }
    }

    private final LinearLayout dock;
    private final LinearLayout panel;
    private final LinearLayout tabs;
    private final HorizontalScrollView tabsScroll;
    private final LinearLayout sections;
    private final MaxHeightScrollView body;
    private final Button toggle;
    private final Map<String, Button> tabViews = new LinkedHashMap<>();
    private final Map<String, View> sectionViews = new LinkedHashMap<>();
    private final Map<String, SliderEntry> sliders = new LinkedHashMap<>();
    private final List<ButtonEntry> buttons = new ArrayList<>();
    private float density = 1f;
    private CreekHud.Model model;
    private String signature = "";
    private String activeTab = "";
    private boolean panelOpen;
    private Sender sender;

    CreekControlsView(Context context) {
        super(context);
        density = context.getResources().getDisplayMetrics().density;
        if (!(density > 0f)) density = 1f;
        setVisibility(GONE);
        setClickable(false);
        setFocusable(false);
        setClipChildren(false);

        dock = new LinearLayout(context);
        dock.setOrientation(LinearLayout.VERTICAL);
        dock.setGravity(Gravity.END);
        dock.setClickable(false);
        dock.setFocusable(false);

        panel = new LinearLayout(context);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackground(panelBackground());
        panel.setPadding(dp(10), dp(8), dp(10), dp(10));
        panel.setClickable(true);
        panel.setFocusable(false);
        panel.setVisibility(GONE);

        tabsScroll = new HorizontalScrollView(context);
        tabsScroll.setHorizontalScrollBarEnabled(false);
        tabsScroll.setFillViewport(true);
        tabs = new LinearLayout(context);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setFocusable(false);
        tabsScroll.addView(
                tabs,
                new HorizontalScrollView.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT));

        body = new MaxHeightScrollView(context);
        body.setFillViewport(true);
        body.setVerticalScrollBarEnabled(true);
        sections = new LinearLayout(context);
        sections.setOrientation(LinearLayout.VERTICAL);
        sections.setFocusable(false);
        body.addView(
                sections,
                new ScrollView.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT));

        panel.addView(
                tabsScroll,
                new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT));
        panel.addView(
                body,
                new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT));
        dock.addView(
                panel,
                new LinearLayout.LayoutParams(dp(PANEL_MAX_WIDTH_DP), ViewGroup.LayoutParams.WRAP_CONTENT));

        toggle = makeButton("Controls", false);
        toggle.setOnClickListener(v -> setPanelOpen(!panelOpen));
        final LinearLayout.LayoutParams toggleParams =
                new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        toggleParams.gravity = Gravity.END;
        toggleParams.topMargin = dp(8);
        dock.addView(toggle, toggleParams);

        final FrameLayout.LayoutParams dockParams =
                new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT);
        dockParams.setMargins(dp(PANEL_MARGIN_DP), dp(PANEL_MARGIN_DP), dp(PANEL_MARGIN_DP), dp(PANEL_MARGIN_DP));
        addView(dock, dockParams);
        updatePanelWidth();

        setOnApplyWindowInsetsListener(
                (view, insets) -> {
                    setPadding(
                            0,
                            0,
                            insets.getSystemWindowInsetRight(),
                            insets.getSystemWindowInsetBottom());
                    updatePanelWidth();
                    return insets;
                });
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        requestApplyInsets();
    }

    @Override
    protected void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        updatePanelWidth();
    }

    private void updatePanelWidth() {
        final int screenWidth = getResources().getDisplayMetrics().widthPixels;
        final int available =
                Math.max(0, screenWidth - getPaddingLeft() - getPaddingRight() - dp(PANEL_MARGIN_DP * 2));
        final int panelWidth = Math.max(dp(160), Math.min(dp(PANEL_MAX_WIDTH_DP), available));
        final ViewGroup.LayoutParams params = panel.getLayoutParams();
        if (params != null && params.width != panelWidth) {
            params.width = panelWidth;
            panel.setLayoutParams(params);
        }
    }

    void setSender(Sender value) {
        sender = value;
    }

    /** Applies one raw hud message. A malformed message leaves the current controls in place. */
    void onHud(String json) {
        final CreekHud.Model parsed;
        try {
            parsed = CreekHud.parse(json);
        } catch (IllegalArgumentException error) {
            Log.w(TAG, "dropped invalid hud message: " + error.getMessage());
            return;
        }
        model = parsed;
        applyModel();
    }

    /** Shows or hides the control panel while its toggle stays available. */
    void setPanelOpen(boolean open) {
        panelOpen = open;
        panel.setVisibility(open ? VISIBLE : GONE);
        toggle.setSelected(open);
    }

    private void applyModel() {
        if (model == null || !model.visible || model.groups.isEmpty()) {
            setVisibility(GONE);
            return;
        }
        setVisibility(VISIBLE);
        final String nextSignature = model.signature();
        if (!nextSignature.equals(signature)) {
            rebuild(nextSignature);
        }
        applyState();
    }

    private void rebuild(String nextSignature) {
        signature = nextSignature;
        tabs.removeAllViews();
        sections.removeAllViews();
        tabViews.clear();
        sectionViews.clear();
        sliders.clear();
        buttons.clear();
        boolean found = false;
        for (CreekHud.Group group : model.groups) {
            if (group.name.equals(activeTab)) found = true;
        }
        if (!found && !model.groups.isEmpty()) activeTab = model.groups.get(0).name;
        for (CreekHud.Group group : model.groups) {
            addTab(group);
            addSection(group);
        }
        selectTab(activeTab);
        panel.setVisibility(panelOpen ? VISIBLE : GONE);
        toggle.setSelected(panelOpen);
    }

    private void addTab(CreekHud.Group group) {
        final Button tab = makeButton(group.title, true);
        tab.setOnClickListener(v -> selectTab(group.name));
        final LinearLayout.LayoutParams params =
                new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.setMargins(0, 0, dp(6), dp(6));
        tabs.addView(tab, params);
        tabViews.put(group.name, tab);
    }

    private void addSection(CreekHud.Group group) {
        final LinearLayout section = new LinearLayout(getContext());
        section.setOrientation(LinearLayout.VERTICAL);
        section.setFocusable(false);
        if (group.slider != null) addSlider(section, group, group.slider);
        for (CreekHud.Button button : group.buttons) addButtonRow(section, group, button, false);
        for (CreekHud.Button button : group.extras) addButtonRow(section, group, button, true);
        sections.addView(
                section,
                new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        sectionViews.put(group.name, section);
        section.setVisibility(group.name.equals(activeTab) ? VISIBLE : GONE);
    }

    private void addSlider(LinearLayout section, CreekHud.Group group, CreekHud.Slider slider) {
        final TextView readout = new TextView(getContext());
        readout.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        readout.setTextColor(COLOR_MUTED);
        readout.setSingleLine(true);
        section.addView(readout, matchWrap(dp(2), dp(2), 0, 0));
        final SeekBar seek = new SeekBar(getContext());
        seek.setMax(slider.maxProgress());
        seek.setProgress(slider.progressFor(slider.value));
        seek.setPadding(0, 0, 0, 0);
        seek.setFocusable(false);
        seek.setFocusableInTouchMode(false);
        seek.setContentDescription(group.title);
        final SliderEntry entry = new SliderEntry(group, seek, readout);
        readout.setText(formatSliderValue(group, slider, slider.value));
        seek.setOnSeekBarChangeListener(
                new SeekBar.OnSeekBarChangeListener() {
                    @Override
                    public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                        if (!fromUser) return;
                        final CreekHud.Slider current = entry.group.slider;
                        if (current == null) return;
                        final double value = current.valueAt(progress);
                        entry.readout.setText(formatSliderValue(entry.group, current, value));
                        send(entry.group.sliderAction(value));
                    }

                    @Override
                    public void onStartTrackingTouch(SeekBar bar) {
                        entry.dragging = true;
                    }

                    @Override
                    public void onStopTrackingTouch(SeekBar bar) {
                        entry.dragging = false;
                        final CreekHud.Slider current = entry.group.slider;
                        if (current == null) return;
                        final double value = current.valueAt(bar.getProgress());
                        bar.setProgress(current.progressFor(value));
                    }
                });
        section.addView(
                seek,
                new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        sliders.put(group.name, entry);
    }

    private void addButtonRow(
            LinearLayout section, CreekHud.Group group, CreekHud.Button button, boolean extra) {
        final String label =
                button.key == null || button.key.isEmpty()
                        ? button.label
                        : button.label + " (" + button.key + ")";
        final Button view = makeButton(label, false);
        view.setOnClickListener(
                v -> {
                    if (entryDisabled(v)) return;
                    final ButtonEntry entry = entryFor(v);
                    if (entry != null) send(entry.group.buttonAction(entry.data));
                });
        final int top = extra ? dp(4) : dp(2);
        final int bottom = extra ? dp(6) : dp(4);
        section.addView(view, matchWrap(top, bottom, 0, 0));
        final ButtonEntry entry = new ButtonEntry(group, button, view, extra);
        view.setTag(entry);
        buttons.add(entry);
    }

    private boolean entryDisabled(View view) {
        final Object tag = view.getTag();
        return tag instanceof ButtonEntry && ((ButtonEntry) tag).data.disabled;
    }

    private ButtonEntry entryFor(View view) {
        final Object tag = view.getTag();
        return tag instanceof ButtonEntry ? (ButtonEntry) tag : null;
    }

    private void selectTab(String name) {
        if (model == null) return;
        boolean selected = false;
        for (CreekHud.Group group : model.groups) {
            if (group.name.equals(name)) {
                activeTab = name;
                selected = true;
                break;
            }
        }
        if (!selected && !model.groups.isEmpty()) activeTab = model.groups.get(0).name;
        for (Map.Entry<String, Button> tab : tabViews.entrySet()) {
            tab.getValue().setSelected(tab.getKey().equals(activeTab));
        }
        for (Map.Entry<String, View> section : sectionViews.entrySet()) {
            section.getValue().setVisibility(section.getKey().equals(activeTab) ? VISIBLE : GONE);
        }
        body.scrollTo(0, 0);
    }

    private void applyState() {
        for (Map.Entry<String, Button> tab : tabViews.entrySet()) {
            tab.getValue().setSelected(tab.getKey().equals(activeTab));
        }
        int buttonIndex = 0;
        for (CreekHud.Group group : model.groups) {
            final SliderEntry sliderEntry = sliders.get(group.name);
            if (sliderEntry != null && group.slider != null) {
                sliderEntry.group = group;
                if (!sliderEntry.dragging) {
                    final CreekHud.Slider slider = group.slider;
                    sliderEntry.seek.setMax(slider.maxProgress());
                    sliderEntry.seek.setProgress(slider.progressFor(slider.value));
                    sliderEntry.readout.setText(formatSliderValue(group, slider, slider.value));
                }
            }
            for (CreekHud.Button data : group.buttons) {
                if (buttonIndex >= buttons.size()) break;
                final ButtonEntry entry = buttons.get(buttonIndex++);
                entry.group = group;
                entry.data = data;
                applyButton(entry);
            }
            for (CreekHud.Button data : group.extras) {
                if (buttonIndex >= buttons.size()) break;
                final ButtonEntry entry = buttons.get(buttonIndex++);
                entry.group = group;
                entry.data = data;
                applyButton(entry);
            }
        }
    }

    private void applyButton(ButtonEntry entry) {
        final Button view = entry.view;
        final CreekHud.Button data = entry.data;
        view.setSelected(data.active);
        view.setEnabled(!data.disabled);
        view.setAlpha(data.disabled ? 0.45f : 1f);
        view.setTextColor(data.active ? COLOR_TEXT : data.disabled ? COLOR_DISABLED : COLOR_MUTED);
        final String description =
                data.disabled && data.reason != null && !data.reason.isEmpty()
                        ? data.tip + " " + data.reason
                        : data.tip;
        view.setContentDescription(description);
    }

    private void send(CreekHud.Action action) {
        if (action == null || sender == null) return;
        sender.send(action.name, action.json);
    }

    private String formatSliderValue(
            CreekHud.Group group, CreekHud.Slider slider, double value) {
        final String base;
        if (slider.readout != null && !slider.readout.isEmpty()) {
            base = slider.readout;
        } else if ("hour".equals(group.name)) {
            base = formatHour(value);
        } else {
            base = formatNumber(value);
        }
        return slider.live ? base + "  (Auto)" : base;
    }

    private static String formatHour(double value) {
        final double wrapped = ((value % 24d) + 24d) % 24d;
        final int minutes = ((int) Math.round(wrapped * 60d)) % 1440;
        return String.format(Locale.ROOT, "%02d:%02d", minutes / 60, minutes % 60);
    }

    private static String formatNumber(double value) {
        final double rounded = Math.round(value * 100d) / 100d;
        if (rounded == Math.rint(rounded)) return Long.toString((long) rounded);
        return String.format(Locale.ROOT, "%.2f", rounded);
    }

    private Button makeButton(String text, boolean tab) {
        final Button button = new Button(getContext());
        button.setAllCaps(false);
        button.setText(text);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, tab ? 13 : 14);
        button.setTypeface(Typeface.DEFAULT, tab ? Typeface.BOLD : Typeface.NORMAL);
        button.setTextColor(COLOR_TEXT);
        button.setFocusable(false);
        button.setFocusableInTouchMode(false);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(0);
        button.setMinimumHeight(0);
        button.setPadding(tab ? dp(10) : dp(12), tab ? dp(6) : dp(8), tab ? dp(10) : dp(12), tab ? dp(6) : dp(8));
        button.setBackground(buttonBackground());
        button.setStateListAnimator(null);
        button.setElevation(0f);
        return button;
    }

    private StateListDrawable buttonBackground() {
        final StateListDrawable states = new StateListDrawable();
        states.addState(
                new int[] {-android.R.attr.state_enabled},
                rounded(0x552A3340, dp(8)));
        states.addState(
                new int[] {android.R.attr.state_selected},
                rounded(COLOR_ACCENT, dp(8)));
        states.addState(
                new int[] {android.R.attr.state_pressed},
                rounded(COLOR_CONTROL_PRESSED, dp(8)));
        states.addState(new int[] {}, rounded(COLOR_CONTROL, dp(8)));
        return states;
    }

    private GradientDrawable panelBackground() {
        final GradientDrawable background = new GradientDrawable();
        background.setColor(COLOR_PANEL);
        background.setCornerRadius(dp(12));
        background.setStroke(dp(1), COLOR_PANEL_EDGE);
        return background;
    }

    private static GradientDrawable rounded(int color, int radius) {
        final GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(radius);
        return drawable;
    }

    private LinearLayout.LayoutParams matchWrap(int top, int bottom, int left, int right) {
        final LinearLayout.LayoutParams params =
                new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.setMargins(left, top, right, bottom);
        return params;
    }

    private int dp(int value) {
        return Math.round(value * density);
    }

    // Package-private accessors for the emulator interaction probe.
    CreekHud.Model currentModel() {
        return model;
    }

    boolean isPanelOpen() {
        return panelOpen;
    }

    View toggleView() {
        return toggle;
    }

    View panelView() {
        return panel;
    }

    View tabView(String groupName) {
        return tabViews.get(groupName);
    }

    Button buttonView(String groupName, String id, boolean extra) {
        for (ButtonEntry entry : buttons) {
            if (entry.group.name.equals(groupName)
                    && entry.extra == extra
                    && entry.data.id.equals(id)) {
                return entry.view;
            }
        }
        return null;
    }

    SeekBar sliderView(String groupName) {
        final SliderEntry entry = sliders.get(groupName);
        return entry == null ? null : entry.seek;
    }

    private static final class MaxHeightScrollView extends ScrollView {
        MaxHeightScrollView(Context context) {
            super(context);
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            final float density = getResources().getDisplayMetrics().density;
            final int maxHeight =
                    Math.max(
                            Math.round(120 * (density > 0f ? density : 1f)),
                            Math.round(getResources().getDisplayMetrics().heightPixels * 0.38f));
            final int bounded = MeasureSpec.makeMeasureSpec(maxHeight, MeasureSpec.AT_MOST);
            super.onMeasure(widthMeasureSpec, bounded);
        }
    }
}
