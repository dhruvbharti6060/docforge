package __PACKAGE__;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.Process;
import android.os.SystemClock;
import android.provider.DocumentsContract;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Watches the folders the user chose and compresses every NEW video, one at a time, at low priority.
 * After a verified success the original is deleted. After each video it rests so that, averaged over time,
 * it uses about "duty" percent of the time (default 40%).
 */
public class WatchService extends Service {
    static final int ID = 4110;
    static final String ACTION_SCAN = "docforge.SCAN";

    private Thread worker;
    private volatile boolean running;
    private final Object wake = new Object();
    private volatile VideoEngine engine;
    private final Map<String, Long> seen = new HashMap<>();
    private PowerManager.WakeLock wl;

    private static final class Job {
        String tree, docId, name, outRel, key;
        long size;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        DocForgeService.ensureChannel(this);
        Notification n = DocForgeService.build(this, "Watching your folders for new videos", true);
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(ID, n);
        if (intent != null && ACTION_SCAN.equals(intent.getAction())) { synchronized (wake) { wake.notifyAll(); } }
        if (worker == null || !worker.isAlive()) {
            running = true;
            worker = new Thread(this::loop, "df-watch");
            worker.start();
        }
        return START_STICKY;
    }

    // Only used if the system falls back to a time-limited service type.
    public void onTimeout(int startId, int fgsType) { stopSelf(); }

    @Override
    public void onDestroy() {
        running = false;
        VideoEngine e = engine;
        if (e != null) e.cancel();
        synchronized (wake) { wake.notifyAll(); }
        releaseLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    // ---------------------------------------------------------------- main loop

    private void loop() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        while (running) {
            try {
                if (!WatchStore.enabled(this)) break;
                cycle();
            } catch (Throwable t) {
                WatchStore.log(this, "Problem: " + t.getMessage());
            }
            scheduleAlarm();
            synchronized (wake) {
                try { wake.wait(60_000); } catch (InterruptedException ie) { break; }
            }
        }
        try { stopForeground(true); } catch (Throwable ignored) { }
        stopSelf();
    }

    private void cycle() throws Exception {
        JSONArray folders = WatchStore.folders(this);
        if (folders.length() == 0) { status("No folders added yet"); return; }
        List<Job> jobs = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (int f = 0; f < folders.length(); f++) {
            JSONObject fo = folders.getJSONObject(f);
            Uri tree = Uri.parse(fo.getString("tree"));
            Set<String> base = new HashSet<>();
            JSONArray b = fo.optJSONArray("baseline");
            if (b != null) for (int i = 0; i < b.length(); i++) base.add(b.getString(i));
            List<VideoEngine.Item> items = new ArrayList<>();
            try { VideoEngine.listVideos(this, tree, DocumentsContract.getTreeDocumentId(tree), items, 0); }
            catch (Exception e) { WatchStore.log(this, "Cannot read folder " + fo.optString("name") + " (permission lost?)"); continue; }
            for (VideoEngine.Item it : items) {
                if (base.contains(it.docId) || it.name == null || it.name.contains("-compressed")) continue;
                String key = fo.getString("tree") + "|" + it.docId;
                if (WatchStore.failCount(this, key) >= 3) continue;
                Long prev = seen.get(key);
                seen.put(key, it.size);
                if (prev == null || prev != it.size || it.size <= 0) continue;                 // still being written?
                if (it.lastModified > 0 && now - it.lastModified < 15_000) continue;
                Job j = new Job();
                j.tree = fo.getString("tree"); j.docId = it.docId; j.name = it.name; j.size = it.size; j.key = key;
                j.outRel = fo.optString("outRel", "");
                jobs.add(j);
            }
        }
        if (jobs.isEmpty()) { status("Watching " + folders.length() + " folder" + (folders.length() == 1 ? "" : "s") + " · nothing new"); return; }
        for (int i = 0; i < jobs.size() && running && WatchStore.enabled(this); i++) {
            String gate = gate();
            while (gate != null && running && WatchStore.enabled(this)) { status(gate); sleepMs(30_000); gate = gate(); }
            if (!running || !WatchStore.enabled(this)) return;
            process(jobs.get(i), jobs.size() - i - 1);
        }
        status("Watching " + folders.length() + " folder" + (folders.length() == 1 ? "" : "s") + " · all caught up");
    }

