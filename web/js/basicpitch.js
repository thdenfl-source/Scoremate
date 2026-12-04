// Spotify Basic Pitch (Apache-2.0, https://github.com/spotify/basic-pitch-ts) — 브라우저용으로 묶음
// 원본: @spotify/basic-pitch 1.0.1 (esm/inference.js, esm/toMidi.js). MIDI 파일 쓰기 부분만 뺐어요.
// 이 파일보다 먼저 vendor/tf.min.js(TensorFlow.js)를 불러와야 해요.
const tf = window.tf;
const OUTPUT_TO_TENSOR_NAME = {
    contours: 'Identity',
    onsets: 'Identity_2',
    frames: 'Identity_1',
};
const NUM_CHANNELS = 1;
const AUDIO_SAMPLE_RATE = 22050;
const FFT_HOP = 256;
const ANNOTATIONS_FPS = Math.floor(AUDIO_SAMPLE_RATE / FFT_HOP);
const AUDIO_WINDOW_LENGTH_SECONDS = 2;
const AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH_SECONDS - FFT_HOP;
const N_OVERLAPPING_FRAMES = 30;
const N_OVERLAP_OVER_2 = Math.floor(N_OVERLAPPING_FRAMES / 2);
const OVERLAP_LENGTH_FRAMES = N_OVERLAPPING_FRAMES * FFT_HOP;
const HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LENGTH_FRAMES;
export class BasicPitch {
    constructor(modelOrModelPath) {
        if (OVERLAP_LENGTH_FRAMES % 2 !== 0) {
            throw new Error(`OVERLAP_LENGTH_FRAMES is not divisible by 2! Is ${OVERLAP_LENGTH_FRAMES}`);
        }
        this.model =
            typeof modelOrModelPath === 'string'
                ? tf.loadGraphModel(modelOrModelPath)
                : modelOrModelPath;
    }
    adjustNoteStart(notes, offsetSeconds) {
        return notes.map((note) => ({
            startTimeSeconds: note.startTimeSeconds + offsetSeconds,
            durationSeconds: note.durationSeconds,
            pitch_midi: note.pitchMidi,
            amplitude: note.amplitude,
            pitchBends: note.pitchBends,
        }));
    }
    async prepareData(singleChannelAudioData) {
        // tf.signal.frame(앞에 0 채움, padEnd=true, 0)과 똑같이 — 직접 잘라서 (wasm 계산 방식에서도 되게)
        const lead = Math.floor(OVERLAP_LENGTH_FRAMES / 2);
        const size = lead + singleChannelAudioData.length;
        const n = Math.max(1, Math.ceil(size / HOP_SIZE));
        const buf = new Float32Array(n * AUDIO_N_SAMPLES);
        for (let f = 0; f < n; f++) {
            const start = f * HOP_SIZE;
            for (let k = 0; k < AUDIO_N_SAMPLES; k++) {
                const i = start + k - lead;
                if (i >= singleChannelAudioData.length) break;
                if (i >= 0) buf[f * AUDIO_N_SAMPLES + k] = singleChannelAudioData[i];
            }
        }
        return [tf.tensor3d(buf, [n, AUDIO_N_SAMPLES, 1]), singleChannelAudioData.length];
    }
    unwrapOutput(result) {
        let rawOutput = result;
        rawOutput = result.slice([0, N_OVERLAP_OVER_2, 0], [-1, result.shape[1] - 2 * N_OVERLAP_OVER_2, -1]);
        const outputShape = rawOutput.shape;
        return rawOutput.reshape([outputShape[0] * outputShape[1], outputShape[2]]);
    }
    // 창(2초)마다 모델 실행 → onComplete(frames 행들, onsets 행들) — 각 행은 Float32Array(88)
    // 중간 텐서는 tf.tidy로 모두 정리 (긴 곡에서 메모리가 쌓이지 않게). contours는 쓰지 않아서 계산하지 않음
    async evaluateModel(resampledBuffer, onComplete, percentCallback) {
        let singleChannelAudioData;
        if (resampledBuffer instanceof Float32Array) {
            singleChannelAudioData = resampledBuffer;
        }
        else {
            if (resampledBuffer.sampleRate !== AUDIO_SAMPLE_RATE) {
                throw new Error(`Input audio buffer is not at correct sample rate! ` +
                    `Is ${resampledBuffer.sampleRate}. Should be ${AUDIO_SAMPLE_RATE}`);
            }
            if (resampledBuffer.numberOfChannels !== NUM_CHANNELS) {
                throw new Error(`Input audio buffer is not mono! ` +
                    `Number of channels is ${resampledBuffer.numberOfChannels}. Should be ${NUM_CHANNELS}`);
            }
            singleChannelAudioData = resampledBuffer.getChannelData(0);
        }
        const model = await this.model;
        const [reshapedInput, audioOriginalLength] = await this.prepareData(singleChannelAudioData);
        try {
            const nOutputFramesOriginal = Math.floor(audioOriginalLength * (ANNOTATIONS_FPS / AUDIO_SAMPLE_RATE));
            const nBatches = reshapedInput.shape[0];
            let calculatedFrames = 0;
            for (let i = 0; i < nBatches; ++i) {
                percentCallback(i / nBatches);
                if (calculatedFrames >= nOutputFramesOriginal) {
                    continue; // 이미 다 나옴 — 남은 창은 계산하지 않음
                }
                let calculatedFramesTmp = 0;
                const [fT, oT] = tf.tidy(() => {
                    const singleBatch = tf.slice(reshapedInput, i, 1);
                    const results = model.execute(singleBatch, [OUTPUT_TO_TENSOR_NAME.frames, OUTPUT_TO_TENSOR_NAME.onsets]);
                    let uf = this.unwrapOutput(results[0]);
                    let uo = this.unwrapOutput(results[1]);
                    calculatedFramesTmp = uf.shape[0];
                    if (calculatedFramesTmp + calculatedFrames >= nOutputFramesOriginal) {
                        const framesToOutput = nOutputFramesOriginal - calculatedFrames;
                        uf = uf.slice([0, 0], [framesToOutput, -1]);
                        uo = uo.slice([0, 0], [framesToOutput, -1]);
                    }
                    return [uf, uo];
                });
                calculatedFrames += calculatedFramesTmp;
                let fd; let od;
                try {
                    [fd, od] = await Promise.all([fT.data(), oT.data()]);
                }
                finally {
                    tf.dispose([fT, oT]);
                }
                const nRows = fT.shape[0]; const nCols = fT.shape[1];
                const rows = (d) => Array.from({ length: nRows }, (_, r) => d.subarray(r * nCols, (r + 1) * nCols));
                onComplete(rows(fd), rows(od));
            }
        }
        finally {
            tf.dispose(reshapedInput);
        }
        percentCallback(1.0);
    }
}

