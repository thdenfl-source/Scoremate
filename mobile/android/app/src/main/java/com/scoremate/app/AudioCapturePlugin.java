package com.scoremate.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;

/**
 * 유튜브 틀면서 받아 적기 — 앱 안에서 재생되는 소리를 받아 WAV로 (안드로이드 10 이상)
 * start(): 마이크 권한 → 화면 녹화·녹음 허락 창 → 받기 시작
 * stop({trimStart}): 멈추고 {path, seconds, peak}
 * cancel(): 멈추고 버림
 * 'level' 알림: {rms, sec} — 소리가 들어오는지 화면에 보여 주기
 */
@CapacitorPlugin(name = "AudioCapture", permissions = { @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO }) })
public class AudioCapturePlugin extends Plugin {
    private static AudioCapturePlugin instance;
    private PluginCall pendingStart;

    @Override
    public void load() { instance = this; }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject r = new JSObject();
        r.put("available", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { call.reject("안드로이드 10 이상에서 돼요.", "unsupported"); return; }
        if (CaptureService.running != null) { call.reject("이미 소리를 받고 있어요.", "busy"); return; }
        if (getPermissionState("mic") != PermissionState.GRANTED) { requestPermissionForAlias("mic", call, "micCb"); return; }
        askProjection(call);
    }

    @PermissionCallback
    private void micCb(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) askProjection(call);
        else call.reject("소리 받기 권한(마이크)이 없어요. 설정 → 앱 → 스코어메이트 → 권한에서 마이크를 허용해 주세요.", "denied");
    }

    private void askProjection(PluginCall call) {
        MediaProjectionManager mpm = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        startActivityForResult(call, mpm.createScreenCaptureIntent(), "projCb");
    }

    @ActivityCallback
    private void projCb(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("녹화·녹음을 허락하지 않아서 시작하지 못했어요. 다시 누르고 [지금 시작]을 골라 주세요.", "denied");
            return;
        }
        pendingStart = call;
        Intent s = new Intent(getContext(), CaptureService.class);
        s.putExtra("code", result.getResultCode());
        s.putExtra("data", result.getData());
        ContextCompat.startForegroundService(getContext(), s);
    }

    /** 서비스가 받기를 시작했거나(err=null) 실패했을 때 */
    static void started(String err) {
        AudioCapturePlugin p = instance;
        if (p == null || p.pendingStart == null) return;
        PluginCall c = p.pendingStart;
        p.pendingStart = null;
        if (err == null) { p.keepScreenOn(true); c.resolve(new JSObject()); }
        else c.reject("소리 받기를 시작하지 못했어요: " + err, "failed");
    }

    /** 받는 동안 화면이 꺼지지 않게 (꺼지면 영상이 멈춤) */
    void keepScreenOn(boolean on) {
        Activity a = getActivity();
        if (a == null) return;
        a.runOnUiThread(() -> {
            if (on) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    static void level(float rms, double sec) {
        AudioCapturePlugin p = instance;
        if (p == null) return;
        JSObject d = new JSObject();
        d.put("rms", rms);
        d.put("sec", sec);
        p.notifyListeners("level", d);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        CaptureService s = CaptureService.running;
        if (s == null) { call.reject("받고 있는 소리가 없어요.", "idle"); return; }
        double trim = call.getDouble("trimStart", 0.0);
        keepScreenOn(false);
        new Thread(() -> {
            try {
                float peak = s.peak();
                File wav = s.finish(trim, true);
                JSObject r = new JSObject();
                r.put("path", wav.getAbsolutePath());
                r.put("seconds", Math.max(0, (wav.length() - 44) / 2.0 / CaptureService.RATE));
                r.put("peak", peak);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("받은 소리를 저장하지 못했어요: " + e.getMessage(), "failed");
            }
        }).start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        CaptureService s = CaptureService.running;
        keepScreenOn(false);
        if (pendingStart != null) { pendingStart.reject("멈췄어요.", "cancelled"); pendingStart = null; }
        if (s != null) { try { s.finish(0, false); } catch (Exception ignored) { } }
        call.resolve();
    }
}
