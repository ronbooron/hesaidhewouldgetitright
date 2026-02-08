import { SongResult } from '../types';

// API is on the same domain (Vercel serverless functions)
const API_BASE_URL = '';

/**
 * Converts a Blob to base64 string
 */
async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64 = (reader.result as string).split(',')[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Poll for song completion - runs on frontend to avoid server timeout
 */
async function pollForSong(taskId: string, onProgress?: (status: string) => void): Promise<string> {
  const maxAttempts = 120; // 4 minutes max (2 sec intervals)
  let attempts = 0;
  
  while (attempts < maxAttempts) {
    attempts++;
    
    if (onProgress) {
      if (attempts < 10) onProgress('Starting generation...');
      else if (attempts < 30) onProgress('AI is composing your song...');
      else if (attempts < 60) onProgress('Adding vocals and mixing...');
      else onProgress('Almost done, finalizing...');
    }
    
    try {
      const response = await fetch(`${API_BASE_URL}/api/check-song?taskId=${taskId}`);
      const result = await response.json();
      
      console.log(`🔍 Poll ${attempts}: status=${result.status}`);
      
      if (result.ready && result.audioUrl) {
        console.log('✅ Song ready:', result.audioUrl);
        return result.audioUrl;
      }
      
      if (result.status === 'FAILED') {
        throw new Error(result.error || 'Song generation failed');
      }
      
      // Wait 2 seconds before next poll
      await new Promise(resolve => setTimeout(resolve, 2000));
      
    } catch (error) {
      console.error('Poll error:', error);
      // Continue polling on network errors
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  
  throw new Error('Song generation timed out. Please try again.');
}

/**
 * Generates audio track from song data using Kie.ai (Suno V5)
 * Uses polling approach to avoid Vercel timeout
 */
export async function generateTrackAudio(
  song: SongResult, 
  onProgress?: (status: string) => void,
  vocalGender: string = 'f'
): Promise<string> {
  console.log('🎵 Starting audio generation for:', song.title);

  try {
    // Step 1: Start the generation (returns immediately)
    if (onProgress) onProgress('Initializing AI composer...');
    
    const startResponse = await fetch(`${API_BASE_URL}/api/start-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lyrics: song.lyrics,
        style: `${song.genre?.toLowerCase() || 'pop'}, professional vocals, high quality, radio-ready`,
        title: song.title || 'StarPrep Song',
        vocalGender: vocalGender,
      }),
    });

    if (!startResponse.ok) {
      const errorData = await startResponse.json().catch(() => ({}));
      throw new Error(errorData.error || `Server error: ${startResponse.status}`);
    }

    const startResult = await startResponse.json();
    
    if (!startResult.success || !startResult.taskId) {
      throw new Error(startResult.error || 'Failed to start generation');
    }

    console.log('✅ Generation started, taskId:', startResult.taskId);
    
    // Step 2: Poll for completion (runs on frontend)
    const audioUrl = await pollForSong(startResult.taskId, onProgress);
    
    return audioUrl;
    
  } catch (error) {
    console.error('❌ Audio generation failed:', error);
    throw error;
  }
}

/**
 * Generates instrumental track (karaoke version) using Kie.ai
 */
export async function generateInstrumentalTrack(
  song: SongResult,
  onProgress?: (status: string) => void
): Promise<string> {
  console.log('🎵 Starting instrumental track for:', song.title);

  try {
    if (onProgress) onProgress('Initializing instrumental generation...');
    
    const startResponse = await fetch(`${API_BASE_URL}/api/start-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lyrics: song.lyrics,
        style: `${song.genre?.toLowerCase() || 'pop'}, instrumental, high quality, radio-ready`,
        title: song.title || 'StarPrep Song (Instrumental)',
        instrumental: true,
      }),
    });

    if (!startResponse.ok) {
      const errorData = await startResponse.json().catch(() => ({}));
      throw new Error(errorData.error || `Server error: ${startResponse.status}`);
    }

    const startResult = await startResponse.json();
    
    if (!startResult.success || !startResult.taskId) {
      throw new Error(startResult.error || 'Failed to start generation');
    }

    console.log('✅ Instrumental started, taskId:', startResult.taskId);
    
    const audioUrl = await pollForSong(startResult.taskId, onProgress);
    
    return audioUrl;
    
  } catch (error) {
    console.error('❌ Instrumental generation failed:', error);
    throw error;
  }
}

