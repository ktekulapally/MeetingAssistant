/**
 * AudioChunker - Splits large (>10MB) or long (>25 min) audio files/recordings
 * into <=10MB 16kHz Mono 16-bit WAV chunks in the browser using Web Audio API.
 * This ensures compatibility with Groq Whisper's 25MB limit and Edge Function limits.
 */

class AudioChunker {
  /**
   * Splits an audio Blob/File into WAV chunks of `chunkDurationSec` seconds.
   * @param {Blob} audioBlob
   * @param {number} chunkDurationSec - Default 300s (5 mins -> ~9.6 MB per WAV chunk)
   * @param {function(string):void} onProgress - Optional status callback
   * @returns {Promise<{chunks: Blob[], totalDuration: number}>}
   */
  static async chunkAudio(audioBlob, chunkDurationSec = 300, onProgress = null) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error("Web Audio API is not supported in this browser for large file chunking.");
    }

    if (onProgress) onProgress("🔄 Decoding audio for chunking...");

    const arrayBuffer = await audioBlob.arrayBuffer();
    const audioCtx = new AudioCtx();
    let audioBuffer;

    try {
      audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    } catch (decodeErr) {
      await audioCtx.close().catch(() => {});
      // Fallback for MP3 files if browser decodeAudioData fails on very large files
      if ((audioBlob.type || "").includes("mpeg") || (audioBlob.name || "").toLowerCase().endsWith(".mp3")) {
        console.warn("decodeAudioData failed, falling back to byte-slicing for MP3:", decodeErr);
        return AudioChunker._byteSliceFallback(audioBlob, 9 * 1024 * 1024);
      }
      throw new Error(`Could not decode large audio file: ${decodeErr.message || "Unsupported format"}`);
    }

    await audioCtx.close().catch(() => {});

    const targetSampleRate = 16000;
    const totalDuration = audioBuffer.duration;
    const numChunks = Math.max(1, Math.ceil(totalDuration / chunkDurationSec));
    const chunks = [];

    for (let i = 0; i < numChunks; i++) {
      const startSec = i * chunkDurationSec;
      const endSec = Math.min((i + 1) * chunkDurationSec, totalDuration);
      const segDuration = endSec - startSec;
      if (segDuration <= 0.1) continue;

      if (onProgress) {
        onProgress(`✂️ Preparing audio chunk ${i + 1} of ${numChunks}...`);
      }

      const targetLength = Math.ceil(segDuration * targetSampleRate);
      const offlineCtx = new OfflineAudioContext(1, targetLength, targetSampleRate);
      const source = offlineCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(offlineCtx.destination);
      source.start(0, startSec, segDuration);

      const renderedBuffer = await offlineCtx.startRendering();
      const wavBlob = AudioChunker._encodeWav(renderedBuffer.getChannelData(0), targetSampleRate);
      chunks.push(wavBlob);
    }

    return { chunks, totalDuration };
  }

  /**
   * Byte-slicing fallback for MP3s when decodeAudioData cannot decode.
   */
  static _byteSliceFallback(blob, maxBytes) {
    const chunks = [];
    let offset = 0;
    while (offset < blob.size) {
      chunks.push(blob.slice(offset, offset + maxBytes, blob.type || "audio/mpeg"));
      offset += maxBytes;
    }
    return { chunks, totalDuration: 0 };
  }

  /**
   * Encodes Float32Array PCM samples into a 16-bit Mono WAV Blob.
   */
  static _encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);

    const writeString = (offset, str) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // PCM format
    view.setUint16(22, 1, true);  // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // Byte rate
    view.setUint16(32, 2, true);  // Block align
    view.setUint16(34, 16, true); // Bits per sample
    writeString(36, "data");
    view.setUint32(40, samples.length * 2, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }

    return new Blob([view], { type: "audio/wav" });
  }
}

window.AudioChunker = AudioChunker;
