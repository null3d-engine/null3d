package dev.null3d.nativehost.live;

import android.app.Activity;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.Bundle;
import android.os.PowerManager;
import android.util.Log;

/**
 * Logs how warm the phone is and closes at once. A test that compares starts asks for it between two
 * of them, while nothing else of the app runs.
 */
public final class HeatActivity extends Activity {
    private static final String TAG = "Null3DCreek";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        final Intent battery = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        final int tenths = battery == null ? -1 : battery.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1);
        Log.i(
                TAG,
                "NULL3D_HEAT {\"batteryTenthsC\":"
                        + tenths
                        + ",\"thermalStatus\":"
                        + getSystemService(PowerManager.class).getCurrentThermalStatus()
                        + "}");
        finish();
    }
}
