// api/clone-voice.js — Voice cloning with 3-tier fallback (v12 FIXED)
// 
// ═══════════════════════════════════════════════════════════════
// v12 FIXES:
//   1. HuggingFace Bearer auth on ALL Gradio calls (spaces now require it)
//   2. Detects actual audio format from base64 magic bytes (webm vs wav)
//   3. Labels uploads with correct MIME type + extension
//   4. Improved Seed-VC parameters for better singing quality
//   5. Better error logging for diagnosis
//   6. Accepts referenceAudioType from frontend
// ═══════════════════════════════════════════════════════════════
//
// Tier 1: Replicate RVC with user's TRAINED custom model (.pth)
// Tier 2: Seed-VC via HuggingFace (zero-shot, free) — MULTI-SPACE FALLBACK
// Tier 3: Replicate RVC with gender-matched preset voice
//
// Keys: REPLICATE_API_TOKEN (required for Tier 1 & 3)
//       HF_TOKEN (optional but STRONGLY recommended for Tier 2)

// ── Seed-VC HuggingFace spaces to try (in order) ──
var SEED_VC_SPACES = [
  'https://plachta-seed-vc.hf.space',
  'https://uniaff-seed-vc.hf.space',
  'https://antoniomae-seed-vc.hf.space',
];

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    var body = req.body;
    var songUrl = body.songUrl;
    var voiceModelUrl = body.voiceModelUrl;
    var voiceSampleUrl = body.voiceSampleUrl;
    var referenceAudioBase64 = body.referenceAudioBase64;
    var referenceAudioType = body.referenceAudioType || 'audio/wav';
    var pitchShift = body.pitchShift || 0;
    var gender = body.gender || 'female';

    console.log('══════════════════════════════════════');
    console.log('🎤 VOICE CLONE REQUEST (v12 — HF auth + format fix)');
    console.log('   Song:', songUrl ? songUrl.substring(0, 80) : 'MISSING');
    console.log('   Trained model:', voiceModelUrl ? voiceModelUrl.substring(0, 80) : 'NONE');
    console.log('   Voice sample URL:', voiceSampleUrl ? voiceSampleUrl.substring(0, 80) : 'NONE');
    console.log('   Reference base64:', referenceAudioBase64 ? Math.round(referenceAudioBase64.length / 1024) + ' KB' : 'NONE');
    console.log('   Reference type:', referenceAudioType);
    console.log('   Gender:', gender, '| Pitch:', pitchShift);
    console.log('   HF_TOKEN:', process.env.HF_TOKEN ? 'SET (' + process.env.HF_TOKEN.substring(0, 8) + '...)' : 'NOT SET');
    console.log('══════════════════════════════════════');

    if (!songUrl) return res.status(400).json({ error: 'songUrl required' });

    var REP = process.env.REPLICATE_API_TOKEN;

    // ══════════════════════════════════════════════════
    // TIER 1: Replicate RVC with TRAINED custom model
    // ══════════════════════════════════════════════════
    if (voiceModelUrl && !voiceModelUrl.startsWith('preset:') && !voiceModelUrl.startsWith('data:') && REP) {
      console.log('🥇 TIER 1: Trying Replicate RVC with trained model...');
      var result1 = await tryReplicateRVC(songUrl, pitchShift, REP, {
        rvc_model: 'CUSTOM',
        custom_rvc_model_download_url: voiceModelUrl,
      });
      if (result1) {
        console.log('✅ TIER 1 SUCCESS');
        return ok(res, result1, 'rvc-trained', 'Voice cloned with your trained model!');
      }
      console.log('❌ TIER 1 failed — trying Tier 2...');
    }

    // ══════════════════════════════════════════════════
    // TIER 2: Seed-VC via HuggingFace (zero-shot)
    // FIXED v12: HF auth + format detection + better params
    // ══════════════════════════════════════════════════
    console.log('🥈 TIER 2: Trying Seed-VC (HuggingFace) — multi-space...');
    var seedResult = await trySeedVCMultiSpace(
      songUrl, voiceSampleUrl, referenceAudioBase64, referenceAudioType, gender, pitchShift
    );
    if (seedResult) {
      console.log('✅ TIER 2 SUCCESS — Seed-VC singing voice conversion');
      return ok(res, seedResult, 'seed-vc', 'Voice cloned with Seed-VC! 🎤');
    }
    console.log('❌ TIER 2 failed — trying Tier 3...');

    // ══════════════════════════════════════════════════
    // TIER 3: REMOVED — No more preset/stock voices
    // User wants THEIR voice or an error, not "Ariana Grande"
    // ══════════════════════════════════════════════════

    // ══════════════════════════════════════════════════
    // ALL FAILED — return ERROR, NOT the original song
    // v12 FIX: No more silent fallback to stock vocals!
    // ══════════════════════════════════════════════════
    console.log('❌ ALL TIERS FAILED — returning error (no silent fallback)');
    return res.status(500).json({
      success: false,
      error: 'Voice cloning failed on all tiers. Check: 1) HF_TOKEN set in Vercel? 2) Voice recorded in Voice Clone mode? 3) Check function logs for details.',
      method: 'none',
    });

  } catch (error) {
    console.error('❌ clone-voice error:', error);
    return res.status(500).json({
      success: false,
      error: 'Voice cloning error: ' + error.message,
      method: 'error',
    });
  }
};

