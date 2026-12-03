package com.scoremate.app;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;

import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 스코어메이트 — 오선 악보 인식 모델을 폰의 여러 코어로 빠르게 계산 (ONNX Runtime 네이티브)
 * 앱 화면(웹뷰) 안 계산보다 훨씬 빠름. 파이썬 처리(homr)는 그대로 앱 안에서 하고, 모델 계산만 여기서.
 *  · segment: 악보 그림 분석 — 320×320 회색 조각마다 6가지(배경·기둥/쉼표·음머리·음자리표/조표·오선·기호)로 나눔
 *  · readStaff: 보표 한 줄 읽기 — 인코더 + 디코더(기호를 하나씩 적어 나감)
 * 안드로이드에 의존하지 않는 순수 자바라서, 컴퓨터의 자바에서도 같은 결과를 시험할 수 있음.
 * (4.4 방식: 모델 하나를 여러 코어로 계산, 보표는 한 줄씩)
 */
public class OmrEngine implements AutoCloseable {
    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final OrtSession segnet;
    private final OrtSession encoder;
    private final OrtSession decoder;

    public OmrEngine(byte[] segModel, byte[] encModel, byte[] decModel, int threads) throws OrtException {
        OrtSession.SessionOptions o = new OrtSession.SessionOptions();
        o.setIntraOpNumThreads(Math.max(1, threads));
        o.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        segnet = env.createSession(segModel, o);
        encoder = env.createSession(encModel, o);
        // 디코더는 한 번에 아주 작은 계산을 여러 번 → 코어를 적게 쓰는 편이 빠름
        OrtSession.SessionOptions od = new OrtSession.SessionOptions();
        od.setIntraOpNumThreads(Math.max(1, Math.min(2, threads)));
        od.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        decoder = env.createSession(decModel, od);
    }

    /** gray: count×win×win (0~255) → 같은 크기의 분류 번호(0~5). 잉크가 거의 없는 조각은 계산하지 않고 0. */
    public byte[] segment(byte[] gray, int count, int win) throws OrtException {
        final int px = win * win;
        byte[] out = new byte[count * px];
        float[] input = new float[3 * px];
        for (int i = 0; i < count; i++) {
            int dark = 0;
            for (int p = 0; p < px && dark <= 20; p++) if ((gray[i * px + p] & 0xff) < 128) dark++;
            if (dark <= 20) continue;
            for (int p = 0; p < px; p++) {
                float v = gray[i * px + p] & 0xff;
                input[p] = v; input[px + p] = v; input[2 * px + p] = v;
            }
            try (OnnxTensor t = OnnxTensor.createTensor(env, FloatBuffer.wrap(input), new long[]{1, 3, win, win});
                 OrtSession.Result r = segnet.run(Collections.singletonMap("input", t))) {
                FloatBuffer o = ((OnnxTensor) r.get(0)).getFloatBuffer();
                for (int p = 0; p < px; p++) {
                    int best = 0;
                    float bv = o.get(p);
                    for (int c = 1; c < 6; c++) {
                        float v = o.get(c * px + p);
                        if (v > bv) { bv = v; best = c; }
                    }
                    out[i * px + p] = (byte) best;
                }
            }
        }
        return out;
    }

    public static class StaffResult {
        public int[] tokens;      // 단계마다 [rhythm, pitch, lift, articulation, slur, position]
        public float[] attention; // 단계마다 [x, y]
    }

    private static int argmaxLast(OnnxTensor t) throws OrtException {
        long[] shape = t.getInfo().getShape();
        int n = (int) shape[shape.length - 1];
        FloatBuffer b = t.getFloatBuffer();
        int off = b.limit() - n;
        int best = 0;
        float bv = b.get(off);
        for (int i = 1; i < n; i++) { float v = b.get(off + i); if (v > bv) { bv = v; best = i; } }
        return best;
    }

    private OnnxTensor i64(long v, long[] shape) throws OrtException {
        return OnnxTensor.createTensor(env, LongBuffer.wrap(new long[]{v}), shape);
    }

