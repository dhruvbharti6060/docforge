package __PACKAGE__;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Process;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import androidx.media3.common.Effect;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.effect.Presentation;
import androidx.media3.effect.FrameDropEffect;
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

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;

/** Blocking video compression + saving, used by the background folder watcher (no UI, no PluginCall). */
public final class VideoEngine {

    public static final class Settings {
        public int crf = 23, capH = 0, fps = 0, audioBps = 128000;
        public boolean hevc = false, noAudio = false;
    }

    public static final class Result {
        public boolean ok;
        public String error;
        public long inSize, outSize;
    }

    public static final class Saved {
        public boolean verified;
        public String where, uri;
    }

    public interface Progress { void onProgress(int pct, long writtenBytes); }

    public static final class Item {
        public String docId, name;
        public long size, lastModified;
    }

    private final Context ctx;
    private volatile Handler handler;
    private volatile Transformer transformer;

    public VideoEngine(Context c) { ctx = c.getApplicationContext(); }

    private static int toInt(String s) { try { return Integer.parseInt(s); } catch (Exception e) { return 0; } }

    public static long sizeOf(Context c, Uri u) {
        try (Cursor q = c.getContentResolver().query(u, null, null, null, null)) {
            if (q != null && q.moveToFirst()) { int s = q.getColumnIndex(OpenableColumns.SIZE); if (s >= 0 && !q.isNull(s)) return q.getLong(s); }
        } catch (Exception ignored) { }
        return 0;
    }

    public void cancel() {
        final Handler h = handler; final Transformer t = transformer;
        if (h != null && t != null) h.post(() -> { try { t.cancel(); } catch (Throwable ignored) { } });
    }