// Increase body size limit for base64 audio
module.exports.config = { api: { bodyParser: { sizeLimit: '25mb' } } };

// ── Response helper ──
function ok(res, url, method, note) {
  return res.status(200).json({
    success: true,
    clonedAudioUrl: url,
    audioUrl: url,
    method: method || 'unknown',
    note: note || undefined,
  });
}

// ── Pick a gender-appropriate RVC preset ──
function pickGenderPreset(gender) {
  var g = (gender || '').toLowerCase();
  if (g === 'm' || g === 'male') return 'OG';
  return 'Ariana Grande';
}

function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

// ── Detect actual audio MIME type from buffer magic bytes ──
function detectAudioMime(buffer) {
  if (!buffer || buffer.length < 12) return 'audio/wav';
  // RIFF....WAVE = WAV
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46) {
    return 'audio/wav';
  }
  // 1a 45 df a3 = webm/matroska
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return 'audio/webm';
  }
  // OggS = ogg
  if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
    return 'audio/ogg';
  }
  // ID3 or ff fb = mp3
  if ((buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) ||
      (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) {
    return 'audio/mpeg';
  }
  // fLaC = flac
  if (buffer[0] === 0x66 && buffer[1] === 0x4c && buffer[2] === 0x61 && buffer[3] === 0x43) {
    return 'audio/flac';
  }
  return 'audio/wav'; // default assumption
}

// ── Get file extension from MIME ──
function mimeToExt(mime) {
  var map = {
    'audio/wav': 'wav',
    'audio/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/flac': 'flac',
  };
  return map[mime] || 'wav';
}

// ── Get HF auth headers ──
function getHFHeaders() {
  var headers = {};
  var token = process.env.HF_TOKEN;
  if (token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  return headers;
}

// ══════════════════════════════════════════════════
// Replicate RVC — supports both CUSTOM and preset models
// ══════════════════════════════════════════════════
async function tryReplicateRVC(songUrl, pitchShift, apiToken, modelConfig) {
  try {
    var input = {
      song_input: songUrl,
      pitch_change: parseInt(pitchShift) || 0,
      index_rate: 0.5,
      filter_radius: 3,
      rms_mix_rate: 0.25,
      protect: 0.33,
    };
    Object.assign(input, modelConfig);

    console.log('   RVC config:', JSON.stringify({
      rvc_model: input.rvc_model,
      pitch_change: input.pitch_change,
      has_custom_url: !!input.custom_rvc_model_download_url,
    }));

    var r = await fetch('https://api.replicate.com/v1/models/zsxkib/realistic-voice-cloning/predictions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiToken,
        'Content-Type': 'application/json',
        Prefer: 'wait=55',
      },
      body: JSON.stringify({ input: input }),
    });

    if (!r.ok) {
      var errText = await r.text();
      console.log('   ❌ RVC HTTP', r.status, errText.substring(0, 200));
      return null;
    }

    var pred = await r.json();

    if (pred.output) {
      return Array.isArray(pred.output) ? pred.output[0] : pred.output;
    }

    if (pred.id && pred.status !== 'failed') {
      console.log('   ⏳ RVC processing:', pred.id);
      for (var i = 0; i < 3; i++) {
        await sleep(5000);
        var sr = await fetch('https://api.replicate.com/v1/predictions/' + pred.id, {
          headers: { Authorization: 'Bearer ' + apiToken },
        });
        if (!sr.ok) continue;
        var s = await sr.json();
        if (s.status === 'succeeded' && s.output) {
          return Array.isArray(s.output) ? s.output[0] : s.output;
        }
        if (s.status === 'failed') {
          console.log('   ❌ RVC failed:', s.error);
          return null;
        }
      }
    }

    if (pred.status === 'failed') {
      console.log('   ❌ RVC failed:', pred.error);
    }

    return null;
  } catch (e) {
    console.log('   ❌ RVC exception:', e.message);
    return null;
  }
}

