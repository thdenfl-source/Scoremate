package com.scoremate.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * 만든 파일을 기기에 바로 저장 — 그림은 사진첩(Pictures/ScoreMate), 나머지는 내 파일의 다운로드(Download/ScoreMate)
 * Android 10 이상은 MediaStore(권한 필요 없음), 9 이하는 저장 권한을 한 번 물어봄.
 */
@CapacitorPlugin(
    name = "DeviceSave",
    permissions = { @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }) }
)
public class DeviceSavePlugin extends Plugin {
    private static final String FOLDER = "ScoreMate";

    @PluginMethod
    public void save(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storageCb");
            return;
        }
        doSave(call);
    }

    @PermissionCallback
    private void storageCb(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) doSave(call);
        else call.reject("저장 권한이 없어요. 설정 → 앱 → 스코어메이트 → 권한에서 저장공간을 허용해 주세요.", "denied");
    }

    private void doSave(PluginCall call) {
        final String name = safeName(call.getString("name", "score"));
        final String data = call.getString("data", "");
        final boolean wantGallery = "gallery".equals(call.getString("where", "downloads"));
        String m = call.getString("mime", "");
        if (m == null) m = "";
        // 종류가 비었거나 사진첩인데 그림 종류가 아니면 파일 이름(확장자)으로 정함
        final String mime = (m.isEmpty() || (wantGallery && !m.startsWith("image/"))) ? mimeFromName(name, m) : m;
        final boolean gallery = wantGallery && mime.startsWith("image/"); // 그림이 아니면 다운로드에
        getBridge().execute(() -> {
            try {
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                String place;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) place = saveQ(name, bytes, mime, gallery);
                else place = saveLegacy(name, bytes, mime, gallery);
                JSObject ret = new JSObject();
                ret.put("place", place);
                ret.put("name", name);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("기기에 저장하지 못했어요: " + e.getMessage(), e);
            }
        });
    }

    private String saveQ(String name, byte[] bytes, String mime, boolean gallery) throws Exception {
        ContentResolver cr = getContext().getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        Uri coll;
        String rel;
        if (gallery) {
            rel = Environment.DIRECTORY_PICTURES + "/" + FOLDER;
            coll = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        } else {
            rel = Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER;
            coll = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        }
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, rel);
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = cr.insert(coll, v);
        if (uri == null) throw new Exception("저장할 자리를 만들지 못했어요");
        try (OutputStream out = cr.openOutputStream(uri)) {
            if (out == null) throw new Exception("파일을 열지 못했어요");
            out.write(bytes);
        } catch (Exception e) {
            cr.delete(uri, null, null);
            throw e;
        }
        ContentValues done = new ContentValues();
        done.put(MediaStore.MediaColumns.IS_PENDING, 0);
        cr.update(uri, done, null, null);
        return rel;
    }

    private String saveLegacy(String name, byte[] bytes, String mime, boolean gallery) throws Exception {
        File base = Environment.getExternalStoragePublicDirectory(gallery ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS);
        File dir = new File(base, FOLDER);
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("폴더를 만들지 못했어요");
        File f = new File(dir, name);
        int n = 1;
        String stem = name.contains(".") ? name.substring(0, name.lastIndexOf('.')) : name;
        String ext = name.contains(".") ? name.substring(name.lastIndexOf('.')) : "";
        while (f.exists()) f = new File(dir, stem + " (" + (n++) + ")" + ext);
        try (FileOutputStream out = new FileOutputStream(f)) { out.write(bytes); }
        MediaScannerConnection.scanFile(getContext(), new String[] { f.getAbsolutePath() }, new String[] { mime }, null);
        return (gallery ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS) + "/" + FOLDER;
    }

    private static String mimeFromName(String name, String fallback) {
        int dot = name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT) : "";
        switch (ext) {
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "gif": return "image/gif";
        }
        String t = ext.isEmpty() ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        if (t != null) return t;
        return fallback.isEmpty() ? "application/octet-stream" : fallback;
    }

    private static String safeName(String s) {
        String t = s.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        return t.isEmpty() ? "score" : t;
    }
}
