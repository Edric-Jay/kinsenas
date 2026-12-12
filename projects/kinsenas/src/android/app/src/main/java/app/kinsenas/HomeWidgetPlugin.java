package app.kinsenas;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets the web app put its summary on the home screen widget (see KinsenasWidget). */
@CapacitorPlugin(name = "HomeWidget")
public class HomeWidgetPlugin extends Plugin {

    @PluginMethod
    public void update(PluginCall call) {
        Context context = getContext();
        SharedPreferences.Editor editor = context.getSharedPreferences(KinsenasWidget.PREFS, Context.MODE_PRIVATE).edit();
        editor.putString("label", text(call, "label", 40));
        editor.putString("amount", text(call, "amount", 40));
        editor.putString("detail", text(call, "detail", 80));
        editor.putString("next", text(call, "next", 120));
        editor.apply();
        KinsenasWidget.refresh(context);
        call.resolve();
    }

    private static String text(PluginCall call, String key, int max) {
        String value = call.getString(key, "");
        if (value == null) return "";
        return value.length() > max ? value.substring(0, max) : value;
    }
}