// ══════════════════════════════════════════════════
// Seed-VC — TRY MULTIPLE SPACES with fallback
// FIXED v12: Proper MIME detection + HF auth
// ══════════════════════════════════════════════════
async function trySeedVCMultiSpace(songUrl, voiceSampleUrl, referenceAudioBase64, referenceAudioType, gender, pitchShift) {
  var songBuffer = null;
  var refBuffer = null;
  var refMime = 'audio/wav';

  try {
    // Download the song
    console.log('   📥 Downloading AI song...');
    var songResp = await fetch(songUrl, { signal: AbortSignal.timeout(30000) });
    if (!songResp.ok) {
      console.log('   ❌ Failed to download song:', songResp.status);
      return null;
    }
    songBuffer = Buffer.from(await songResp.arrayBuffer());
    console.log('   ✅ Song downloaded:', songBuffer.length, 'bytes');

    // ═══════════════════════════════════════════════
    // Get reference audio — PREFER BASE64
    // v12: Detect actual format from magic bytes
    // ═══════════════════════════════════════════════
    if (referenceAudioBase64) {
      console.log('   🎙️ Using base64 reference audio (preferred path)...');
      var b64 = referenceAudioBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
      refBuffer = Buffer.from(b64, 'base64');
      // Detect actual format from magic bytes (don't trust the label!)
      refMime = detectAudioMime(refBuffer);
      console.log('   ✅ Reference from base64:', refBuffer.length, 'bytes | Detected format:', refMime);
      
      if (refMime === 'audio/webm') {
        console.log('   ⚠️ WARNING: Reference is webm — Seed-VC works best with WAV');
      }
    } else if (voiceSampleUrl && voiceSampleUrl.startsWith('data:')) {
      console.log('   🎙️ Extracting audio from data: URL...');
      var b64Match = voiceSampleUrl.match(/^data:[^;]+;base64,(.+)$/);
      if (b64Match) {
        refBuffer = Buffer.from(b64Match[1], 'base64');
        refMime = detectAudioMime(refBuffer);
      }
    } else if (voiceSampleUrl && !voiceSampleUrl.startsWith('preset:') && !voiceSampleUrl.startsWith('blob:')) {
      console.log('   🎙️ Downloading reference audio from URL (fallback)...');
      var fetchHeaders = {};
      if (voiceSampleUrl.includes('api.replicate.com')) {
        var repToken = process.env.REPLICATE_API_TOKEN;
        if (repToken) {
          fetchHeaders['Authorization'] = 'Bearer ' + repToken;
          console.log('   🔑 Adding Replicate auth header');
        }
      }
      try {
        var refResp = await fetch(voiceSampleUrl, { headers: fetchHeaders, signal: AbortSignal.timeout(15000) });
        if (refResp.ok) {
          refBuffer = Buffer.from(await refResp.arrayBuffer());
          refMime = detectAudioMime(refBuffer);
        } else {
          console.log('   ⚠️ URL download failed:', refResp.status);
        }
      } catch (dlErr) {
        console.log('   ⚠️ URL download error:', dlErr.message);
      }
    }

    if (!refBuffer || refBuffer.length < 1000) {
      console.log('   ❌ No valid reference audio available');
      if (refBuffer) console.log('   ❌ Reference too small:', refBuffer.length, 'bytes');
      return null;
    }

    console.log('   ✅ Reference audio ready:', refBuffer.length, 'bytes | Format:', refMime);
  } catch (prepErr) {
    console.log('   ❌ Audio preparation error:', prepErr.message);
    return null;
  }

  // Step 2: Try each Seed-VC space
  var semitones = parseInt(pitchShift) || 0;

  for (var s = 0; s < SEED_VC_SPACES.length; s++) {
    var SPACE = SEED_VC_SPACES[s];
    console.log('   🌐 Trying space ' + (s + 1) + '/' + SEED_VC_SPACES.length + ': ' + SPACE);

    try {
      var result = await trySeedVCSingleSpace(SPACE, songBuffer, refBuffer, refMime, semitones);
      if (result) {
        console.log('   ✅ Space succeeded: ' + SPACE);
        return result;
      }
      console.log('   ❌ Space failed: ' + SPACE);
    } catch (spaceErr) {
      console.log('   ❌ Space error (' + SPACE + '):', spaceErr.message);
    }
  }

  console.log('   ❌ All Seed-VC spaces failed');
  return null;
}

