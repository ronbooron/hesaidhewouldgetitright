// api/separate-stems.js — Separate vocals from instrumentals using Demucs on Replicate
// v13 FIX: Properly returns ALL non-vocal stem URLs so frontend can mix them
//          Instead of using the original song as instrumental (which has AI vocals bleeding through),
//          we return the individual stems (drums, bass, other) for proper mixing
//
// ardianfe/demucs-prod output: { drums: "url", bass: "url", vocals: "url", other: "url" }
//
// Uses process.env.REPLICATE_API_TOKEN
// Returns: { vocalsUrl, instrumentalUrl, stemUrls: { drums, bass, other } }

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  if (!REPLICATE_API_TOKEN) {
    return res.status(500).json({ error: 'REPLICATE_API_TOKEN not configured' });
  }

  try {
    var audioUrl = req.body.audioUrl;
    if (!audioUrl) return res.status(400).json({ error: 'audioUrl required' });

    console.log('🎵 Separating stems via Demucs (v13 — proper instrumental)...');
    console.log('   Audio:', audioUrl.substring(0, 80));

    // Use ardianfe/demucs-prod (actively maintained)
    var r = await fetch('https://api.replicate.com/v1/models/ardianfe/demucs-prod/predictions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + REPLICATE_API_TOKEN,
        'Content-Type': 'application/json',
        Prefer: 'wait=60',
      },
      body: JSON.stringify({
        input: {
          audio: audioUrl,
        },
      }),
    });

    if (!r.ok) {
      var errText = await r.text();
      console.log('   ❌ Demucs HTTP error:', r.status, errText.substring(0, 200));
      throw new Error('Demucs error: ' + r.status);
    }

    var pred = await r.json();
    console.log('   Prediction status:', pred.status, '| ID:', pred.id);

    // Poll if not done yet
    if (pred.status !== 'succeeded' && pred.id) {
      for (var i = 0; i < 60; i++) {
        await new Promise(function(resolve) { setTimeout(resolve, 3000); });
        var sr = await fetch('https://api.replicate.com/v1/predictions/' + pred.id, {
          headers: { Authorization: 'Bearer ' + REPLICATE_API_TOKEN },
        });
        pred = await sr.json();
        console.log('   Poll ' + (i + 1) + ': status=' + pred.status);
        if (pred.status === 'succeeded') break;
        if (pred.status === 'failed') throw new Error(pred.error || 'Stem separation failed');
      }
    }

    if (pred.status !== 'succeeded' || !pred.output) {
      throw new Error('Stem separation timed out or failed');
    }

    console.log('   Raw output:', JSON.stringify(pred.output).substring(0, 500));

    var vocalsUrl = null;
    var instrumentalUrl = null;
    var stemUrls = null;

    if (typeof pred.output === 'object' && !Array.isArray(pred.output)) {
      vocalsUrl = pred.output.vocals;

      // ══════════════════════════════════════════════════════════════
      // v13 FIX: Handle instrumental properly
      // 
      // If Demucs returns a combined "no_vocals"/"accompaniment" track → use it
      // If Demucs returns 4 stems (drums, bass, vocals, other) →
      //   Return ALL stem URLs so the frontend can download and mix them
      //   into a clean instrumental WITHOUT the original AI vocals
      // ══════════════════════════════════════════════════════════════
      instrumentalUrl = pred.output.no_vocals || pred.output.accompaniment || null;

      if (!instrumentalUrl && (pred.output.drums || pred.output.bass || pred.output.other)) {
        // 4-stem mode: return individual stems for frontend mixing
        stemUrls = {
          drums: pred.output.drums || null,
          bass: pred.output.bass || null,
          other: pred.output.other || null,
        };
        console.log('   ℹ️ 4-stem mode — returning individual stem URLs for clean mixing');
        
        // Use the first available non-vocal stem as a fallback instrumentalUrl
        // The frontend's mixAudioTracks will handle combining all stems
        instrumentalUrl = pred.output.other || pred.output.drums || pred.output.bass || audioUrl;
      }
    } else if (typeof pred.output === 'string') {
      vocalsUrl = pred.output;
      instrumentalUrl = audioUrl;
    }

    if (!vocalsUrl) {
      console.log('   ⚠️ Unexpected output format:', JSON.stringify(pred.output).substring(0, 200));
      throw new Error('Could not extract vocal track from Demucs output');
    }

    console.log('✅ Stems separated!');
    console.log('   Vocals:', vocalsUrl.substring(0, 80));
    console.log('   Instrumental:', (instrumentalUrl || 'N/A').substring(0, 80));
    if (stemUrls) {
      console.log('   Drums:', (stemUrls.drums || 'N/A').substring(0, 60));
      console.log('   Bass:', (stemUrls.bass || 'N/A').substring(0, 60));
      console.log('   Other:', (stemUrls.other || 'N/A').substring(0, 60));
    }

    return res.status(200).json({
      success: true,
      vocalsUrl: vocalsUrl,
      instrumentalUrl: instrumentalUrl || audioUrl,
      stemUrls: stemUrls || null,  // v13: individual stems for clean mixing
    });
  } catch (error) {
    console.error('❌ Stems error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};