const MIDI_OFFSET = 21;
const TM_AUDIO_SAMPLE_RATE = 22050;
const AUDIO_WINDOW_LENGTH = 2;
const TM_FFT_HOP = 256;
const TM_ANNOTATIONS_FPS = Math.floor(TM_AUDIO_SAMPLE_RATE / TM_FFT_HOP);
const ANNOT_N_FRAMES = TM_ANNOTATIONS_FPS * AUDIO_WINDOW_LENGTH;
const TM_AUDIO_N_SAMPLES = TM_AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH - TM_FFT_HOP;
const WINDOW_OFFSET = (TM_FFT_HOP / TM_AUDIO_SAMPLE_RATE) * (ANNOT_N_FRAMES - TM_AUDIO_N_SAMPLES / TM_FFT_HOP) +
    0.0018;
const MAX_FREQ_IDX = 87;
const CONTOURS_BINS_PER_SEMITONE = 3;
const ANNOTATIONS_BASE_FREQUENCY = 27.5;
const ANNOTATIONS_N_SEMITONES = 88;
const N_FREQ_BINS_CONTOURS = ANNOTATIONS_N_SEMITONES * CONTOURS_BINS_PER_SEMITONE;
const hzToMidi = (hz) => 12 * (Math.log2(hz) - Math.log2(440.0)) + 69;
const midiToHz = (midi) => 440.0 * 2.0 ** ((midi - 69.0) / 12.0);
const modelFrameToTime = (frame) => (frame * TM_FFT_HOP) / TM_AUDIO_SAMPLE_RATE -
    WINDOW_OFFSET * Math.floor(frame / ANNOT_N_FRAMES);