// ══════════════════════════════════════════════════
// Try a single Seed-VC space
// FIXED v12: Correct MIME types + HF auth
// ══════════════════════════════════════════════════
async function trySeedVCSingleSpace(SPACE, songBuffer, refBuffer, refMime, semitones) {
  try {
    var songMime = detectAudioMime(songBuffer);
    var songExt = mimeToExt(songMime);
    var refExt = mimeToExt(refMime);

    // Upload files with CORRECT MIME types
    var songPath = await uploadToGradio(SPACE, songBuffer, 'song.' + songExt, songMime);
    if (!songPath) { console.log('      ❌ Song upload failed'); return null; }
    console.log('      📤 Song uploaded:', songPath, '(' + songMime + ')');

    var refPath = await uploadToGradio(SPACE, refBuffer, 'reference.' + refExt, refMime);
    if (!refPath) { console.log('      ❌ Ref upload failed'); return null; }
    console.log('      📤 Reference uploaded:', refPath, '(' + refMime + ')');

    // Try /predict_1 (V1 singing voice conversion with F0 — best for singing)
    console.log('      🎶 Calling /predict_1 (singing VC with F0)...');
    var result1 = await callGradioPredict(SPACE, 'predict_1', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      50,           // diffusion_steps (50 = smooth quality)
      1.0,          // length_adjust
      0.7,          // inference_cfg_rate
      true,         // f0_condition — CRITICAL for singing
      true,         // auto_f0_adjust
      semitones,    // pitch_shift
    ]);

    if (result1) return result1;

    // Fallback: /predict (V2 speech model)
    console.log('      🔄 Falling back to /predict (V2 model)...');
    var result2 = await callGradioPredict(SPACE, 'predict', [
      { path: songPath, meta: { _type: 'gradio.FileData' } },
      { path: refPath, meta: { _type: 'gradio.FileData' } },
      50,           // diffusion_steps
      1.0,          // length_adjust
      0.0,          // intelligibility_cfg_rate
      0.7,          // similarity_cfg_rate
      0.9,          // top_p
      1.0,          // temperature
      1.0,          // repetition_penalty
      false,        // convert_style
      false,        // anonymization_only
    ]);

    return result2;
  } catch (e) {
    console.log('      ❌ Single-space exception:', e.message);
    return null;
  }
}

