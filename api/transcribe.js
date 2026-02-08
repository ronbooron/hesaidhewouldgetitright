// api/transcribe.js — Transcribe audio with Replicate Whisper
// v14 FIX: Uses the already-uploaded Replicate file URL (not base64 data URL)
//          The upload-audio step already gives us a hosted URL — use it!
//          Adds fallback chain: incredibly-fast-whisper → openai/whisper
// Uses process.env.REPLICATE_API_TOKEN (set in Vercel dashboard)

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  if (!REPLICATE_API_TOKEN) {
    return res.status(500).json({ error: 'REPLICATE_API_TOKEN not configured in Vercel environment variables' });
  }

  try {
    const { audioUrl, audioBase64 } = req.body;
    if (!audioUrl && !audioBase64) return res.status(400).json({ error: 'audioUrl or audioBase64 required' });

    // ══════════════════════════════════════════════════════════════
    // v14 FIX: PREFER the hosted URL from upload-audio step
    // Replicate Whisper models work best with hosted URLs,
    // NOT with giant base64 data URIs
    // ══════════════════════════════════════════════════════════════
    let audioInput;
    if (audioUrl && !audioUrl.startsWith('data:')) {
      // Best case: we have a real hosted URL (from Replicate Files API)
      audioInput = audioUrl;
      console.log('🎧 Transcribing with hosted URL:', audioUrl.substring(0, 80) + '...');
    } else if (audioUrl && audioUrl.startsWith('data:')) {
      // Data URL fallback
      audioInput = audioUrl;
      console.log('🎧 Transcribing with data URL (' + Math.round(audioUrl.length / 1024) + ' KB)');
    } else if (audioBase64) {
      // Last resort: raw base64 → convert to data URL
      const cleanBase64 = audioBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
      audioInput = `data:audio/webm;base64,${cleanBase64}`;
      console.log('🎧 Transcribing with base64 (' + Math.round(cleanBase64.length / 1024) + ' KB)');
    }

    if (!audioInput) {
      return res.status(400).json({ error: 'No valid audio input' });
    }

    let text = null;

    // ── Attempt 1: incredibly-fast-whisper ──
    try {
      text = await runWhisper(
        'https://api.replicate.com/v1/models/vaibhavs10/incredibly-fast-whisper/predictions',
        { audio: audioInput, task: 'transcribe', language: 'english', batch_size: 64 },
        REPLICATE_API_TOKEN,
        'incredibly-fast-whisper'
      );
    } catch (e) {
      console.warn('⚠️ incredibly-fast-whisper failed:', e.message);
    }

    // ── Attempt 2: openai/whisper ──
    if (!text) {
      try {
        text = await runWhisper(
          'https://api.replicate.com/v1/models/openai/whisper/predictions',
          { audio: audioInput, model: 'large-v3', language: 'en', translate: false },
          REPLICATE_API_TOKEN,
          'openai/whisper'
        );
      } catch (e) {
        console.warn('⚠️ openai/whisper failed:', e.message);
      }
    }

    if (!text) throw new Error('All transcription models failed. Check REPLICATE_API_TOKEN and audio format.');

    console.log('✅ Transcribed:', text);
    return res.status(200).json({ success: true, text, words: text, transcription: text });
  } catch (error) {
    console.error('❌ Transcribe error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

module.exports.config = { api: { bodyParser: { sizeLimit: '25mb' } } };

async function runWhisper(endpoint, input, apiToken, modelName) {
  console.log('   🔄 Trying ' + modelName + '...');
  console.log('   Audio input type:', typeof input.audio === 'string' ? (input.audio.startsWith('http') ? 'URL' : 'data URI') : 'unknown');

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
      Prefer: 'wait=60',
    },
    body: JSON.stringify({ input }),
  });

  if (!response.ok) {
    const errText = await response.text();
    console.error('   ❌ ' + modelName + ' HTTP', response.status, errText.slice(0, 300));
    throw new Error(modelName + ' error: HTTP ' + response.status + ' — ' + errText.slice(0, 100));
  }

  const prediction = await response.json();
  console.log('   📋 ' + modelName + ' status:', prediction.status, 'id:', prediction.id);

  // Sync mode
  if (prediction.status === 'succeeded' && prediction.output) {
    const text = extractText(prediction.output);
    if (text) {
      console.log('   ✅ ' + modelName + ' (sync):', text.substring(0, 80));
      return text;
    }
  }

  // Poll mode
  if (prediction.id && prediction.status !== 'failed') {
    console.log('   ⏳ Polling ' + modelName + '...');
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const sr = await fetch('https://api.replicate.com/v1/predictions/' + prediction.id, {
        headers: { Authorization: 'Bearer ' + apiToken },
      });
      if (!sr.ok) continue;
      const s = await sr.json();
      console.log('   📋 Poll ' + (i + 1) + ':', s.status);
      if (s.status === 'succeeded') {
        const text = extractText(s.output);
        if (text) {
          console.log('   ✅ ' + modelName + ' (polled):', text.substring(0, 80));
          return text;
        }
      }
      if (s.status === 'failed' || s.status === 'canceled') {
        throw new Error(s.error || modelName + ' failed: ' + JSON.stringify(s.logs || '').slice(0, 200));
      }
    }
  }

  if (prediction.status === 'failed') {
    throw new Error(prediction.error || modelName + ' prediction failed');
  }

  throw new Error(modelName + ' timed out after 60s');
}

function extractText(output) {
  if (typeof output === 'string') return output.trim();
  if (output?.text) return output.text.trim();
  if (output?.transcription) return output.transcription.trim();
  if (Array.isArray(output)) {
    const text = output.map(s => (typeof s === 'string' ? s : s.text || '')).join(' ').trim();
    return text || null;
  }
  if (output && typeof output === 'object') {
    if (output.segments && Array.isArray(output.segments)) {
      return output.segments.map(s => s.text || '').join(' ').trim();
    }
  }
  return String(output).trim() || null;
}