    /** Compress {@code src} into {@code outFile}. Blocks until finished. Runs the encoder at background priority. */
    public Result compress(final Uri src, final Settings s, final File outFile, final Progress cb) {
        final Result res = new Result();
        res.inSize = sizeOf(ctx, src);
        int w = 0, h = 0, rot = 0; double srcFps = 0; long srcBr = 0;
        MediaMetadataRetriever mr = new MediaMetadataRetriever();
        try {
            mr.setDataSource(ctx, src);
            w = toInt(mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            h = toInt(mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            rot = toInt(mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
            String br = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE);
            if (br != null) srcBr = Long.parseLong(br);
            String fr = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CAPTURE_FRAMERATE);
            if (fr != null) srcFps = Double.parseDouble(fr);
        } catch (Exception ignored) {
        } finally { try { mr.release(); } catch (Exception ignored) { } }
        if (rot == 90 || rot == 270) { int t = w; w = h; h = t; }
        if (srcFps <= 0) srcFps = 30;

        final int outH = (h > 0 && s.capH > 0 && s.capH < h) ? s.capH : h;
        final double scale = h > 0 ? (double) outH / h : 1;
        final int outW = (int) Math.round(w * scale);
        final double fps = s.fps > 0 ? Math.min(s.fps, srcFps) : srcFps;
        final double srcFpsF = srcFps;
        final boolean needScale = s.capH > 0 && h > 0 && s.capH < h;
        double bpp = s.crf <= 18 ? 0.14 : s.crf <= 23 ? 0.09 : s.crf <= 28 ? 0.055 : s.crf <= 32 ? 0.04 : 0.03;
        long vbr = (long) (bpp * Math.max(1, outW) * Math.max(1, outH) * fps);
        if (srcBr > 0) vbr = Math.min(vbr, (long) (srcBr * 0.85));
        if (s.hevc) vbr = (long) (vbr * 0.65);
        vbr = Math.max(vbr, 150_000);
        final int videoBitrate = (int) Math.min(vbr, Integer.MAX_VALUE);

        final CountDownLatch latch = new CountDownLatch(1);
        final boolean[] finished = { false };
        HandlerThread ht = new HandlerThread("df-encode", Process.THREAD_PRIORITY_BACKGROUND);
        ht.start();
        final Handler hd = new Handler(ht.getLooper());
        handler = hd;
        hd.post(() -> {
            try {
                EditedMediaItem.Builder emb = new EditedMediaItem.Builder(new MediaItem.Builder().setUri(src).build());
                List<Effect> vfx = new ArrayList<>();
                if (needScale) vfx.add(Presentation.createForHeight(outH));
                if (s.fps > 0 && s.fps < srcFpsF) vfx.add(FrameDropEffect.createDefaultFrameDropEffect((float) s.fps));
                emb.setEffects(new Effects(Collections.emptyList(), vfx));
                if (s.noAudio) emb.setRemoveAudio(true);
                Transformer.Builder tb = new Transformer.Builder(ctx);
                tb.setVideoMimeType(s.hevc ? MimeTypes.VIDEO_H265 : MimeTypes.VIDEO_H264);
                tb.setEncoderFactory(new DefaultEncoderFactory.Builder(ctx)
                    .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate(videoBitrate).build())
                    .setRequestedAudioEncoderSettings(new AudioEncoderSettings.Builder().setBitrate(s.audioBps).build())
                    .build());
                tb.addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition composition, ExportResult exportResult) {
                        finished[0] = true; res.ok = true; latch.countDown();
                    }
                    @Override public void onError(Composition composition, ExportResult exportResult, ExportException e) {
                        finished[0] = true; res.ok = false; res.error = String.valueOf(e.getMessage()); latch.countDown();
                    }
                });
                final Transformer t = tb.build();
                transformer = t;
                t.start(emb.build(), outFile.getAbsolutePath());
                final ProgressHolder ph = new ProgressHolder();
                hd.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (finished[0]) return;
                        int st = t.getProgress(ph);
                        if (cb != null) cb.onProgress(st == Transformer.PROGRESS_STATE_AVAILABLE ? ph.progress : -1, outFile.length());
                        hd.postDelayed(this, 2000);
                    }
                }, 2000);
            } catch (Throwable t) {
                res.ok = false; res.error = String.valueOf(t.getMessage()); finished[0] = true; latch.countDown();
            }
        });
        try { latch.await(); } catch (InterruptedException ie) { cancel(); res.ok = false; res.error = "interrupted"; Thread.currentThread().interrupt(); }
        transformer = null; handler = null;
        ht.quitSafely();
        res.outSize = outFile.length();
        if (!res.ok) outFile.delete();
        return res;
    }

    /** Copy the finished file into the media library under {@code outRel} (e.g. "DCIM/Apple-compressed"). */
    public Saved save(File outFile, String srcName, String outRel) throws Exception {
        Saved sv = new Saved();
        String base = srcName.replaceAll("\\.[^.]+$", "");
        String fname = base + "-compressed.mp4";
        String rel = (outRel == null || outRel.isEmpty()) ? "Movies/DocForge" : outRel;
        ContentResolver cr = ctx.getContentResolver();
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Video.Media.DISPLAY_NAME, fname);
            v.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
            v.put(MediaStore.Video.Media.RELATIVE_PATH, rel);
            v.put(MediaStore.Video.Media.IS_PENDING, 1);
            Uri item;
            try { item = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v); }
            catch (IllegalArgumentException bad) {
                rel = "Movies/DocForge/" + rel.substring(rel.lastIndexOf('/') + 1);
                v.put(MediaStore.Video.Media.RELATIVE_PATH, rel);
                item = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
            }
            if (item == null) throw new Exception("could not create the output file");
            try (InputStream in = new FileInputStream(outFile); OutputStream out = cr.openOutputStream(item)) {
                byte[] buf = new byte[1 << 20]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            v.clear(); v.put(MediaStore.Video.Media.IS_PENDING, 0); cr.update(item, v, null, null);
            sv.uri = item.toString();
            long got = sizeOf(ctx, item);
            sv.verified = got > 0 && got == outFile.length();
        } else {
            File dir = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_MOVIES), rel.replaceFirst("^Movies/", "")); dir.mkdirs();
            File dst = new File(dir, fname);
            try (InputStream in = new FileInputStream(outFile); OutputStream out = new java.io.FileOutputStream(dst)) {
                byte[] buf = new byte[1 << 20]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            sv.verified = dst.length() > 0 && dst.length() == outFile.length();
        }
        sv.where = rel + "/" + fname;
        return sv;
    }

    public static boolean deleteOriginal(Context c, Uri src) {
        try {
            if (DocumentsContract.isDocumentUri(c, src)) return DocumentsContract.deleteDocument(c.getContentResolver(), src);
            return c.getContentResolver().delete(src, null, null) > 0;
        } catch (Throwable t) { return false; }
    }

    public static String safeSeg(String s) { return (s == null ? "videos" : s).replaceAll("[\\\\/:*?\"<>|]", "_").trim(); }

    /** "<Folder>-compressed" next to the folder when it lives under DCIM or Movies, else under Movies/DocForge. */
    public static String outRelFor(String treeId, String folderName) {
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

    /** All videos under a picked folder (sub-folders included). */
    public static void listVideos(Context c, Uri tree, String parentDocId, List<Item> out, int depth) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocId);
        String[] cols = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED };
        try (Cursor q = c.getContentResolver().query(children, cols, null, null, null)) {
            if (q == null) return;
            while (q.moveToNext()) {
                String id = q.getString(0), nm = q.getString(1), mime = q.getString(2);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (depth < 6) listVideos(c, tree, id, out, depth + 1);
                } else if (mime != null && mime.startsWith("video/")) {
                    Item it = new Item();
                    it.docId = id; it.name = nm; it.size = q.isNull(3) ? 0 : q.getLong(3); it.lastModified = q.isNull(4) ? 0 : q.getLong(4);
                    out.add(it);
                }
            }
        } catch (Exception ignored) { }
    }
}