    /** x: 1×1×H×W (정규화된 보표 그림) */
    public StaffResult readStaff(float[] x, long[] shape, int maxSeqLen, int eos, int depth, int heads, int dim) throws OrtException {
        int hd = dim / heads;
        List<Integer> toks = new ArrayList<>();
        List<Float> att = new ArrayList<>();
        try (OnnxTensor xin = OnnxTensor.createTensor(env, FloatBuffer.wrap(x), shape);
             OrtSession.Result er = encoder.run(Collections.singletonMap("input", xin))) {
            OnnxTensor ctx = (OnnxTensor) er.get(0);
            long[] cs = ctx.getInfo().getShape(); // [1, T, D]
            int D = (int) cs[2];
            float[] first = new float[D];
            ctx.getFloatBuffer().get(first);
            try (OnnxTensor ctxReduced = OnnxTensor.createTensor(env, FloatBuffer.wrap(first), new long[]{1, 1, D})) {
                OnnxTensor[] cache = new OnnxTensor[depth * 4];
                for (int i = 0; i < cache.length; i++) cache[i] = OnnxTensor.createTensor(env, FloatBuffer.allocate(0), new long[]{1, heads, 0, hd});
                OrtSession.Result prev = null;
                long[] last = {1, 0, 0, 0, 0}; // rhythm pitch lift articulation slur
                try {
                    for (int step = 0; step < maxSeqLen; step++) {
                        Map<String, OnnxTensor> feed = new HashMap<>();
                        OnnxTensor[] small = {
                            i64(last[0], new long[]{1, 1}), i64(last[1], new long[]{1, 1}), i64(last[2], new long[]{1, 1}),
                            i64(last[3], new long[]{1, 1}), i64(last[4], new long[]{1, 1}), i64(step, new long[]{1}),
                        };
                        feed.put("rhythms", small[0]); feed.put("pitchs", small[1]); feed.put("lifts", small[2]);
                        feed.put("articulations", small[3]); feed.put("slurs", small[4]); feed.put("cache_len", small[5]);
                        feed.put("context", step == 0 ? ctx : ctxReduced);
                        for (int i = 0; i < cache.length; i++) feed.put("cache_in" + i, cache[i]);
                        OrtSession.Result o = decoder.run(feed);
                        for (OnnxTensor t : small) t.close();
                        // 이전 단계의 캐시는 이제 필요 없음
                        if (prev != null) prev.close(); else for (OnnxTensor t : cache) t.close();
                        prev = o;
                        for (int i = 0; i < cache.length; i++) cache[i] = (OnnxTensor) o.get("cache_out" + i).get();
                        int r = argmaxLast((OnnxTensor) o.get("out_rhythms").get());
                        if (r == eos) break;
                        int p = argmaxLast((OnnxTensor) o.get("out_pitchs").get());
                        int l = argmaxLast((OnnxTensor) o.get("out_lifts").get());
                        int pos = argmaxLast((OnnxTensor) o.get("out_positions").get());
                        int a = argmaxLast((OnnxTensor) o.get("out_articulations").get());
                        int s = argmaxLast((OnnxTensor) o.get("out_slurs").get());
                        toks.add(r); toks.add(p); toks.add(l); toks.add(a); toks.add(s); toks.add(pos);
                        FloatBuffer ab = ((OnnxTensor) o.get("attention").get()).getFloatBuffer();
                        att.add(ab.get(0)); att.add(ab.get(1));
                        last = new long[]{r, p, l, a, s};
                    }
                } finally {
                    if (prev != null) prev.close(); else for (OnnxTensor t : cache) t.close();
                }
            }
        }
        StaffResult res = new StaffResult();
        res.tokens = toks.stream().mapToInt(Integer::intValue).toArray();
        res.attention = new float[att.size()];
        for (int i = 0; i < att.size(); i++) res.attention[i] = att.get(i);
        return res;
    }

    @Override
    public void close() throws OrtException {
        segnet.close();
        encoder.close();
        decoder.close();
    }
}
