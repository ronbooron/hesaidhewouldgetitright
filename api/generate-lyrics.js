// api/generate-lyrics.js — Generate song lyrics from 4 words
// v13 FIX: Fallback lyrics now PROMINENTLY feature the user's actual words
//          The user's exact words appear in every chorus (the core of the song)
//          Multiple varied templates so songs don't all sound the same
// Uses process.env.KIE_API_KEY (set in Vercel dashboard)

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { words, style = 'Pop' } = req.body;
    if (!words) return res.status(400).json({ error: 'Words required' });

    console.log('📝 Lyrics from:', words, '| Style:', style);

    const KIE_API_KEY = process.env.KIE_API_KEY;

    // Try Kie.ai lyrics API first
    if (KIE_API_KEY) {
      try {
        const result = await generateWithKie(words, style, KIE_API_KEY);
        if (result && result.lyrics && result.lyrics.trim().length > 50) {
          console.log('✅ Kie lyrics generated!');
          return res.status(200).json(result);
        }
        console.log('⚠️ Kie lyrics too short or empty, using fallback');
      } catch (e) { console.log('⚠️ Kie lyrics failed:', e.message); }
    }

    // Creative fallback — prominently features user's actual words
    const { title, lyrics } = generateCreativeLyrics(words, style);
    console.log('✅ Fallback lyrics generated:', title);
    console.log('   User words featured:', words);
    return res.status(200).json({ success: true, lyrics, title });
  } catch (error) {
    console.error('❌ Lyrics error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

async function generateWithKie(words, style, apiKey) {
  const prompt = `Write an original ${style} song where the lyrics are directly inspired by and prominently feature these exact words: "${words}".

CRITICAL REQUIREMENTS:
- The words "${words}" must appear EXACTLY as spoken in the chorus — this is the hook
- Build the entire song theme around what these words mean or evoke
- Verse 1 should set up the story leading to these words
- The chorus MUST include "${words}" as the central lyric
- Verse 2 builds on the emotional meaning
- Bridge adds a twist or deeper layer
- Final chorus should be powerful and memorable

Create a complete song with [Verse 1], [Pre-Chorus], [Chorus], [Verse 2], [Bridge], [Final Chorus] markers.`;

  const r = await fetch('https://api.kie.ai/api/v1/lyrics', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, callBackUrl: 'https://httpbin.org/post' }),
  });
  const result = await r.json();
  if (!r.ok || result.code !== 200) throw new Error(result.msg || 'Kie lyrics error');

  const taskId = result.data?.taskId;
  if (!taskId) return null;

  // Poll for lyrics (up to 60 seconds)
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const sr = await fetch(`https://api.kie.ai/api/v1/lyrics/record-info?taskId=${taskId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const s = await sr.json();
    if (s.code === 200 && s.data) {
      const st = s.data.status;
      if (st === 'SUCCESS' || st === 'TEXT_SUCCESS') {
        const lyrics = s.data.response?.text || s.data.response?.lyrics || s.data.text || s.data.lyrics;
        const title = s.data.response?.title || s.data.title || generateTitle(words);
        if (lyrics) {
          console.log('✅ Kie lyrics received');
          return { success: true, lyrics, title };
        }
      }
      if (st === 'GENERATE_AUDIO_FAILED' || st === 'CREATE_TASK_FAILED') {
        throw new Error('Kie lyrics generation failed: ' + st);
      }
    }
  }
  return null;
}

// ══════════════════════════════════════════════════
// v13 FIX: Completely rewritten fallback lyrics
// User's exact 4 words are the HOOK of every chorus
// Multiple templates so songs don't all sound identical
// ══════════════════════════════════════════════════

function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : ''; }

function generateTitle(words) {
  const wl = words.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  if (wl.length >= 2) {
    const templates = [
      `${cap(wl[0])} ${cap(wl[1])}`,
      `The ${cap(wl[0])} Song`,
      `${cap(wl[wl.length - 1])} Tonight`,
      `Chasing ${cap(wl[0])}`,
      `${cap(wl[0])} & ${cap(wl[wl.length - 1])}`,
    ];
    return templates[Math.floor(Math.random() * templates.length)];
  }
  return cap(words.split(/\s+/)[0] || 'My') + ' Song';
}

function generateCreativeLyrics(userWords, style) {
  const words = userWords.trim();
  const title = generateTitle(words);
  
  // Pick a random template so every song isn't identical
  const templateIndex = Math.floor(Math.random() * 3);
  let lyrics;

  if (templateIndex === 0) {
    lyrics = `[Verse 1]
I've been searching for the right words to say
Something real that won't just fade away
Then it hit me like a melody
${words} — that's what set me free

[Pre-Chorus]
Every time I close my eyes I hear it
A voice inside that says don't fear it

[Chorus]
${words}
That's the sound of everything I feel
${words}
This is more than words, this love is real
Singing out loud, letting the world know
${words} — I won't let you go

[Verse 2]
Used to hide behind a quiet smile
Kept my dreams locked up for a while
But something changed when I found my voice
${words} — now I've made my choice

[Pre-Chorus]
Every time I close my eyes I hear it
A voice inside that says don't fear it

[Chorus]
${words}
That's the sound of everything I feel
${words}
This is more than words, this love is real
Singing out loud, letting the world know
${words} — I won't let you go

[Bridge]
When the spotlight hits and the crowd goes still
I'll stand up tall on that stage and I will
Sing these words like they're all I've got
Give it everything, give my best shot

[Final Chorus]
${words}
That's the anthem playing in my heart
${words}
Knew it from the very start
Singing out loud, letting the world know
${words} — watch me steal the show`;
  } else if (templateIndex === 1) {
    lyrics = `[Verse 1]
Late at night with the stars above
Thinking about what I'm dreaming of
Four little words that changed my fate
${words} — and it feels so great

[Pre-Chorus]
Can you hear it, can you feel the beat?
My heart is racing, won't accept defeat

[Chorus]
Oh-oh-oh, ${words}
Screaming from the rooftops, let 'em hear
Oh-oh-oh, ${words}
This is my moment, this is my year
No more waiting, I'm taking the stage
${words} — I'm turning the page

[Verse 2]
Woke up different, woke up strong
Knew exactly where I belong
With a microphone and a dream so bright
${words} — I was born for this light

[Pre-Chorus]
Can you hear it, can you feel the beat?
My heart is racing, won't accept defeat

[Chorus]
Oh-oh-oh, ${words}
Screaming from the rooftops, let 'em hear
Oh-oh-oh, ${words}
This is my moment, this is my year
No more waiting, I'm taking the stage
${words} — I'm turning the page

[Bridge]
They said I couldn't, said I won't
But here I am and I still don't
Care what they think, I know my truth
${words} — that's all the proof

[Final Chorus]
Oh-oh-oh, ${words}
The whole world's gonna know my name
Oh-oh-oh, ${words}
Nothing's ever gonna be the same
I found my voice, I found my way
${words} — I'm here to stay`;
  } else {
    lyrics = `[Verse 1]
Picture this: a stage, a dream
Brighter than it's ever been
I open my mouth and out comes gold
${words} — a story to be told

[Pre-Chorus]
Feel the rhythm, feel the fire
Every note takes me higher

[Chorus]
${words}, yeah
That's the magic in my soul
${words}, hey
Music making me feel whole
I'm alive, I'm on fire tonight
${words} — everything feels right

[Verse 2]
Started small in my bedroom mirror
Singing soft so no one would hear
But now I'm ready, now I'm free
${words} — the whole world's gonna see

[Pre-Chorus]
Feel the rhythm, feel the fire
Every note takes me higher

[Chorus]
${words}, yeah
That's the magic in my soul
${words}, hey
Music making me feel whole
I'm alive, I'm on fire tonight
${words} — everything feels right

[Bridge]
Take my hand, let's chase the stars
Doesn't matter who we are
When the music plays we come alive
${words} — this is how we thrive

[Final Chorus]
${words}, yeah
That's the magic running through my veins
${words}, hey
Dancing in the spotlight, no more chains
I'm alive, I'm a supernova tonight
${words} — shining oh so bright`;
  }

  return { title, lyrics };
}