function argMax(arr) {
    return arr.length === 0
        ? null
        : arr.reduce((maxIndex, currentValue, index) => arr[maxIndex] > currentValue ? maxIndex : index, -1);
}
const argMaxAxis1 = (arr) => arr.map(row => argMax(row));
function meanStdDev(array) {
    const [sum, sumSquared, count] = array.reduce((prev, row) => {
        const [rowSum, rowSumsSquared, rowCount] = row.reduce((p, value) => [p[0] + value, p[1] + value * value, p[2] + 1], [0, 0, 0]);
        return [prev[0] + rowSum, prev[1] + rowSumsSquared, prev[2] + rowCount];
    }, [0, 0, 0]);
    const mean = sum / count;
    const std = Math.sqrt((1 / (count - 1)) * (sumSquared - (sum * sum) / count));
    return [mean, std];
}
function constrainFrequency(onsets, frames, maxFreq, minFreq) {
    if (maxFreq) {
        const maxFreqIdx = hzToMidi(maxFreq) - MIDI_OFFSET;
        for (let i = 0; i < onsets.length; i++) {
            onsets[i].fill(0, maxFreqIdx);
        }
        for (let i = 0; i < frames.length; i++) {
            frames[i].fill(0, maxFreqIdx);
        }
    }
    if (minFreq) {
        const minFreqIdx = hzToMidi(minFreq) - MIDI_OFFSET;
        for (let i = 0; i < onsets.length; i++) {
            onsets[i].fill(0, 0, minFreqIdx);
        }
        for (let i = 0; i < frames.length; i++) {
            frames[i].fill(0, 0, minFreqIdx);
        }
    }
}
// 원본과 같은 음을 내되, 큰 배열을 여러 번 복사하지 않고 melodia 단계의 최댓값 찾기를 한 번 정렬로 (긴 곡도 빠르게)
export function outputToNotesPoly(frames, onsets, onsetThresh = 0.5, frameThresh = 0.3, minNoteLen = 5, inferOnsets = true, maxFreq = null, minFreq = null, melodiaTrick = true, energyTolerance = 11) {
    let inferredFrameThresh = frameThresh;
    if (inferredFrameThresh === null) {
        const [mean, std] = meanStdDev(frames);
        inferredFrameThresh = mean + std;
    }
    const nFrames = frames.length;
    if (!nFrames) return [];
    const nCols = frames[0].length;
    constrainFrequency(onsets, frames, maxFreq, minFreq);
    // 음 시작 세기 (원본 getInferredOnsets와 같은 계산, 평평한 배열)
    const N = nFrames * nCols;
    const inferred = new Float64Array(N);
    if (inferOnsets) {
        const nDiff = 2;
        let onsetMax = 0;
        for (let r = 0; r < nFrames; r++) for (let c = 0; c < nCols; c++) onsetMax = Math.max(onsetMax, onsets[r][c]);
        let frameDiffMax = 0;
        for (let r = 0; r < nFrames; r++) {
            for (let c = 0; c < nCols; c++) {
                let v = 0;
                if (r >= nDiff) {
                    const cur = frames[r][c];
                    v = Math.max(Math.min(cur - frames[r - 1][c], cur - frames[r - 2][c]), 0);
                }
                inferred[r * nCols + c] = v;
                frameDiffMax = Math.max(frameDiffMax, v);
            }
        }
        for (let r = 0; r < nFrames; r++) {
            for (let c = 0; c < nCols; c++) {
                const i = r * nCols + c;
                inferred[i] = Math.max(onsets[r][c], (onsetMax * inferred[i]) / frameDiffMax);
            }
        }
    }
    else {
        for (let r = 0; r < nFrames; r++) for (let c = 0; c < nCols; c++) inferred[r * nCols + c] = onsets[r][c];
    }
    // 열마다 앞뒤 프레임보다 큰 곳(봉우리) 중 기준값을 넘는 곳 → 늦은 프레임·높은 음부터 처리
    const isPeak = (r, c) => {
        const v = inferred[r * nCols + c];
        if (r > 0 && !(v > inferred[(r - 1) * nCols + c])) return false;
        if (r < nFrames - 1 && !(v > inferred[(r + 1) * nCols + c])) return false;
        return true;
    };
    // 남은 에너지: 원본 행이 Float32Array면 같은 정밀도로 (값이 그대로라 결과 같음)
    const Rem = frames[0] instanceof Float32Array ? Float32Array : Float64Array;
    const rem = new Rem(N);
    for (let r = 0; r < nFrames; r++) rem.set(frames[r], r * nCols);
    const zero3 = (j, freqIdx) => {
        rem[j * nCols + freqIdx] = 0;
        if (freqIdx < MAX_FREQ_IDX) rem[j * nCols + freqIdx + 1] = 0;
        if (freqIdx > 0) rem[j * nCols + freqIdx - 1] = 0;
    };
    const ampOf = (a, b, freqIdx) => {
        let sum = 0;
        for (let j = a; j < b; j++) sum += frames[j][freqIdx];
        return sum / (b - a);
    };
    const noteEvents = [];
    for (let noteStartIdx = nFrames - 1; noteStartIdx >= 0; noteStartIdx--) {
        for (let freqIdx = nCols - 1; freqIdx >= 0; freqIdx--) {
            const pv = isPeak(noteStartIdx, freqIdx) ? inferred[noteStartIdx * nCols + freqIdx] : 0;
            if (!(pv > onsetThresh)) continue;
            if (noteStartIdx >= nFrames - 1) continue;
            let i = noteStartIdx + 1;
            let k = 0;
            while (i < nFrames - 1 && k < energyTolerance) {
                if (rem[i * nCols + freqIdx] < inferredFrameThresh) k += 1;
                else k = 0;
                i += 1;
            }
            i -= k;
            if (i - noteStartIdx <= minNoteLen) continue;
            for (let j = noteStartIdx; j < i; ++j) zero3(j, freqIdx);
            noteEvents.push({
                startFrame: noteStartIdx,
                durationFrames: i - noteStartIdx,
                pitchMidi: freqIdx + MIDI_OFFSET,
                amplitude: ampOf(noteStartIdx, i, freqIdx),
            });
        }
    }
    if (melodiaTrick === true) {
        // 원본은 매번 전체에서 가장 큰 칸을 찾음(같은 값이면 [0,0] → 앞 프레임 → 높은 음 순).
        // 칸 값은 0으로만 바뀌므로, 기준값을 넘는 칸을 한 번 같은 순서로 정렬해 두고 차례로 꺼내면 같은 결과
        const cand = [];
        for (let i = 0; i < N; i++) if (rem[i] > inferredFrameThresh) cand.push(i);
        cand.sort((a, b) => (rem[b] - rem[a]) || (a === 0 ? -1 : b === 0 ? 1 : 0) || (Math.floor(a / nCols) - Math.floor(b / nCols)) || (b - a));
        for (const cell of cand) {
            if (!(rem[cell] > inferredFrameThresh)) continue; // 이미 지워진 칸
            const iMid = Math.floor(cell / nCols);
            const freqIdx = cell - iMid * nCols;
            rem[cell] = 0;
            let i = iMid + 1;
            let k = 0;
            while (i < nFrames - 1 && k < energyTolerance) {
                if (rem[i * nCols + freqIdx] < inferredFrameThresh) k += 1;
                else k = 0;
                zero3(i, freqIdx);
                i += 1;
            }
            const iEnd = i - 1 - k;
            i = iMid - 1;
            k = 0;
            while (i > 0 && k < energyTolerance) {
                if (rem[i * nCols + freqIdx] < inferredFrameThresh) k += 1;
                else k = 0;
                zero3(i, freqIdx);
                i -= 1;
            }
            const iStart = i + 1 + k;
            if (iStart < 0) {
                throw new Error(`iStart is not positive! value: ${iStart}`);
            }
            if (iEnd >= nFrames) {
                throw new Error(`iEnd is past end of times. (iEnd, times.length): (${iEnd}, ${nFrames})`);
            }
            if (iEnd - iStart <= minNoteLen) continue;
            noteEvents.push({
                startFrame: iStart,
                durationFrames: iEnd - iStart,
                pitchMidi: freqIdx + MIDI_OFFSET,
                amplitude: ampOf(iStart, iEnd, freqIdx),
            });
        }
    }
    return noteEvents;
}
const gaussian = (M, std) => Array.from(Array(M).keys()).map(n => Math.exp((-1 * (n - (M - 1) / 2) ** 2) / (2 * std ** 2)));
const midiPitchToContourBin = (pitchMidi) => 12.0 *
    CONTOURS_BINS_PER_SEMITONE *
    Math.log2(midiToHz(pitchMidi) / ANNOTATIONS_BASE_FREQUENCY);