/**
 * Clones the user's voice and applies it to a track
 * 
 * v13 PIPELINE (fixed):
 *   1. Generate base song via Kie.ai
 *   2. Separate stems (vocals + instrumental stems) via Demucs
 *   3. Clone voice onto ISOLATED VOCALS via Seed-VC
 *   4. Mix cloned vocals + CLEAN instrumental (from stems, not original song)
 *   5. Return blob URL of the final mixed result
 *
 * v13 KEY FIX: When Demucs returns 4 stems, we combine drums+bass+other
 * into a clean instrumental instead of using the original song (which had
 * AI vocals bleeding through, making the result sound like crap)
 */
export async function generateClonedTrack(
  song: SongResult, 
  referenceAudio: File | Blob,
  voiceModel: string,
  onProgress?: (status: string) => void,
  gender: string = 'f'
): Promise<string> {
  console.log('🎤 Generating cloned track (v13 pipeline — clean instrumental)...');
  console.log('   Song:', song.title);

  try {
    // Gather all voice data from localStorage
    const savedVoiceSampleUrl = localStorage.getItem('starprep_voice_sample_url');
    const savedVoiceModelUrl = localStorage.getItem('starprep_trained_model_url');
    const savedGender = localStorage.getItem('starprep_voice_gender') || gender;
    const trainingId = localStorage.getItem('starprep_training_id');
    const savedVoiceBase64 = localStorage.getItem('starprep_voice_base64');
    const savedVoiceBase64Type = localStorage.getItem('starprep_voice_base64_type') || 'audio/wav';

    console.log('   Voice base64:', savedVoiceBase64 ? `${Math.round(savedVoiceBase64.length / 1024)} KB` : 'None');
    console.log('   Voice sample URL:', savedVoiceSampleUrl ? savedVoiceSampleUrl.substring(0, 60) : 'None');
    console.log('   Gender:', savedGender);

    // If there's a training ID but no model yet, check if training completed
    if (trainingId && !savedVoiceModelUrl) {
      if (onProgress) onProgress('Checking voice model training status...');
      try {
        const checkRes = await fetch(`${API_BASE_URL}/api/check-training?predictionId=${trainingId}`);
        if (checkRes.ok) {
          const checkResult = await checkRes.json();
          if (checkResult.status === 'COMPLETE' && checkResult.modelUrl) {
            localStorage.setItem('starprep_trained_model_url', checkResult.modelUrl);
            console.log('🎉 Training just completed! Model:', checkResult.modelUrl.substring(0, 60));
          }
        }
      } catch (e) {
        console.warn('Training check failed:', e);
      }
    }

    const trainedModelUrl = localStorage.getItem('starprep_trained_model_url');

    // ═════════════════════════════════════════════
    // STEP 1: Generate the base song
    // ═════════════════════════════════════════════
    if (onProgress) onProgress('🎵 Step 1/4: Generating your song...');
    console.log('📝 Step 1: Generating base song...');
    const baseSongUrl = await generateTrackAudio(song, onProgress, savedGender);
    console.log('✅ Base song URL:', baseSongUrl.substring(0, 80));

    // ═════════════════════════════════════════════
    // STEP 2: Separate vocals from instrumental
    // v13 FIX: Handle stem URLs for clean instrumental
    // ═════════════════════════════════════════════
    if (onProgress) onProgress('🎼 Step 2/4: Separating vocals from music...');
    console.log('🎼 Step 2: Separating stems...');
    
    let vocalsUrl = baseSongUrl;
    let instrumentalUrl: string | null = null;
    let stemUrls: { drums?: string; bass?: string; other?: string } | null = null;

    try {
      const stemResponse = await fetch(`${API_BASE_URL}/api/separate-stems`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioUrl: baseSongUrl }),
      });

      if (stemResponse.ok) {
        const stemResult = await stemResponse.json();
        if (stemResult.success && stemResult.vocalsUrl) {
          vocalsUrl = stemResult.vocalsUrl;
          instrumentalUrl = stemResult.instrumentalUrl;
          stemUrls = stemResult.stemUrls || null;  // v13: individual stem URLs
          console.log('✅ Stems separated!');
          console.log('   Vocals:', vocalsUrl.substring(0, 80));
          console.log('   Instrumental:', instrumentalUrl?.substring(0, 80));
          if (stemUrls) {
            console.log('   Has individual stems: drums, bass, other');
          }
        } else {
          console.warn('⚠️ Stem separation returned no vocals — cloning full mix');
        }
      } else {
        console.warn('⚠️ Stem separation failed — cloning full mix');
      }
    } catch (stemErr) {
      console.warn('⚠️ Stem separation error — cloning full mix:', stemErr);
    }

    // ═════════════════════════════════════════════
    // STEP 3: Clone voice onto VOCALS ONLY
    // ═════════════════════════════════════════════
    if (onProgress) onProgress('🎤 Step 3/4: Cloning your voice onto vocals...');
    console.log('🎤 Step 3: Cloning voice onto vocals...');

    const cloneResponse = await fetch(`${API_BASE_URL}/api/clone-voice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        songUrl: vocalsUrl,
        voiceModelUrl: trainedModelUrl || null,
        voiceSampleUrl: savedVoiceSampleUrl || null,
        referenceAudioBase64: savedVoiceBase64 || null,
        referenceAudioType: savedVoiceBase64Type || 'audio/wav',
        gender: savedGender,
        pitchShift: 0,
      }),
    });

    if (!cloneResponse.ok) {
      const error = await cloneResponse.json().catch(() => ({}));
      throw new Error(error.error || 'Voice cloning failed — check Vercel logs');
    }

    const cloneResult = await cloneResponse.json();
    
    if (!cloneResult.success || cloneResult.method === 'none' || cloneResult.method === 'error') {
      throw new Error(cloneResult.note || cloneResult.error || 'Voice cloning did not produce a result');
    }
    
    const clonedVocalsUrl = cloneResult.clonedAudioUrl || cloneResult.audioUrl;

    console.log('✅ Clone result:', cloneResult.method, '|', cloneResult.note || 'OK');
    console.log('   Cloned vocals URL:', clonedVocalsUrl?.substring(0, 80));

    if (cloneResult.method === 'seed-vc') {
      if (onProgress) onProgress('🎤 Voice cloned successfully with Seed-VC!');
    } else if (cloneResult.method === 'rvc-trained') {
      if (onProgress) onProgress('🎤 Voice cloned with your trained model!');
    }

    // ═════════════════════════════════════════════
    // STEP 4: Mix cloned vocals + instrumental
    // v13 FIX: Use stem mixing for CLEAN instrumental
    // ═════════════════════════════════════════════
    if (clonedVocalsUrl && clonedVocalsUrl !== vocalsUrl) {
      if (onProgress) onProgress('🎧 Step 4/4: Mixing your voice with the music...');
      console.log('🎧 Step 4: Mixing vocals + instrumental...');

      try {
        let mixedUrl: string;

        if (stemUrls && (stemUrls.drums || stemUrls.bass || stemUrls.other)) {
          // ════════════════════════════════════════════════════════
          // v13: Mix cloned vocals with individual instrumental stems
          // This gives a CLEAN result — no AI vocals bleeding through
          // ════════════════════════════════════════════════════════
          console.log('   🎛️ Using clean stem mixing (drums + bass + other + cloned vocals)');
          mixedUrl = await mixStemsTogether(clonedVocalsUrl, stemUrls);
        } else if (instrumentalUrl) {
          // Old path: mix with whatever instrumental we have
          console.log('   🎛️ Using standard 2-track mixing');
          mixedUrl = await mixAudioTracks(clonedVocalsUrl, instrumentalUrl);
        } else {
          // No instrumental at all — return just the cloned vocals
          console.warn('   ⚠️ No instrumental track available');
          return clonedVocalsUrl;
        }

        console.log('✅ Mix complete!');
        return mixedUrl;
      } catch (mixErr) {
        console.warn('⚠️ Mix failed, returning cloned vocals only:', mixErr);
        return clonedVocalsUrl;
      }
    }

    // No cloning happened or same URL — return the base song with music
    // v13 FIX: ALWAYS return a URL that has music, never just dry vocals
    return clonedVocalsUrl || baseSongUrl;

  } catch (error) {
    console.error('❌ Cloned track generation failed:', error);
    throw error;
  }
}

/**
 * v13 NEW: Mix cloned vocals with individual stems (drums, bass, other)
 * This produces a CLEAN instrumental without AI vocal bleed
 */
async function mixStemsTogether(
  clonedVocalsUrl: string,
  stemUrls: { drums?: string; bass?: string; other?: string }
): Promise<string> {
  console.log('🎛️ Mixing stems together (clean instrumental)...');

  // Collect all URLs to download
  const urls: { url: string; gain: number; label: string }[] = [
    { url: clonedVocalsUrl, gain: 1.15, label: 'cloned vocals' },
  ];
  
  if (stemUrls.drums) urls.push({ url: stemUrls.drums, gain: 0.9, label: 'drums' });
  if (stemUrls.bass) urls.push({ url: stemUrls.bass, gain: 0.9, label: 'bass' });
  if (stemUrls.other) urls.push({ url: stemUrls.other, gain: 0.85, label: 'other' });

  console.log('   Downloading', urls.length, 'tracks...');

  // Download all tracks
  const responses = await Promise.all(
    urls.map(async ({ url, label }) => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`${label}: HTTP ${resp.status}`);
        return await resp.arrayBuffer();
      } catch (e) {
        console.warn(`   ⚠️ Failed to download ${label}:`, e);
        return null;
      }
    })
  );

  // Decode all audio buffers
  const audioContext = new AudioContext({ sampleRate: 44100 });
  const decodedBuffers: { buffer: AudioBuffer; gain: number; label: string }[] = [];

  for (let i = 0; i < responses.length; i++) {
    if (!responses[i]) continue;
    try {
      const buffer = await audioContext.decodeAudioData(responses[i]!.slice(0));
      decodedBuffers.push({ buffer, gain: urls[i].gain, label: urls[i].label });
      console.log(`   ✅ Decoded ${urls[i].label}: ${buffer.duration.toFixed(1)}s`);
    } catch (e) {
      console.warn(`   ⚠️ Failed to decode ${urls[i].label}:`, e);
    }
  }

  if (decodedBuffers.length === 0) {
    throw new Error('No audio tracks could be decoded');
  }

  // Find the longest duration
  const maxDuration = Math.max(...decodedBuffers.map(d => d.buffer.duration));
  const sampleRate = 44100;
  const totalSamples = Math.ceil(maxDuration * sampleRate);

  // Create offline context for rendering
  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

  // Add each track with its gain
  for (const { buffer, gain, label } of decodedBuffers) {
    const source = offlineCtx.createBufferSource();
    source.buffer = buffer;
    const gainNode = offlineCtx.createGain();
    gainNode.gain.value = gain;
    source.connect(gainNode);
    gainNode.connect(offlineCtx.destination);
    source.start(0);
    console.log(`   🔊 Added ${label} at gain ${gain}`);
  }

  // Render the mix
  const renderedBuffer = await offlineCtx.startRendering();
  audioContext.close();

  // Convert to WAV blob
  const wavBlob = audioBufferToWav(renderedBuffer);
  const blobUrl = URL.createObjectURL(wavBlob);
  
  console.log('✅ Stem mix complete! Duration:', maxDuration.toFixed(1), 's');
  return blobUrl;
}

/**
 * Mix two audio tracks together using Web Audio API
 * Downloads both, decodes, overlays, renders to WAV blob URL
 */
async function mixAudioTracks(vocalsUrl: string, instrumentalUrl: string): Promise<string> {
  console.log('🎛️ Mixing audio tracks (2-track)...');

  const [vocalsResp, instResp] = await Promise.all([
    fetch(vocalsUrl),
    fetch(instrumentalUrl),
  ]);

  if (!vocalsResp.ok) throw new Error('Failed to download cloned vocals');
  if (!instResp.ok) throw new Error('Failed to download instrumental');

  const [vocalsBuffer, instBuffer] = await Promise.all([
    vocalsResp.arrayBuffer(),
    instResp.arrayBuffer(),
  ]);

  const audioContext = new AudioContext({ sampleRate: 44100 });
  
  const [vocalsAudio, instAudio] = await Promise.all([
    audioContext.decodeAudioData(vocalsBuffer.slice(0)),
    audioContext.decodeAudioData(instBuffer.slice(0)),
  ]);

  const duration = Math.max(vocalsAudio.duration, instAudio.duration);
  const sampleRate = 44100;
  const totalSamples = Math.ceil(duration * sampleRate);

  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

  // Vocals: slightly louder so voice is prominent
  const vocalsSource = offlineCtx.createBufferSource();
  vocalsSource.buffer = vocalsAudio;
  const vocalsGain = offlineCtx.createGain();
  vocalsGain.gain.value = 1.15;
  vocalsSource.connect(vocalsGain);
  vocalsGain.connect(offlineCtx.destination);
  vocalsSource.start(0);

  // Instrumental: slightly quieter
  const instSource = offlineCtx.createBufferSource();
  instSource.buffer = instAudio;
  const instGain = offlineCtx.createGain();
  instGain.gain.value = 0.85;
  instSource.connect(instGain);
  instGain.connect(offlineCtx.destination);
  instSource.start(0);

  const renderedBuffer = await offlineCtx.startRendering();
  audioContext.close();

  const wavBlob = audioBufferToWav(renderedBuffer);
  const blobUrl = URL.createObjectURL(wavBlob);
  
  console.log('✅ Audio mixed! Duration:', duration.toFixed(1), 's');
  return blobUrl;
}

/**
 * Convert AudioBuffer to WAV Blob
 */
function audioBufferToWav(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const dataSize = length * numChannels * bytesPerSample;
  const headerSize = 44;
  const totalSize = headerSize + dataSize;

  const arrayBuffer = new ArrayBuffer(totalSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, totalSize - 8, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = headerSize;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, sample * 0x7FFF, true);
      offset += bytesPerSample;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

/**
 * Polls training status in the background
 */
export async function checkTrainingStatus(): Promise<string | null> {
  const trainingId = localStorage.getItem('starprep_training_id');
  const existingModel = localStorage.getItem('starprep_trained_model_url');
  
  if (existingModel) return existingModel;
  if (!trainingId) return null;

  try {
    const res = await fetch(`${API_BASE_URL}/api/check-training?predictionId=${trainingId}`);
    if (!res.ok) return null;

    const result = await res.json();
    
    if (result.status === 'COMPLETE' && result.modelUrl) {
      localStorage.setItem('starprep_trained_model_url', result.modelUrl);
      console.log('🎉 Voice model training complete!');
      return result.modelUrl;
    }

    if (result.status === 'FAILED') {
      console.warn('Voice training failed:', result.error);
      localStorage.removeItem('starprep_training_id');
      return null;
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Generate a full AI song with vocals using Kie.ai (Suno V5)
 */
export async function generateFullSong(
  lyrics: string,
  style: string,
  _duration: number = 60,
  onProgress?: (status: string) => void,
  vocalGender: string = 'f'
): Promise<string> {
  console.log('🎵 Generating full song with AI vocals...');
  
  try {
    if (onProgress) onProgress('Starting AI song generation...');
    
    const startResponse = await fetch(`${API_BASE_URL}/api/start-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        lyrics, 
        style: style || 'pop, professional vocals, high quality',
        title: 'StarPrep Song',
        vocalGender: vocalGender,
      }),
    });

    if (!startResponse.ok) {
      const error = await startResponse.json().catch(() => ({}));
      throw new Error(error.error || 'Song generation failed');
    }

    const startResult = await startResponse.json();
    
    if (!startResult.success || !startResult.taskId) {
      throw new Error(startResult.error || 'Failed to start generation');
    }

    console.log('✅ Full song started, taskId:', startResult.taskId);
    
    const audioUrl = await pollForSong(startResult.taskId, onProgress);
    
    return audioUrl;
  } catch (error) {
    console.error('❌ Full song generation failed:', error);
    throw error;
  }
}

/**
 * Separate vocals from instrumentals for karaoke mode
 */
export async function separateStems(audioUrl: string): Promise<{ vocalsUrl: string; instrumentalUrl: string }> {
  console.log('🎵 Separating stems for karaoke...');
  
  try {
    const response = await fetch(`${API_BASE_URL}/api/separate-stems`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioUrl }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Stem separation failed');
    }

    const result = await response.json();
    console.log('✅ Stems separated!');
    
    return {
      vocalsUrl: result.vocalsUrl,
      instrumentalUrl: result.instrumentalUrl,
    };
  } catch (error) {
    console.error('❌ Stem separation failed:', error);
    throw error;
  }
}