// ── Upload a buffer to Gradio's upload endpoint ──
// FIXED v12: HF auth headers + correct MIME type
async function uploadToGradio(spaceUrl, buffer, filename, mime) {
  try {
    var formData = new FormData();
    var blob = new Blob([buffer], { type: mime || 'audio/wav' });
    formData.append('files', blob, filename);

    var headers = getHFHeaders();

    var resp = await fetch(spaceUrl + '/gradio_api/upload', {
      method: 'POST',
      headers: headers,
      body: formData,
      signal: AbortSignal.timeout(30000),
    });

    if (!resp.ok) {
      var errText = '';
      try { errText = await resp.text(); } catch (_e) {}
      console.log('      ❌ Upload failed: HTTP ' + resp.status + ' — ' + errText.substring(0, 200));
      if (resp.status === 401 || resp.status === 403) {
        console.log('      🔑 HINT: This space requires HF_TOKEN. Add it to Vercel env vars.');
      }
      return null;
    }

    var paths = await resp.json();
    return Array.isArray(paths) ? paths[0] : null;
  } catch (e) {
    console.log('      ❌ Upload exception: ' + e.message);
    return null;
  }
}

// ── Call a Gradio predict endpoint and poll for results ──
// FIXED v12: HF auth headers + 5 minute timeout
async function callGradioPredict(spaceUrl, endpointName, dataArray) {
  try {
    var headers = getHFHeaders();
    headers['Content-Type'] = 'application/json';

    var callResp = await fetch(spaceUrl + '/gradio_api/call/' + endpointName, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ data: dataArray }),
      signal: AbortSignal.timeout(30000),
    });

    if (!callResp.ok) {
      var errText = '';
      try { errText = await callResp.text(); } catch (_e) {}
      console.log('      ❌ ' + endpointName + ' call failed: HTTP ' + callResp.status + ' — ' + errText.substring(0, 150));
      if (callResp.status === 401 || callResp.status === 403) {
        console.log('      🔑 HINT: Set HF_TOKEN in Vercel env vars for this space.');
      }
      return null;
    }

    var callData = await callResp.json();
    if (!callData.event_id) {
      console.log('      ❌ ' + endpointName + ': no event_id');
      return null;
    }

    console.log('      📋 Event: ' + callData.event_id);

    // Poll via SSE — 5 min timeout for free-tier GPU queues
    var pollHeaders = getHFHeaders();
    var resultResp = await fetch(
      spaceUrl + '/gradio_api/call/' + endpointName + '/' + callData.event_id,
      { headers: pollHeaders, signal: AbortSignal.timeout(300000) }
    );

    if (!resultResp.ok) {
      console.log('      ❌ Result fetch failed: HTTP ' + resultResp.status);
      return null;
    }

    var sseText = await resultResp.text();
    console.log('      📥 SSE response length: ' + sseText.length);

    // Parse SSE events
    var lines = sseText.split('\n');
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('event: error')) {
        var errLine = lines[i + 1];
        if (errLine && errLine.startsWith('data: ')) {
          console.log('      ❌ Seed-VC error: ' + errLine.substring(6, 300));
        }
        return null;
      }

      if (lines[i].startsWith('event: complete')) {
        var dataLine = lines[i + 1];
        if (dataLine && dataLine.startsWith('data: ')) {
          try {
            var data = JSON.parse(dataLine.substring(6));
            if (Array.isArray(data) && data.length >= 2) {
              var fullOutput = data[1];
              if (fullOutput && fullOutput.url) {
                console.log('      ✅ ' + endpointName + ' succeeded!');
                return fullOutput.url;
              }
              if (fullOutput && fullOutput.path) {
                var url = spaceUrl + '/gradio_api/file=' + fullOutput.path;
                console.log('      ✅ ' + endpointName + ' succeeded (path-based)!');
                return url;
              }
            }
            if (Array.isArray(data) && data.length >= 1) {
              var firstOutput = data[0];
              if (firstOutput && firstOutput.url) {
                console.log('      ✅ ' + endpointName + ' succeeded (first element)!');
                return firstOutput.url;
              }
              if (firstOutput && firstOutput.path) {
                var url2 = spaceUrl + '/gradio_api/file=' + firstOutput.path;
                console.log('      ✅ ' + endpointName + ' succeeded (first, path-based)!');
                return url2;
              }
            }
          } catch (parseErr) {
            console.log('      ⚠️ JSON parse error: ' + parseErr.message);
          }
        }
      }
    }

    console.log('      ❌ ' + endpointName + ': no valid output in SSE stream');
    return null;
  } catch (e) {
    console.log('      ❌ ' + endpointName + ' exception: ' + e.message);
    return null;
  }
}
