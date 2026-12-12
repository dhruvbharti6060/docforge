package __PACKAGE__;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Persistent state of the folder watcher (survives app restarts and reboots). */
public final class WatchStore {
    private static final String PREFS = "docforge_watch";
    private WatchStore() { }

    private static SharedPreferences sp(Context c) { return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    public static synchronized boolean enabled(Context c) { return sp(c).getBoolean("enabled", false); }
    public static synchronized void setEnabled(Context c, boolean on) { sp(c).edit().putBoolean("enabled", on).apply(); }

    public static synchronized JSONArray folders(Context c) {
        try { return new JSONArray(sp(c).getString("folders", "[]")); } catch (Exception e) { return new JSONArray(); }
    }
    private static void saveFolders(Context c, JSONArray a) { sp(c).edit().putString("folders", a.toString()).apply(); }

    /** baseline = ids of videos that were already there when the folder was added (they are left alone). */
    public static synchronized void addFolder(Context c, String tree, String name, String outRel, JSONArray baseline) {
        try {
            JSONArray a = folders(c), out = new JSONArray();
            for (int i = 0; i < a.length(); i++) if (!tree.equals(a.getJSONObject(i).optString("tree"))) out.put(a.get(i));
            JSONObject o = new JSONObject();
            o.put("tree", tree); o.put("name", name); o.put("outRel", outRel); o.put("baseline", baseline);
            out.put(o);
            saveFolders(c, out);
        } catch (Exception ignored) { }
    }

    public static synchronized void removeFolder(Context c, String tree) {
        try {
            JSONArray a = folders(c), out = new JSONArray();
            for (int i = 0; i < a.length(); i++) if (!tree.equals(a.getJSONObject(i).optString("tree"))) out.put(a.get(i));
            saveFolders(c, out);
        } catch (Exception ignored) { }
    }

    public static synchronized JSONObject settings(Context c) {
        try { return new JSONObject(sp(c).getString("settings", "{}")); } catch (Exception e) { return new JSONObject(); }
    }
    public static synchronized void setSettings(Context c, JSONObject o) { sp(c).edit().putString("settings", o.toString()).apply(); }

    public static synchronized int failCount(Context c, String key) {
        try { return new JSONObject(sp(c).getString("failed", "{}")).optInt(key, 0); } catch (Exception e) { return 0; }
    }
    public static synchronized void addFail(Context c, String key) {
        try { JSONObject o = new JSONObject(sp(c).getString("failed", "{}")); o.put(key, o.optInt(key, 0) + 1); sp(c).edit().putString("failed", o.toString()).apply(); } catch (Exception ignored) { }
    }
    /** Remember a video as handled so it is never picked up again (used when its original could not be deleted). */
    public static synchronized void markDone(Context c, String key) {
        try { JSONObject o = new JSONObject(sp(c).getString("failed", "{}")); o.put(key, 99); sp(c).edit().putString("failed", o.toString()).apply(); } catch (Exception ignored) { }
    }
    public static synchronized void clearFails(Context c) { sp(c).edit().putString("failed", "{}").apply(); }

    public static synchronized void log(Context c, String line) {
        try {
            JSONArray a = new JSONArray(sp(c).getString("log", "[]")), out = new JSONArray();
            int from = Math.max(0, a.length() - 39);
            for (int i = from; i < a.length(); i++) out.put(a.get(i));
            out.put(new SimpleDateFormat("d MMM HH:mm", Locale.getDefault()).format(new Date()) + "  " + line);
            sp(c).edit().putString("log", out.toString()).apply();
        } catch (Exception ignored) { }
    }
    public static synchronized JSONArray logLines(Context c) {
        try { return new JSONArray(sp(c).getString("log", "[]")); } catch (Exception e) { return new JSONArray(); }
    }
    public static synchronized void clearLog(Context c) { sp(c).edit().putString("log", "[]").apply(); }

    public static synchronized void setStatus(Context c, String s) { sp(c).edit().putString("status", s).apply(); }
    public static synchronized String status(Context c) { return sp(c).getString("status", ""); }
}
