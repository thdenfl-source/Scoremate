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
    async evaluateSingleFrame(reshapedInput, batchNumber) {
        const model = await this.model;
        const singleBatch = tf.slice(reshapedInput, batchNumber, 1);
        const results = model.execute(singleBatch, [
            OUTPUT_TO_TENSOR_NAME.frames,
            OUTPUT_TO_TENSOR_NAME.onsets,
            OUTPUT_TO_TENSOR_NAME.contours,
        ]);
        return [results[0], results[1], results[2]];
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
        const [reshapedInput, audioOriginalLength] = await this.prepareData(singleChannelAudioData);
        const nOutputFramesOriginal = Math.floor(audioOriginalLength * (ANNOTATIONS_FPS / AUDIO_SAMPLE_RATE));
        let calculatedFrames = 0;
        for (let i = 0; i < reshapedInput.shape[0]; ++i) {
            percentCallback(i / reshapedInput.shape[0]);
            const [resultingFrames, resultingOnsets, resultingContours] = await this.evaluateSingleFrame(reshapedInput, i);
            let unwrappedResultingFrames = this.unwrapOutput(resultingFrames);
            let unwrappedResultingOnsets = this.unwrapOutput(resultingOnsets);
            let unwrappedResultingContours = this.unwrapOutput(resultingContours);
            const calculatedFramesTmp = unwrappedResultingFrames.shape[0];
            if (calculatedFrames >= nOutputFramesOriginal) {
                continue;
            }
            if (calculatedFramesTmp + calculatedFrames >= nOutputFramesOriginal) {
                const framesToOutput = nOutputFramesOriginal - calculatedFrames;
                unwrappedResultingFrames = unwrappedResultingFrames.slice([0, 0], [framesToOutput, -1]);
                unwrappedResultingOnsets = unwrappedResultingOnsets.slice([0, 0], [framesToOutput, -1]);
                unwrappedResultingContours = unwrappedResultingContours.slice([0, 0], [framesToOutput, -1]);
            }
            calculatedFrames += calculatedFramesTmp;
            const fa = await unwrappedResultingFrames.array();
            const oa = await unwrappedResultingOnsets.array();
            const ca = await unwrappedResultingContours.array();
            tf.dispose([resultingFrames, resultingOnsets, resultingContours, unwrappedResultingFrames, unwrappedResultingOnsets, unwrappedResultingContours]);
            onComplete(fa, oa, ca);
        }
        tf.dispose(reshapedInput);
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
function whereGreaterThanAxis1(arr2d, threshold) {
    const outputX = [];
    const outputY = [];
    for (let i = 0; i < arr2d.length; i++) {
        for (let j = 0; j < arr2d[i].length; j++) {
            if (arr2d[i][j] > threshold) {
                outputX.push(i);
                outputY.push(j);
            }
        }
    }
    return [outputX, outputY];
}
function meanStdDev(array) {
    const [sum, sumSquared, count] = array.reduce((prev, row) => {
        const [rowSum, rowSumsSquared, rowCount] = row.reduce((p, value) => [p[0] + value, p[1] + value * value, p[2] + 1], [0, 0, 0]);
        return [prev[0] + rowSum, prev[1] + rowSumsSquared, prev[2] + rowCount];
    }, [0, 0, 0]);
    const mean = sum / count;
    const std = Math.sqrt((1 / (count - 1)) * (sumSquared - (sum * sum) / count));
    return [mean, std];
}
function globalMax(array) {
    return array.reduce((prev, row) => Math.max(prev, ...row), 0);
}
function min3dForAxis0(array) {
    const minArray = array[0].map(v => v.slice());
    for (let x = 1; x < array.length; ++x) {
        for (let y = 0; y < array[0].length; ++y) {
            for (let z = 0; z < array[0][0].length; ++z) {
                minArray[y][z] = Math.min(minArray[y][z], array[x][y][z]);
            }
        }
    }
    return minArray;
}
function argRelMax(array, order = 1) {
    const result = [];
    for (let col = 0; col < array[0].length; ++col) {
        for (let row = 0; row < array.length; ++row) {
            let isRelMax = true;
            for (let comparisonRow = Math.max(0, row - order); isRelMax && comparisonRow <= Math.min(array.length - 1, row + order); ++comparisonRow) {
                if (comparisonRow !== row) {
                    isRelMax = isRelMax && array[row][col] > array[comparisonRow][col];
                }
            }
            if (isRelMax) {
                result.push([row, col]);
            }
        }
    }
    return result;
}
function max3dForAxis0(array) {
    const maxArray = array[0].map(v => v.slice());
    for (let x = 1; x < array.length; ++x) {
        for (let y = 0; y < array[0].length; ++y) {
            for (let z = 0; z < array[0][0].length; ++z) {
                maxArray[y][z] = Math.max(maxArray[y][z], array[x][y][z]);
            }
        }
    }
    return maxArray;
}
function isNotNull(t) {
    return t !== null;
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
function getInferredOnsets(onsets, frames, nDiff = 2) {
    const diffs = Array.from(Array(nDiff).keys())
        .map(n => n + 1)
        .map(n => {
        const framesAppended = Array(n)
            .fill(Array(frames[0].length).fill(0))
            .concat(frames);
        const nPlus = framesAppended.slice(n);
        const minusN = framesAppended.slice(0, -n);
        if (nPlus.length !== minusN.length) {
            throw new Error(`nPlus length !== minusN length: ${nPlus.length} !== ${minusN.length}`);
        }
        return nPlus.map((row, r) => row.map((v, c) => v - minusN[r][c]));
    });
    let frameDiff = min3dForAxis0(diffs);
    frameDiff = frameDiff.map(row => row.map(v => Math.max(v, 0)));
    frameDiff = frameDiff.map((row, r) => (r < nDiff ? row.fill(0) : row));
    const onsetMax = globalMax(onsets);
    const frameDiffMax = globalMax(frameDiff);
    frameDiff = frameDiff.map(row => row.map(v => (onsetMax * v) / frameDiffMax));
    return max3dForAxis0([onsets, frameDiff]);
}
export function outputToNotesPoly(frames, onsets, onsetThresh = 0.5, frameThresh = 0.3, minNoteLen = 5, inferOnsets = true, maxFreq = null, minFreq = null, melodiaTrick = true, energyTolerance = 11) {
    let inferredFrameThresh = frameThresh;
    if (inferredFrameThresh === null) {
        const [mean, std] = meanStdDev(frames);
        inferredFrameThresh = mean + std;
    }
    const nFrames = frames.length;
    constrainFrequency(onsets, frames, maxFreq, minFreq);
    let inferredOnsets = onsets;
    if (inferOnsets) {
        inferredOnsets = getInferredOnsets(onsets, frames);
    }
    const peakThresholdMatrix = inferredOnsets.map(o => o.map(() => 0));
    argRelMax(inferredOnsets).forEach(([row, col]) => {
        peakThresholdMatrix[row][col] = inferredOnsets[row][col];
    });
    const [noteStarts, freqIdxs] = whereGreaterThanAxis1(peakThresholdMatrix, onsetThresh);
    noteStarts.reverse();
    freqIdxs.reverse();
    const remainingEnergy = frames.map(frame => frame.slice());
    const noteEvents = noteStarts
        .map((noteStartIdx, idx) => {
        const freqIdx = freqIdxs[idx];
        if (noteStartIdx >= nFrames - 1) {
            return null;
        }
        let i = noteStartIdx + 1;
        let k = 0;
        while (i < nFrames - 1 && k < energyTolerance) {
            if (remainingEnergy[i][freqIdx] < inferredFrameThresh) {
                k += 1;
            }
            else {
                k = 0;
            }
            i += 1;
        }
        i -= k;
        if (i - noteStartIdx <= minNoteLen) {
            return null;
        }
        for (let j = noteStartIdx; j < i; ++j) {
            remainingEnergy[j][freqIdx] = 0;
            if (freqIdx < MAX_FREQ_IDX) {
                remainingEnergy[j][freqIdx + 1] = 0;
            }
            if (freqIdx > 0) {
                remainingEnergy[j][freqIdx - 1] = 0;
            }
        }
        const amplitude = frames
            .slice(noteStartIdx, i)
            .reduce((prev, row) => prev + row[freqIdx], 0) /
            (i - noteStartIdx);
        return {
            startFrame: noteStartIdx,
            durationFrames: i - noteStartIdx,
            pitchMidi: freqIdx + MIDI_OFFSET,
            amplitude: amplitude,
        };
    })
        .filter(isNotNull);
    if (melodiaTrick === true) {
        while (globalMax(remainingEnergy) > inferredFrameThresh) {
            const [iMid, freqIdx] = remainingEnergy.reduce((prevCoord, currRow, rowIdx) => {
                const colMaxIdx = argMax(currRow);
                return currRow[colMaxIdx] >
                    remainingEnergy[prevCoord[0]][prevCoord[1]]
                    ? [rowIdx, colMaxIdx]
                    : prevCoord;
            }, [0, 0]);
            remainingEnergy[iMid][freqIdx] = 0;
            let i = iMid + 1;
            let k = 0;
            while (i < nFrames - 1 && k < energyTolerance) {
                if (remainingEnergy[i][freqIdx] < inferredFrameThresh) {
                    k += 1;
                }
                else {
                    k = 0;
                }
                remainingEnergy[i][freqIdx] = 0;
                if (freqIdx < MAX_FREQ_IDX) {
                    remainingEnergy[i][freqIdx + 1] = 0;
                }
                if (freqIdx > 0) {
                    remainingEnergy[i][freqIdx - 1] = 0;
                }
                i += 1;
            }
            const iEnd = i - 1 - k;
            i = iMid - 1;
            k = 0;
            while (i > 0 && k < energyTolerance) {
                if (remainingEnergy[i][freqIdx] < inferredFrameThresh) {
                    k += 1;
                }
                else {
                    k = 0;
                }
                remainingEnergy[i][freqIdx] = 0;
                if (freqIdx < MAX_FREQ_IDX) {
                    remainingEnergy[i][freqIdx + 1] = 0;
                }
                if (freqIdx > 0) {
                    remainingEnergy[i][freqIdx - 1] = 0;
                }
                i -= 1;
            }
            const iStart = i + 1 + k;
            if (iStart < 0) {
                throw new Error(`iStart is not positive! value: ${iStart}`);
            }
            if (iEnd >= nFrames) {
                throw new Error(`iEnd is past end of times. (iEnd, times.length): (${iEnd}, ${nFrames})`);
            }
            const amplitude = frames.slice(iStart, iEnd).reduce((sum, row) => sum + row[freqIdx], 0) /
                (iEnd - iStart);
            if (iEnd - iStart <= minNoteLen) {
                continue;
            }
            noteEvents.push({
                startFrame: iStart,
                durationFrames: iEnd - iStart,
                pitchMidi: freqIdx + MIDI_OFFSET,
                amplitude: amplitude,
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
