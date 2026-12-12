package __PACKAGE__;

import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;
import androidx.media3.common.Effect;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.effect.FrameDropEffect;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.AudioEncoderSettings;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.ProgressHolder;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.PluginMethod;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Native video compression with Android's built-in hardware encoder (Media3 Transformer).
 * Reads the picked video straight from storage and writes straight to storage, so file size
 * is not limited by RAM (unlike the in-browser engine).
 */
@CapacitorPlugin(name = "NativeVideo")
public class NativeVideoPlugin extends Plugin {
    private Transformer active;
    private PluginCall activeCall;
    private File activeOut;
    private boolean[] activeFinished;

    @PluginMethod
    public void cancel(PluginCall call) {
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                if (activeFinished != null) activeFinished[0] = true;
                if (active != null) active.cancel();
                if (activeOut != null) activeOut.delete();
                getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                if (activeCall != null) activeCall.reject("cancelled");
            } catch (Throwable ignored) { }
            active = null; activeCall = null; activeOut = null;
            call.resolve();
        });
    }

    @PluginMethod
    public void pick(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("video/*");
        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        startActivityForResult(call, i, "pickResult");
    }

    @ActivityCallback
    private void pickResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent d = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || d == null) { call.reject("cancelled"); return; }
        List<Uri> uris = new ArrayList<>();
        if (d.getClipData() != null) { for (int k = 0; k < d.getClipData().getItemCount(); k++) uris.add(d.getClipData().getItemAt(k).getUri()); }
        else if (d.getData() != null) uris.add(d.getData());
        if (uris.isEmpty()) { call.reject("cancelled"); return; }
        JSArray arr = new JSArray();
        for (Uri u : uris) {
            String name = "video";
            long size = 0;
            try (Cursor c = getContext().getContentResolver().query(u, null, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME), s = c.getColumnIndex(OpenableColumns.SIZE);
                    if (n >= 0) name = c.getString(n);
                    if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
                }
            } catch (Exception ignored) { }
            JSObject o = new JSObject();
            o.put("uri", u.toString()); o.put("name", name); o.put("size", (double) size);
            arr.put(o);
        }
        JSObject r = new JSObject();
        r.put("items", arr);
        call.resolve(r);
    }

    /** Pick a whole folder; returns every video inside it (sub-folders included). */
    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        startActivityForResult(call, i, "folderResult");
    }

    @ActivityCallback
    private void folderResult(final PluginCall call, ActivityResult result) {
        if (call == null) return;
        final Intent d = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || d == null || d.getData() == null) { call.reject("cancelled"); return; }
        final Uri tree = d.getData();
        new Thread(() -> {
            try {
                String treeId = DocumentsContract.getTreeDocumentId(tree);
                String folderName = "videos";
                try (Cursor c = getContext().getContentResolver().query(DocumentsContract.buildDocumentUriUsingTree(tree, treeId),
                        new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                    if (c != null && c.moveToFirst() && c.getString(0) != null) folderName = c.getString(0);
                } catch (Exception ignored) { }
                JSArray arr = new JSArray();
                listVideos(tree, treeId, arr, 0);
                JSObject r = new JSObject();
                r.put("folder", folderName); r.put("items", arr); r.put("outRel", outRelFor(treeId, folderName));
                call.resolve(r);
            } catch (Throwable t) {
                call.reject("Could not read that folder: " + t.getMessage());
            }
        }).start();
    }

    private static String safeSeg(String s) { return (s == null ? "videos" : s).replaceAll("[\\\\/:*?\"<>|]", "_").trim(); }

    /** Where the compressed copies go: a sibling "<Folder>-compressed" when the folder is under DCIM or Movies, else Movies/DocForge/<Folder>-compressed. */
    private String outRelFor(String treeId, String folderName) {
        String dflt = "Movies/DocForge/" + safeSeg(folderName) + "-compressed";
        try {
            if (treeId != null && treeId.startsWith("primary:")) {
                String p = treeId.substring("primary:".length());
                int k = p.lastIndexOf('/');
                if (k > 0) {
                    String parent = p.substring(0, k), top = parent.split("/")[0];
                    if (top.equals("DCIM") || top.equals("Movies")) return parent + "/" + safeSeg(p.substring(k + 1)) + "-compressed";
                }
            }
        } catch (Exception ignored) { }
        return dflt;
    }

    private void listVideos(Uri tree, String parentDocId, JSArray out, int depth) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocId);
        String[] cols = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE };
        try (Cursor c = getContext().getContentResolver().query(children, cols, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String id = c.getString(0), nm = c.getString(1), mime = c.getString(2);
                long size = c.isNull(3) ? 0 : c.getLong(3);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (depth < 6) listVideos(tree, id, out, depth + 1);
                } else if (mime != null && mime.startsWith("video/")) {
                    JSObject o = new JSObject();
                    o.put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString());
                    o.put("name", nm); o.put("size", (double) size);
                    out.put(o);
                }
            }
        } catch (Exception ignored) { }
    }

    @PluginMethod
    public void compress(final PluginCall call) {
        call.setKeepAlive(true);
        new Thread(() -> {
            try {
                prepareAndStart(call);
            } catch (Throwable t) {
                call.reject("Could not start: " + t.getMessage());
            }
        }).start();
    }

    private static int toInt(String s) { try { return Integer.parseInt(s); } catch (Exception e) { return 0; } }

    private void prepareAndStart(final PluginCall call) throws Exception {
        final String uriStr = call.getString("uri");
        if (uriStr == null) { call.reject("No video chosen"); return; }
        final Uri uri = Uri.parse(uriStr);
        final boolean copy = Boolean.TRUE.equals(call.getBoolean("copy", false));
        final int crf = call.getInt("crf", 28);
        final int capH = call.getInt("h", 0);
        final int reqFps = call.getInt("fps", 0);
        final double targetMB = call.getDouble("targetMB", 0.0);
        final int audioBps = call.getInt("audioBps", 128000);
        final boolean noAudio = Boolean.TRUE.equals(call.getBoolean("noAudio", false));
        final String name = call.getString("name", "video.mp4");
        final String outRel = cleanRel(call.getString("outRel", ""));
        final String statusLabel = call.getString("label", "");
        final boolean screenOn = Boolean.TRUE.equals(call.getBoolean("screenOn", false));
        final boolean deleteOriginal = Boolean.TRUE.equals(call.getBoolean("deleteOriginal", false));
        final boolean hevc = "h265".equals(call.getString("codec", "h264"));
        final long startMs = (long) (double) call.getDouble("startMs", 0.0);
        final long endMs = (long) (double) call.getDouble("endMs", 0.0);

        // read source facts
        int w = 0, h = 0, rot = 0; double durSec = 0, srcFps = 0; long srcBr = 0;
        MediaMetadataRetriever mr = new MediaMetadataRetriever();
        try {
            mr.setDataSource(getContext(), uri);
            w = toInt(mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            h = toInt(mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            rot = toInt(mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
            durSec = toInt(mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)) / 1000.0;
            String br = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE);
            if (br != null) srcBr = Long.parseLong(br);
            String fr = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CAPTURE_FRAMERATE);
            if (fr != null) srcFps = Double.parseDouble(fr);
        } catch (Exception e) {
            // keep zeros; handled below
        } finally { try { mr.release(); } catch (Exception ignored) { } }
        if (rot == 90 || rot == 270) { int t = w; w = h; h = t; }
        if (srcFps <= 0) srcFps = 30;
        double clipSec = durSec;
        if (endMs > 0) clipSec = Math.min(durSec > 0 ? durSec : Double.MAX_VALUE, endMs / 1000.0) - startMs / 1000.0;
        else if (startMs > 0) clipSec = durSec - startMs / 1000.0;
        if (clipSec <= 0) clipSec = durSec;
        if (durSec <= 0 && targetMB > 0) { call.reject("Could not read the video length for a target size. Pick another preset."); return; }

        final long inSize = sizeOf(uri);
        final int w0 = w, h0 = h;
        final int outH = (h > 0 && capH > 0 && capH < h) ? capH : h;
        final double scale = h > 0 ? (double) outH / h : 1;
        final int outW = (int) Math.round(w * scale);
        final double fps = reqFps > 0 ? Math.min(reqFps, srcFps) : srcFps;
        final double srcFpsF = srcFps;

        long vbr;
        if (targetMB > 0) {
            double total = targetMB * 8 * 1024 * 1024 * 0.93 / clipSec;
            vbr = (long) Math.max(100_000, total - (noAudio ? 0 : audioBps));
        } else {
            double bpp = crf <= 18 ? 0.14 : crf <= 23 ? 0.09 : crf <= 28 ? 0.055 : crf <= 32 ? 0.04 : 0.03;
            vbr = (long) (bpp * Math.max(1, outW) * Math.max(1, outH) * fps);
            if (srcBr > 0) vbr = Math.min(vbr, (long) (srcBr * 0.85));
            if (hevc) vbr = (long) (vbr * 0.65);   // H.265 needs ~35% less for the same look
            vbr = Math.max(vbr, 150_000);
        }
        final long videoBitrate = Math.min(vbr, Integer.MAX_VALUE);

        final File outFile = new File(getContext().getCacheDir(), "dfout-" + System.currentTimeMillis() + ".mp4");
        final boolean needScale = capH > 0 && h > 0 && capH < h;

        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                if (screenOn) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                MediaItem.Builder mib = new MediaItem.Builder().setUri(uri);
                if (startMs > 0 || endMs > 0) {
                    MediaItem.ClippingConfiguration.Builder cc = new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(startMs);
                    if (endMs > 0) cc.setEndPositionMs(endMs);
                    mib.setClippingConfiguration(cc.build());
                }
                EditedMediaItem.Builder emb = new EditedMediaItem.Builder(mib.build());
                List<Effect> vfx = new ArrayList<>();
                if (!copy) {
                    if (needScale) vfx.add(Presentation.createForHeight(outH));
                    if (reqFps > 0 && reqFps < srcFpsF) vfx.add(FrameDropEffect.createDefaultFrameDropEffect((float) reqFps));
                }
                emb.setEffects(new Effects(Collections.emptyList(), vfx));
                if (noAudio) emb.setRemoveAudio(true);

                Transformer.Builder tb = new Transformer.Builder(getContext());
                if (!copy) {
                    tb.setVideoMimeType(hevc ? MimeTypes.VIDEO_H265 : MimeTypes.VIDEO_H264);
                    tb.setEncoderFactory(new DefaultEncoderFactory.Builder(getContext())
                        .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate((int) videoBitrate).build())
                        .setRequestedAudioEncoderSettings(new AudioEncoderSettings.Builder().setBitrate(audioBps).build())
                        .build());
                }
                final Handler main = new Handler(Looper.getMainLooper());
                final Transformer[] holder = new Transformer[1];
                final boolean[] finished = { false };
                tb.addListener(new Transformer.Listener() {
                    @Override
                    public void onCompleted(Composition composition, ExportResult exportResult) {
                        finished[0] = true;
                        getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        new Thread(() -> finish(call, outFile, name, inSize, outRel, uri, deleteOriginal)).start();
                    }
                    @Override
                    public void onError(Composition composition, ExportResult exportResult, ExportException e) {
                        finished[0] = true;
                        getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        outFile.delete();
                        call.reject("This phone could not process the video: " + e.getMessage());
                    }
                });
                holder[0] = tb.build();
                active = holder[0]; activeCall = call; activeOut = outFile; activeFinished = finished;
                final long t0 = System.currentTimeMillis();
                final long[] lastNote = { -10000 };
                holder[0].start(emb.build(), outFile.getAbsolutePath());
                final ProgressHolder ph = new ProgressHolder();
                main.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (finished[0]) return;
                        int st = holder[0].getProgress(ph);
                        long el = System.currentTimeMillis() - t0, written = outFile.length();
                        JSObject p = new JSObject();
                        p.put("pct", st == Transformer.PROGRESS_STATE_AVAILABLE ? ph.progress : -1);
                        p.put("state", st); p.put("outBytes", (double) written); p.put("elapsedMs", (double) el);
                        notifyListeners("progress", p);
                        if (el - lastNote[0] >= 3000) { lastNote[0] = el; DocForgeService.update(getContext(), (statusLabel.isEmpty() ? "" : statusLabel + " · ") + (st == Transformer.PROGRESS_STATE_AVAILABLE ? ph.progress + "% · " : "") + (written / 1048576) + " MB written"); }
                        if (el > 150000 && written == 0) {   // nothing written after 2.5 min = stuck
                            finished[0] = true;
                            holder[0].cancel(); outFile.delete();
                            getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                            call.reject("The phone's video encoder produced no output after 2.5 minutes (progress state " + st + ", source " + w0 + "x" + h0 + "). This video format may not be supported by the hardware encoder on this phone.");
                            return;
                        }
                        main.postDelayed(this, 700);
                    }
                }, 700);
            } catch (Throwable t) {
                getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                call.reject("Could not start: " + t.getMessage());
            }
        });
    }

    /** Foreground service + wake lock so long jobs keep running with the screen off. */
    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        try {
            Context c = getContext();
            Intent i = new Intent(c, DocForgeService.class);
            if (on) { if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i); }
            else {
                c.stopService(i);
                String sum = call.getString("summary", "");
                if (sum != null && !sum.isEmpty()) DocForgeService.announce(c, sum);
            }
        } catch (Throwable ignored) { /* not fatal: the job still runs while the app is open */ }
        call.resolve();
    }

    @PluginMethod
    public void openVideo(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(Uri.parse(call.getString("uri")), "video/mp4");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Throwable t) { call.reject("No app to open the video: " + t.getMessage()); }
    }

    @PluginMethod
    public void shareVideo(PluginCall call) {
        try {
            Intent s = new Intent(Intent.ACTION_SEND);
            s.setType("video/mp4");
            s.putExtra(Intent.EXTRA_STREAM, Uri.parse(call.getString("uri")));
            s.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent c = Intent.createChooser(s, "Share video");
            c.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(c);
            call.resolve();
        } catch (Throwable t) { call.reject("Could not share: " + t.getMessage()); }
    }

    // ------------------------------------------------------------------ folder watcher (auto-compress)

    private JSObject watchState() {
        JSObject o = new JSObject();
        try {
            Context c = getContext();
            o.put("enabled", WatchStore.enabled(c));
            JSArray fa = new JSArray();
            JSONArray src = WatchStore.folders(c);
            for (int i = 0; i < src.length(); i++) {
                JSONObject f = src.getJSONObject(i);
                JSObject x = new JSObject();
                x.put("tree", f.optString("tree")); x.put("name", f.optString("name")); x.put("outRel", f.optString("outRel"));
                JSONArray bl = f.optJSONArray("baseline");
                x.put("ignored", bl == null ? 0 : bl.length());
                fa.put(x);
            }
            o.put("folders", fa);
            o.put("settings", new JSObject(WatchStore.settings(c).toString()));
            o.put("log", new JSArray(WatchStore.logLines(c).toString()));
            o.put("status", WatchStore.status(c));
        } catch (Exception ignored) { }
        return o;
    }

    @PluginMethod
    public void watchState(PluginCall call) { call.resolve(watchState()); }

    @PluginMethod
    public void watchPick(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, i, "watchPickResult");
    }

    @ActivityCallback
    private void watchPickResult(final PluginCall call, ActivityResult result) {
        if (call == null) return;
        final Intent d = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || d == null || d.getData() == null) { call.reject("cancelled"); return; }
        final Uri tree = d.getData();
        try { getContext().getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) { }
        final boolean includeExisting = Boolean.TRUE.equals(call.getBoolean("includeExisting", false));
        new Thread(() -> {
            try {
                String treeId = DocumentsContract.getTreeDocumentId(tree);
                String name = "videos";
                try (Cursor q = getContext().getContentResolver().query(DocumentsContract.buildDocumentUriUsingTree(tree, treeId),
                        new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                    if (q != null && q.moveToFirst() && q.getString(0) != null) name = q.getString(0);
                } catch (Exception ignored) { }
                JSONArray base = new JSONArray();
                if (!includeExisting) {
                    List<VideoEngine.Item> items = new ArrayList<>();
                    VideoEngine.listVideos(getContext(), tree, treeId, items, 0);
                    for (VideoEngine.Item it : items) base.put(it.docId);
                }
                WatchStore.addFolder(getContext(), tree.toString(), name, VideoEngine.outRelFor(treeId, name), base);
                WatchStore.log(getContext(), "Added folder " + name + (includeExisting ? " (existing videos will be compressed too)" : " (" + base.length() + " existing videos left alone)"));
                call.resolve(watchState());
            } catch (Throwable t) {
                call.reject("Could not add that folder: " + t.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void watchRemove(PluginCall call) {
        String tree = call.getString("tree", "");
        WatchStore.removeFolder(getContext(), tree);
        try { getContext().getContentResolver().releasePersistableUriPermission(Uri.parse(tree), Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) { }
        call.resolve(watchState());
    }

    @PluginMethod
    public void watchSettings(PluginCall call) {
        try { WatchStore.setSettings(getContext(), new JSONObject(call.getData().toString())); } catch (Exception ignored) { }
        call.resolve(watchState());
    }

    @PluginMethod
    public void watchEnable(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        Context c = getContext();
        WatchStore.setEnabled(c, on);
        try {
            Intent i = new Intent(c, WatchService.class);
            if (on) { if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i); WatchStore.log(c, "Auto-compress turned on"); }
            else { c.stopService(i); WatchStore.setStatus(c, "Off"); WatchStore.log(c, "Auto-compress turned off"); }
        } catch (Throwable t) { WatchStore.log(c, "Could not start the background service: " + t.getMessage()); }
        call.resolve(watchState());
    }

    @PluginMethod
    public void watchScan(PluginCall call) {
        Context c = getContext();
        if (Boolean.TRUE.equals(call.getBoolean("retryFailed", false))) WatchStore.clearFails(c);
        if (WatchStore.enabled(c)) {
            try {
                Intent i = new Intent(c, WatchService.class).setAction(WatchService.ACTION_SCAN);
                if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
            } catch (Throwable ignored) { }
        }
        call.resolve(watchState());
    }

    @PluginMethod
    public void watchClearLog(PluginCall call) { WatchStore.clearLog(getContext()); call.resolve(watchState()); }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Throwable t) {
            try { Intent i = new Intent(Settings.ACTION_SETTINGS); i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(i); } catch (Throwable ignored) { }
        }
        call.resolve();
    }

    private long sizeOf(Uri u) {
        try (Cursor c = getContext().getContentResolver().query(u, null, null, null, null)) {
            if (c != null && c.moveToFirst()) { int s = c.getColumnIndex(OpenableColumns.SIZE); if (s >= 0 && !c.isNull(s)) return c.getLong(s); }
        } catch (Exception ignored) { }
        return 0;
    }

    private static String cleanRel(String s) {
        StringBuilder b = new StringBuilder();
        for (String seg : (s == null ? "" : s).split("/")) { String t = safeSeg(seg); if (!t.isEmpty() && !t.equals(".") && !t.equals("..")) { if (b.length() > 0) b.append('/'); b.append(t); } }
        return b.toString();
    }

    private void finish(PluginCall call, File outFile, String srcName, long inSize, String outRel, Uri srcUri, boolean deleteOriginal) {
        try {
            String base = srcName.replaceAll("\\.[^.]+$", "");
            String fname = base + "-compressed.mp4";
            String where; String savedUri = null;
            String rel = outRel.isEmpty() ? "Movies/DocForge" : outRel;
            boolean verified = false;
            ContentResolver cr = getContext().getContentResolver();
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Video.Media.DISPLAY_NAME, fname);
                v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                v.put(MediaStore.Video.Media.RELATIVE_PATH, rel);
                v.put(MediaStore.Video.Media.IS_PENDING, 1);
                Uri item;
                try { item = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v); }
                catch (IllegalArgumentException bad) {   // that location is not allowed for videos: use the app's own Movies folder
                    rel = "Movies/DocForge/" + rel.substring(rel.lastIndexOf('/') + 1);
                    v.put(MediaStore.Video.Media.RELATIVE_PATH, rel);
                    item = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
                }
                if (item == null) throw new Exception("could not create the output file");
                try (InputStream in = new FileInputStream(outFile); OutputStream out = cr.openOutputStream(item)) {
                    byte[] buf = new byte[1 << 20]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                v.clear(); v.put(MediaStore.Video.Media.IS_PENDING, 0); cr.update(item, v, null, null);
                savedUri = item.toString();
                verified = sizeOf(item) > 0 && sizeOf(item) == outFile.length();
                where = rel + "/" + fname;
            } else {
                File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_MOVIES), rel.replaceFirst("^Movies/", "")); dir.mkdirs();
                File dst = new File(dir, fname);
                try (InputStream in = new FileInputStream(outFile); OutputStream out = new java.io.FileOutputStream(dst)) {
                    byte[] buf = new byte[1 << 20]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                where = dst.getAbsolutePath();
                verified = dst.length() > 0 && dst.length() == outFile.length();
            }
            long outSize = outFile.length();
            outFile.delete();
            boolean deleted = false; String deleteNote = null;
            if (deleteOriginal) {
                if (!verified) deleteNote = "the saved copy could not be verified, so the original was kept";
                else {
                    try {
                        if (DocumentsContract.isDocumentUri(getContext(), srcUri)) deleted = DocumentsContract.deleteDocument(cr, srcUri);
                        else deleted = cr.delete(srcUri, null, null) > 0;
                        if (!deleted) deleteNote = "Android did not allow deleting it";
                    } catch (Throwable t) { deleteNote = "Android did not allow deleting it"; }
                }
            }
            JSObject r = new JSObject();
            r.put("deleted", deleted); if (deleteNote != null) r.put("deleteNote", deleteNote);
            if (savedUri != null) r.put("uri", savedUri);
            r.put("where", where); r.put("inSize", (double) inSize); r.put("outSize", (double) outSize);
            call.resolve(r);
        } catch (Throwable t) {
            call.reject("Compressed, but saving failed: " + t.getMessage());
        }
    }
}
