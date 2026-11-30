package com.aytutuna.amerikano;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.play.agesignals.AgeSignalsManagerFactory;
import com.google.android.play.agesignals.AgeSignalsRequest;

// The answer only decides what the player may buy; it never goes to ads or analytics.
@CapacitorPlugin(name = "Age")
public class AgePlugin extends Plugin {
    @PluginMethod
    public void required(PluginCall call) {
        // Play gives no region flag, so Android asks on the first Chips tab and every 30 days
        JSObject r = new JSObject();
        r.put("required", false);
        call.resolve(r);
    }

    @PluginMethod
    public void ask(PluginCall call) {
        AgeSignalsManagerFactory.create(getContext())
            .checkAgeSignals(AgeSignalsRequest.builder().build())
            .addOnSuccessListener(res -> {
                String range = null;
                Integer up = res.ageUpper();
                Integer low = res.ageLower();
                if (up != null && up < 18) range = "minor";
                else if (low != null && low >= 18) range = "adult";
                JSObject r = new JSObject();
                r.put("range", range == null ? JSObject.NULL : range);
                r.put("source", "google");
                call.resolve(r);
            })
            .addOnFailureListener(e -> {
                JSObject r = new JSObject();
                r.put("range", JSObject.NULL);
                r.put("source", "google");
                call.resolve(r);
            });
    }
}