export function addPitchBendsToNoteEvents(contours, notes, nBinsTolerance = 25) {
    const windowLength = nBinsTolerance * 2 + 1;
    const freqGaussian = gaussian(windowLength, 5);
    return notes.map(note => {
        const freqIdx = Math.floor(Math.round(midiPitchToContourBin(note.pitchMidi)));
        const freqStartIdx = Math.max(freqIdx - nBinsTolerance, 0);
        const freqEndIdx = Math.min(N_FREQ_BINS_CONTOURS, freqIdx + nBinsTolerance + 1);
        const freqGuassianSubMatrix = freqGaussian.slice(Math.max(0, nBinsTolerance - freqIdx), windowLength -
            Math.max(0, freqIdx - (N_FREQ_BINS_CONTOURS - nBinsTolerance - 1)));
        const pitchBendSubmatrix = contours
            .slice(note.startFrame, note.startFrame + note.durationFrames)
            .map(d => d
            .slice(freqStartIdx, freqEndIdx)
            .map((v, col) => v * freqGuassianSubMatrix[col]));
        const pbShift = nBinsTolerance - Math.max(0, nBinsTolerance - freqIdx);
        const bends = argMaxAxis1(pitchBendSubmatrix).map(v => v - pbShift);
        return Object.assign(Object.assign({}, note), { pitchBends: bends });
    });
}
export const noteFramesToTime = (notes) => notes.map(note => {
    return {
        pitchMidi: note.pitchMidi,
        amplitude: note.amplitude,
        pitchBends: note.pitchBends,
        startTimeSeconds: modelFrameToTime(note.startFrame),
        durationSeconds: modelFrameToTime(note.startFrame + note.durationFrames) -
            modelFrameToTime(note.startFrame),
    };
});