    private void process(final Job job, int waiting) {
        JSONObject st = WatchStore.settings(this);
        VideoEngine.Settings s = new VideoEngine.Settings();
        s.crf = st.optInt("crf", 23); s.capH = st.optInt("h", 0); s.fps = st.optInt("fps", 0);
        s.hevc = "h265".equals(st.optString("codec", "h264"));
        s.audioBps = st.optInt("audioBps", 128000); s.noAudio = st.optBoolean("noAudio", false);
        boolean del = st.optBoolean("deleteOriginal", true);
        int duty = Math.max(10, Math.min(100, st.optInt("duty", 40)));

        final Uri src = DocumentsContract.buildDocumentUriUsingTree(Uri.parse(job.tree), job.docId);
        final File out = new File(getCacheDir(), "watch-" + System.currentTimeMillis() + ".mp4");
        final String more = waiting > 0 ? " · " + waiting + " more waiting" : "";
        status("Compressing " + job.name + more);
        acquireLock();
        long t0 = SystemClock.elapsedRealtime();
        VideoEngine ve = new VideoEngine(this);
        engine = ve;
        VideoEngine.Result r = ve.compress(src, s, out, (pct, written) ->
            status("Compressing " + job.name + (pct >= 0 ? " · " + pct + "%" : "") + " · " + (written >> 20) + " MB written" + more));
        engine = null;
        releaseLock();
        long busy = SystemClock.elapsedRealtime() - t0;

        if (!running) { out.delete(); return; }
        if (!r.ok) {
            WatchStore.addFail(this, job.key);
            WatchStore.log(this, "Could not compress " + job.name + ": " + r.error + " (original kept)");
            out.delete();
        } else {
            try {
                VideoEngine.Saved sv = ve.save(out, job.name, job.outRel);
                out.delete();
                String res = (r.inSize >> 20) + " MB → " + (r.outSize >> 20) + " MB, saved to " + sv.where;
                if (!sv.verified) {
                    WatchStore.markDone(this, job.key);
                    WatchStore.log(this, job.name + ": " + res + ". Could not verify the saved copy, so the original was kept.");
                } else if (del) {
                    boolean gone = VideoEngine.deleteOriginal(this, src);
                    if (!gone) WatchStore.markDone(this, job.key);
                    WatchStore.log(this, job.name + ": " + res + (gone ? ". Original deleted." : ". Android did not allow deleting the original."));
                } else {
                    WatchStore.markDone(this, job.key);
                    WatchStore.log(this, job.name + ": " + res + ".");
                }
            } catch (Throwable t) {
                out.delete();
                WatchStore.addFail(this, job.key);
                WatchStore.log(this, job.name + ": compressed but saving failed (" + t.getMessage() + "). Original kept.");
            }
        }
        // rest so the phone stays smooth: busy / (busy + rest) ~= duty%
        long rest = Math.min(busy * (100 - duty) / duty, 20L * 60 * 1000);
        if (rest > 1000 && running) { status("Resting to keep your phone responsive (" + (rest / 1000) + " s)"); sleepMs(rest); }
    }

    // ---------------------------------------------------------------- helpers

    private String gate() {
        JSONObject st = WatchStore.settings(this);
        boolean charging = false; int pct = 100;
        Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (b != null) {
            charging = b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
            int lvl = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), sc = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            if (lvl >= 0 && sc > 0) pct = lvl * 100 / sc;
        }
        if (st.optBoolean("onlyCharging", false) && !charging) return "Waiting for the charger";
        if (!charging && pct < 20) return "Battery below 20%: paused";
        if (Build.VERSION.SDK_INT >= 29) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && pm.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_MODERATE) return "Phone is warm: pausing to cool down";
        }
        return null;
    }

    private void status(String text) {
        WatchStore.setStatus(this, text);
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(ID, DocForgeService.build(this, text, true));
        } catch (Throwable ignored) { }
    }

    private void sleepMs(long ms) {
        long end = SystemClock.elapsedRealtime() + ms;
        synchronized (wake) {
            while (running && SystemClock.elapsedRealtime() < end) {
                try { wake.wait(Math.max(1, Math.min(5000, end - SystemClock.elapsedRealtime()))); } catch (InterruptedException e) { return; }
            }
        }
    }

    private void acquireLock() {
        try {
            if (wl == null) { PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE); if (pm != null) wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "docforge:watch"); }
            if (wl != null && !wl.isHeld()) wl.acquire(3L * 60 * 60 * 1000);
        } catch (Throwable ignored) { }
    }

    private void releaseLock() {
        try { if (wl != null && wl.isHeld()) wl.release(); } catch (Throwable ignored) { }
    }

    /** A gentle alarm every ~5 minutes so scanning continues while the phone sleeps. */
    private void scheduleAlarm() {
        try {
            AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
            Intent i = new Intent(this, WatchService.class).setAction(ACTION_SCAN);
            int fl = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pi = Build.VERSION.SDK_INT >= 26 ? PendingIntent.getForegroundService(this, 77, i, fl) : PendingIntent.getService(this, 77, i, fl);
            if (am != null) am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 5 * 60 * 1000L, pi);
        } catch (Throwable ignored) { }
    }
}
