package com.scoremate.app;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;

/**
 * 앱 안에서 재생되는 소리(유튜브 플레이어)를 그대로 받아 적는 서비스.
 * 안드로이드 10 이상의 '재생 소리 캡처'(AudioPlaybackCapture) — 마이크가 아니라 디지털로 깨끗하게.
 * 안드로이드 규칙상 화면 녹화 허락(MediaProjection)과 알림이 떠 있는 서비스가 필요해요.
 */
public class CaptureService extends Service {
    static final String CHANNEL = "scoremate_capture";
    static final int RATE = 44100;
    static volatile CaptureService running;

    private MediaProjection projection;
    private AudioRecord record;
    private Thread thread;
    private volatile boolean go;
    private File pcm;
    private OutputStream out;
    private volatile long samples;
    private volatile float peak;
    private boolean finished;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @SuppressLint("MissingPermission") // 마이크 권한은 플러그인에서 먼저 받음
    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            startAsForeground(); // 실패해도 앱이 꺼지지 않고 화면에 안내되게 try 안에서
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw new IllegalStateException("안드로이드 10 이상에서 돼요.");
            int code = intent.getIntExtra("code", 0);
            Intent data = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra("data", Intent.class) : intent.getParcelableExtra("data");
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            projection = mpm.getMediaProjection(code, data);
            if (projection == null) throw new IllegalStateException("녹음 허락을 받지 못했어요.");
            projection.registerCallback(new MediaProjection.Callback() {
                @Override public void onStop() { projectionStopped(); }
            }, new Handler(Looper.getMainLooper()));
            AudioPlaybackCaptureConfiguration cfg = new AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .build();
            AudioFormat fmt = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build();
            int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            record = new AudioRecord.Builder().setAudioFormat(fmt).setBufferSizeInBytes(Math.max(min * 4, RATE))
                .setAudioPlaybackCaptureConfig(cfg).build();
            if (record.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("소리 받기를 시작하지 못했어요.");
            for (File f : getCacheDir().listFiles()) if (f.getName().startsWith("yt-capture")) f.delete();
            pcm = new File(getCacheDir(), "yt-capture.pcm");
            out = new BufferedOutputStream(new FileOutputStream(pcm), 1 << 16);
            samples = 0;
            peak = 0;
            record.startRecording();
            go = true;
            thread = new Thread(this::loop, "yt-capture");
            thread.start();
            running = this;
            AudioCapturePlugin.started(null);
        } catch (Exception e) {
            AudioCapturePlugin.started(e.getMessage() == null ? e.toString() : e.getMessage());
            cleanup();
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private void startAsForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "유튜브 소리 받아 적기", NotificationManager.IMPORTANCE_LOW));
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        Notification n = b.setSmallIcon(getApplicationInfo().icon)
            .setContentTitle("스코어메이트")
            .setContentText("유튜브 소리를 받아 적는 중이에요")
            .setOngoing(true)
            .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(7, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        else startForeground(7, n);
    }

    /** 시스템(알림의 '중지' 등)이 화면 녹화를 끝냈을 때 — 받기를 멈추고 서비스도 닫음 */
    private void projectionStopped() {
        if (running != this) return; // 우리가 멈춘 경우(cleanup)는 이미 정리됨
        go = false;
        AudioCapturePlugin.stoppedBySystem();
        new Thread(() -> { try { finish(0, false); } catch (Exception ignored) { } }, "yt-capture-stop").start();
    }

    private void loop() {
        short[] buf = new short[RATE / 10];
        byte[] bytes = new byte[buf.length * 2];
        long lastEmit = 0;
        double sum = 0;
        int count = 0;
        while (go) {
            int n = record.read(buf, 0, buf.length);
            if (n < 0) { go = false; break; } // 오류(기기 연결 끊김 등) — 계속 돌며 전지를 쓰지 않게
            if (n == 0) continue;
            for (int i = 0; i < n; i++) {
                short v = buf[i];
                bytes[i * 2] = (byte) (v & 0xff);
                bytes[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
                float a = Math.abs(v) / 32768f;
                if (a > peak) peak = a;
                sum += (double) a * a;
            }
            count += n;
            try { out.write(bytes, 0, n * 2); } catch (IOException e) { go = false; }
            samples += n;
            long now = System.currentTimeMillis();
            if (now - lastEmit > 250) {
                lastEmit = now;
                AudioCapturePlugin.level((float) Math.sqrt(sum / Math.max(1, count)), samples / (double) RATE);
                sum = 0;
                count = 0;
            }
        }
    }

    /** 멈추고 WAV로 저장 (trimStart초 앞부분 — 광고·준비 구간 — 은 잘라냄). save=false면 버림 */
    synchronized File finish(double trimStart, boolean save) throws IOException {
        if (finished) {
            if (save) throw new IOException("화면 녹화가 중지되어 소리 받기가 이미 끝났어요.");
            return null;
        }
        finished = true;
        go = false;
        try { if (thread != null) thread.join(2000); } catch (InterruptedException ignored) { }
        File wav = null;
        try {
            if (record != null) { try { record.stop(); } catch (Exception ignored) { } }
            if (out != null) out.close();
            if (save && pcm != null) {
                long total = pcm.length();
                long start = Math.min(total, Math.max(0, (long) (trimStart * RATE)) * 2);
                long len = total - start;
                wav = new File(getCacheDir(), "yt-capture-" + System.currentTimeMillis() + ".wav");
                try (RandomAccessFile in = new RandomAccessFile(pcm, "r");
                     OutputStream w = new BufferedOutputStream(new FileOutputStream(wav), 1 << 16)) {
                    w.write(wavHeader(len));
                    in.seek(start);
                    byte[] b = new byte[1 << 16];
                    long left = len;
                    while (left > 0) {
                        int r = in.read(b, 0, (int) Math.min(b.length, left));
                        if (r < 0) break;
                        w.write(b, 0, r);
                        left -= r;
                    }
                }
            }
        } finally {
            if (pcm != null) pcm.delete();
            cleanup();
            stopSelf();
        }
        return wav;
    }

    float peak() { return peak; }

    private void cleanup() {
        running = null;
        go = false;
        if (record != null) { try { record.release(); } catch (Exception ignored) { } record = null; }
        if (projection != null) { try { projection.stop(); } catch (Exception ignored) { } projection = null; }
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
    }

    @Override
    public void onDestroy() {
        if (go) {
            go = false;
            try { if (out != null) out.close(); } catch (IOException ignored) { }
            if (pcm != null) pcm.delete();
        }
        cleanup();
        super.onDestroy();
    }

    private static byte[] wavHeader(long dataLen) {
        int byteRate = RATE * 2;
        byte[] h = new byte[44];
        put(h, 0, "RIFF"); le32(h, 4, 36 + dataLen); put(h, 8, "WAVE");
        put(h, 12, "fmt "); le32(h, 16, 16); le16(h, 20, 1); le16(h, 22, 1); le32(h, 24, RATE); le32(h, 28, byteRate); le16(h, 32, 2); le16(h, 34, 16);
        put(h, 36, "data"); le32(h, 40, dataLen);
        return h;
    }
    private static void put(byte[] h, int o, String s) { for (int i = 0; i < 4; i++) h[o + i] = (byte) s.charAt(i); }
    private static void le32(byte[] h, int o, long v) { for (int i = 0; i < 4; i++) h[o + i] = (byte) ((v >> (8 * i)) & 0xff); }
    private static void le16(byte[] h, int o, int v) { h[o] = (byte) (v & 0xff); h[o + 1] = (byte) ((v >> 8) & 0xff); }
}
