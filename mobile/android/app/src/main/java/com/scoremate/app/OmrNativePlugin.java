package com.scoremate.app;

import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 앱 화면(JS)에서 부르는 오선 악보 인식 모델 계산 — 폰의 여러 코어를 쓰는 네이티브 엔진 (OmrEngine)
 * 큰 배열은 base64 글자로 주고받음. (4.4 방식)
 */
@CapacitorPlugin(name = "OmrNative")
public class OmrNativePlugin extends Plugin {
    private OmrEngine engine;
    private int threads = 1;
    private final ExecutorService exec = Executors.newSingleThreadExecutor();

    private byte[] asset(String path) throws Exception {
        try (InputStream in = getContext().getAssets().open(path)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream(Math.max(1 << 20, in.available()));
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    @PluginMethod
    public void load(PluginCall call) {
        exec.execute(() -> {
            try {
                if (engine == null) {
                    threads = Math.max(1, Math.min(6, Runtime.getRuntime().availableProcessors()));
                    engine = new OmrEngine(asset("public/models/segnet.onnx"), asset("public/models/encoder.onnx"),
                            asset("public/models/decoder.onnx"), threads);
                }
                JSObject r = new JSObject();
                r.put("threads", threads);
                call.resolve(r);
            } catch (Throwable t) {
                call.reject("네이티브 인식 엔진을 준비하지 못했어요: " + t);
            }
        });
    }

    @PluginMethod
    public void segment(PluginCall call) {
        exec.execute(() -> {
            try {
                byte[] gray = Base64.decode(call.getString("data", ""), Base64.NO_WRAP);
                int win = call.getInt("win", 320);
                int count = gray.length / (win * win);
                byte[] out = engine.segment(gray, count, win);
                JSObject r = new JSObject();
                r.put("data", Base64.encodeToString(out, Base64.NO_WRAP));
                call.resolve(r);
            } catch (Throwable t) {
                call.reject("악보 그림 분석 실패: " + t);
            }
        });
    }

    @PluginMethod
    public void readStaff(PluginCall call) {
        exec.execute(() -> {
            try {
                byte[] xb = Base64.decode(call.getString("x", ""), Base64.NO_WRAP);
                float[] x = new float[xb.length / 4];
                ByteBuffer.wrap(xb).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(x);
                JSArray sh = call.getArray("shape");
                long[] shape = new long[sh.length()];
                for (int i = 0; i < shape.length; i++) shape[i] = sh.getLong(i);
                OmrEngine.StaffResult res = engine.readStaff(x, shape, call.getInt("maxSeqLen", 608), call.getInt("eos", 2),
                        call.getInt("depth", 8), call.getInt("heads", 8), call.getInt("dim", 512));
                ByteBuffer tb = ByteBuffer.allocate(res.tokens.length * 4).order(ByteOrder.LITTLE_ENDIAN);
                tb.asIntBuffer().put(res.tokens);
                ByteBuffer ab = ByteBuffer.allocate(res.attention.length * 4).order(ByteOrder.LITTLE_ENDIAN);
                ab.asFloatBuffer().put(res.attention);
                JSObject r = new JSObject();
                r.put("tokens", Base64.encodeToString(tb.array(), Base64.NO_WRAP));
                r.put("attention", Base64.encodeToString(ab.array(), Base64.NO_WRAP));
                call.resolve(r);
            } catch (Throwable t) {
                call.reject("보표 읽기 실패: " + t);
            }
        });
    }
}
