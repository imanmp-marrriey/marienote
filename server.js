const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

const IS_VERCEL = Boolean(process.env.VERCEL);
const SUPABASE_URL = (process.env.SUPABASE_URL || '')
  .trim()
  .replace(/\/rest\/v1\/?$/i, '')
  .replace(/\/$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY || '').trim();
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);
let lastSupabaseError = '';

const STORAGE_ROOT = IS_VERCEL ? '/tmp/marienote' : __dirname;
const DATA_DIR = path.join(STORAGE_ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'messages.json');
const UPLOADS_DIR = path.join(STORAGE_ROOT, 'uploads');

// Supabase REST helpers (zero extra dependencies, works with both legacy JWT keys and new sb_publishable_/sb_secret_ keys)
async function sbFetch(endpoint, options = {}) {
  const authHeaders = { apikey: SUPABASE_KEY };
  if (SUPABASE_KEY.startsWith('eyJ')) {
    authHeaders.Authorization = `Bearer ${SUPABASE_KEY}`;
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
    ...options,
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text();
    lastSupabaseError = `HTTP ${res.status}: ${errText}`;
    throw new Error(`Supabase ${res.status}: ${errText}`);
  }
  lastSupabaseError = '';
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function dbListMessages() {
  if (!USE_SUPABASE) return readMessages();
  try {
    const rows = await sbFetch('messages?select=data&order=created_at.desc');
    return Array.isArray(rows) ? rows.map((r) => r.data).filter(Boolean) : [];
  } catch (err) {
    console.error('Supabase dbListMessages failed, falling back to local seed:', err.message);
    return readMessages();
  }
}

async function dbGetMessage(id) {
  if (!USE_SUPABASE) {
    return readMessages().find((m) => m.id === id) || null;
  }
  try {
    const rows = await sbFetch(`messages?id=eq.${encodeURIComponent(id)}&select=data&limit=1`);
    if (rows && rows[0]) return rows[0].data;
  } catch (err) {
    console.error('Supabase dbGetMessage failed, falling back to local:', err.message);
  }
  return readMessages().find((m) => m.id === id) || null;
}

async function dbSaveMessage(msg) {
  if (!USE_SUPABASE) {
    const messages = readMessages();
    const idx = messages.findIndex((m) => m.id === msg.id);
    if (idx >= 0) messages[idx] = msg;
    else messages.unshift(msg);
    writeMessages(messages);
    return msg;
  }
  await sbFetch('messages', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({
      id: msg.id,
      created_at: msg.createdAt,
      data: msg,
    }),
  });
  return msg;
}

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Multer configuration for memory photo & optional full audio uploads
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const isAudio =
      (file.mimetype && file.mimetype.startsWith('audio/')) ||
      file.fieldname === 'audio' ||
      file.fieldname === 'voiceNote';
    const allowedImg = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
    const allowedAudio = ['.mp3', '.m4a', '.wav', '.ogg', '.aac', '.webm'];
    const safeExt = isAudio
      ? allowedAudio.includes(ext) ? ext : '.webm'
      : allowedImg.includes(ext) ? ext : '.jpg';
    const unique = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`;
    cb(null, unique);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB max (supports full audio files, voice notes & photos)
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'audio' || file.fieldname === 'voiceNote') {
      if (file.mimetype && (file.mimetype.startsWith('audio/') || file.mimetype === 'video/webm')) {
        return cb(null, true);
      }
      return cb(new Error('File audio harus berupa MP3, M4A, WAV, OGG, atau WEBM.'));
    }
    if (file.mimetype && file.mimetype.startsWith('image/')) {
      return cb(null, true);
    }
    cb(new Error('Hanya file gambar (JPG, PNG, WEBP, GIF) yang diperbolehkan.'));
  },
});

app.use(express.json());
app.use('/uploads', express.static(UPLOADS_DIR));
app.use(express.static(path.join(__dirname, 'public')));

// Only seed initial sample messages if Supabase is completely empty (non-blocking for single letter views)
let checkedSeed = false;
async function ensureSeedIfEmpty() {
  if (checkedSeed || !USE_SUPABASE) return;
  checkedSeed = true;
  try {
    const existing = await sbFetch('messages?select=id&limit=1');
    if (Array.isArray(existing) && existing.length > 0) return;
    await hydrateSeedSongs();
  } catch {
    checkedSeed = false;
  }
}

// Initial seed messages with rich multi-photo memories
const SEED_MESSAGES = [
  {
    id: 'msg-ava-01',
    recipient: 'ava',
    sender: '',
    message:
      'i still replay our long walks by the beach in my head sometimes... the wind, the orange sky, and how we stayed until the stars came out.',
    song: {
      title: 'Harvest Moon',
      artist: 'Neil Young',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1501959915551-4e8d30928317?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1473116763249-2faaef81ccda?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1519046904884-53103b34b206?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'classic',
    likes: 12,
    createdAt: '2026-12-01T14:20:00.000Z',
  },
  {
    id: 'msg-oliver-02',
    recipient: 'oliver',
    sender: '',
    message: 'u ever listen to that song i showed u? it feels like ur kind of vibe, late night city lights and loud laughs.',
    song: {
      title: 'Habits (Stay High)',
      artist: 'Tove Lo',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1519671482749-fd09be7ccebf?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'classic',
    likes: 9,
    createdAt: '2026-12-01T15:10:00.000Z',
  },
  {
    id: 'msg-sophia-03',
    recipient: 'sophia',
    sender: '',
    message: 'that movie we hated together still cracks me up... it was so bad it was good. let us do another midnight snack marathon soon!',
    song: {
      title: 'Happy',
      artist: 'Pharrell Williams',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1517604931442-7e0c8ed2963c?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1517604931442-7e0c8ed2963c?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1522869635100-9f4c5e86aa37?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'classic',
    likes: 15,
    createdAt: '2026-12-01T16:00:00.000Z',
  },
  {
    id: 'msg-nadia-04',
    recipient: 'Nadia',
    sender: 'Raka',
    message:
      'setiap kali hujan sore turun, lagu ini selalu bikin aku inget kopi dan obrolan kita waktu itu.\n\naku masih ingat gimana kita duduk berjam-jam di sudut kafe kecil itu, bahas hal-hal random dari masa kecil sampai rencana lima tahun ke depan. kalau hari ini kamu lagi capek atau ngerasa dunia terlalu berisik, semoga lagu ini bisa sedikit nenangin pikiranmu ya. terima kasih sudah pernah jadi rumah yang paling nyaman buat cerita.',
    song: {
      title: 'Monokrom',
      artist: 'Tulus',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1511920170033-f8396924c348?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1442512595331-e89e73853f31?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1515694346937-94d85e41e6f0?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'cream',
    likes: 24,
    createdAt: '2026-12-01T17:30:00.000Z',
  },
  {
    id: 'msg-leah-05',
    recipient: 'Leah',
    sender: '',
    message: 'u always told me to never give up... i hear ur voice every time i feel like quitting.',
    song: {
      title: 'Fix You',
      artist: 'Coldplay',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1470252649378-9c29740c9fa8?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1470252649378-9c29740c9fa8?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1469474968028-56623f02e42e?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1500534314209-a25ddb2bd429?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'classic',
    likes: 19,
    createdAt: '2026-12-01T18:15:00.000Z',
  },
  {
    id: 'msg-milan-06',
    recipient: 'Milan',
    sender: '',
    message: "if there's ever a day when u feel alone, just remember u once changed my world...",
    song: {
      title: 'Yellow',
      artist: 'Coldplay',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1476514525535-07fb3b4ae5f1?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1502920917128-1aa500764cbd?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'classic',
    likes: 31,
    createdAt: '2026-12-01T19:05:00.000Z',
  },
  {
    id: 'msg-dimas-07',
    recipient: 'Dimas',
    sender: 'Marie',
    message:
      'terima kasih sudah selalu ada di hari-hari terberatku. dengerin lagu ini kalau lagi capek ya.\n\nkita udah lewatin banyak perjalanan bareng — dari jalan kaki kehujanan, ketawa nggak jelas tengah malam, sampai diam-diam saling menguatkan tanpa banyak kata. semoga foto-foto ini selalu ngingetin kamu kalau kamu nggak pernah sendirian.',
    song: {
      title: 'Evaluasi',
      artist: 'Hindia',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1519681393784-d120267933ba?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'sky',
    likes: 27,
    createdAt: '2026-12-01T20:40:00.000Z',
  },
  {
    id: 'msg-tina-08',
    recipient: 'tina',
    sender: '',
    message: 'every time i see someone smiling at the little things, i remember ur laugh.',
    song: {
      title: 'Lover',
      artist: 'Taylor Swift',
      artwork: '',
      previewUrl: '',
      externalUrl: '',
    },
    photoUrl: 'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=800&q=80',
    photos: [
      'https://images.unsplash.com/photo-1518199266791-5375a83190b7?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1516589178581-6cd7833ae3b2?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1474552226712-ac0f0961a954?auto=format&fit=crop&w=800&q=80',
    ],
    theme: 'blush',
    likes: 18,
    createdAt: '2026-12-02T01:00:00.000Z',
  },
];

function readMessages() {
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(SEED_MESSAGES, null, 2), 'utf8');
    return [...SEED_MESSAGES];
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Error reading messages.json:', err);
    return [];
  }
}

function writeMessages(messages) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(messages, null, 2), 'utf8');
}

// Helper to query iTunes Search API (for clean album art & fallback metadata)
async function searchItunes(query, limit = 5) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`iTunes API responded with ${res.status}`);
  const data = await res.json();
  return (data.results || [])
    .filter((item) => item.trackName && item.artistName)
    .map((item) => ({
      id: String(item.trackId),
      title: item.trackName,
      artist: item.artistName,
      album: item.collectionName || '',
      artwork: (item.artworkUrl100 || '').replace('100x100bb', '400x400bb'),
      previewUrl: item.previewUrl || '',
      externalUrl: item.trackViewUrl || '',
    }));
}

function parseDurationToSeconds(text) {
  if (!text) return 0;
  const parts = String(text)
    .trim()
    .split(':')
    .map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

// Helper to search full-length songs via YouTube InnerTube JSON API
async function searchFullSongs(query, limit = 10) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20240501.00.00',
        },
      },
      query,
    }),
  });
  if (!res.ok) throw new Error(`YouTube search responded with ${res.status}`);
  const data = await res.json();

  const sections =
    data.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents ||
    [];
  const songs = [];

  for (const section of sections) {
    const list = section.itemSectionRenderer?.contents || [];
    for (const entry of list) {
      const v = entry.videoRenderer;
      if (!v || !v.videoId || !v.lengthText?.simpleText) continue;
      const duration = v.lengthText.simpleText;
      const seconds = parseDurationToSeconds(duration);
      if (seconds < 30 || seconds > 900) continue; // 30s to 15m songs

      const title =
        v.title?.runs?.map((r) => r.text).join('') || v.title?.simpleText || 'Untitled';
      const artist =
        v.ownerText?.runs?.map((r) => r.text).join('') ||
        v.longBylineText?.runs?.[0]?.text ||
        'YouTube Music';
      const thumbs = v.thumbnail?.thumbnails || [];
      const artwork =
        thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

      songs.push({
        id: v.videoId,
        youtubeId: v.videoId,
        title,
        artist,
        artwork,
        duration,
        durationSeconds: seconds,
        externalUrl: `https://www.youtube.com/watch?v=${v.videoId}`,
      });

      if (songs.length >= limit) return songs;
    }
  }
  return songs;
}

// Hydrate seed messages with real artwork & FULL-LENGTH YouTube track on startup
async function hydrateSeedSongs() {
  let messages = await dbListMessages();
  let seededFresh = false;
  if (USE_SUPABASE && !lastSupabaseError && messages.length === 0) {
    messages = [...SEED_MESSAGES];
    seededFresh = true;
  }
  let updated = false;
  for (const msg of messages) {
    if (!msg.song) continue;
    const query = `${msg.song.title} ${msg.song.artist}`;

    if (!msg.song.artwork) {
      try {
        const itunes = await searchItunes(query, 1);
        if (itunes.length > 0) {
          msg.song.artwork = itunes[0].artwork || msg.song.artwork;
          msg.song.previewUrl = itunes[0].previewUrl || msg.song.previewUrl;
          updated = true;
        }
      } catch {
        // ignore
      }
    }

    if (!msg.song.youtubeId) {
      try {
        const ytResults = await searchFullSongs(`${query} audio`, 1);
        if (ytResults.length > 0) {
          msg.song.youtubeId = ytResults[0].youtubeId;
          msg.song.durationSeconds = ytResults[0].durationSeconds;
          msg.song.artwork = msg.song.artwork || ytResults[0].artwork;
          msg.song.externalUrl = ytResults[0].externalUrl;
          updated = true;
        }
      } catch {
        // ignore
      }
    }
    if (USE_SUPABASE && !lastSupabaseError && (updated || seededFresh)) {
      await dbSaveMessage(msg).catch(() => {});
    }
  }
  if (!USE_SUPABASE && updated) {
    writeMessages(messages);
  }
}

// Health check endpoint (non-sensitive status)
app.get('/api/health', async (_req, res) => {
  await dbListMessages();
  res.json({
    ok: true,
    storage: USE_SUPABASE ? 'supabase' : 'local',
    supabaseConnected: USE_SUPABASE && !lastSupabaseError,
    supabaseError: lastSupabaseError || null,
  });
});

// --- API ROUTES ---

// Search full-length songs via YouTube (full song duration, no 30s limit)
app.get('/api/songs', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ songs: [] });
  try {
    const songs = await searchFullSongs(q, 10);
    res.json({ songs });
  } catch (err) {
    console.error('Full song search error:', err);
    try {
      const fallback = await searchItunes(q, 10);
      res.json({ songs: fallback });
    } catch {
      res.status(502).json({ error: 'Gagal mencari lagu. Periksa koneksi internet.' });
    }
  }
});

// Fallback endpoint: finds alternative full-length YouTube lyric/audio tracks + iTunes preview if a video blocks embed
app.get('/api/song-fallback', async (req, res) => {
  const q = (req.query.q || '').trim();
  const exclude = (req.query.exclude || '').trim();
  if (!q) return res.json({ youtubeIds: [], previewUrl: '' });

  const cleanQ = q.replace(/\(official.*?\)|\[official.*?\]|official music video|official video/gi, '').trim();
  let youtubeIds = [];
  let previewUrl = '';

  try {
    const ytResults = await searchFullSongs(`${cleanQ} lyrics audio`, 6);
    youtubeIds = ytResults
      .map((s) => s.youtubeId)
      .filter((id) => id && id !== exclude);
  } catch {
    // ignore
  }

  try {
    const itunes = await searchItunes(cleanQ, 1);
    if (itunes[0]?.previewUrl) previewUrl = itunes[0].previewUrl;
  } catch {
    // ignore
  }

  res.json({ youtubeIds, previewUrl });
});

// List/search messages (lightweight payload so Home & Browse load super fast)
app.get('/api/messages', async (req, res) => {
  try {
    if (IS_VERCEL) await ensureSeedIfEmpty();
    const q = (req.query.q || '').trim().toLowerCase();
    // Strictly hide private letters from public Home marquee & Browse search
    let messages = (await dbListMessages()).filter((m) => !m.isPrivate);

    if (q) {
      messages = messages.filter(
        (m) =>
          (m.recipient || '').toLowerCase().includes(q) ||
          (m.sender || '').toLowerCase().includes(q) ||
          (m.occasion || '').toLowerCase().includes(q) ||
          (m.message || '').toLowerCase().includes(q) ||
          (m.song?.title || '').toLowerCase().includes(q) ||
          (m.song?.artist || '').toLowerCase().includes(q)
      );
    }

    messages.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Strip heavy base64 audio/voice & extra base64 photos from list response (kept full on /api/messages/:id)
    const lightweight = messages.slice(0, 40).map((m) => {
      const photosArr = Array.isArray(m.photos) ? m.photos : m.photoUrl ? [m.photoUrl] : [];
      const firstPhoto = photosArr[0] || '';
      return {
        id: m.id,
        recipient: m.recipient,
        sender: m.sender,
        occasion: m.occasion,
        unlockAt: m.unlockAt,
        message: (m.message || '').slice(0, 260),
        song: {
          title: m.song?.title || '',
          artist: m.song?.artist || '',
          artwork: m.song?.artwork || '',
        },
        photoUrl: firstPhoto.startsWith('data:') && firstPhoto.length > 200000 ? '' : firstPhoto,
        photosCount: photosArr.length,
        hasVoiceNote: Boolean(m.voiceNoteUrl),
        theme: m.theme,
        likes: m.likes || 0,
        createdAt: m.createdAt,
      };
    });

    res.json({ messages: lightweight });
  } catch (err) {
    console.error('List messages error:', err);
    res.status(500).json({ error: 'Gagal memuat daftar surat.' });
  }
});

// Get single message by ID (protects passcode-locked private letters)
app.get('/api/messages/:id', async (req, res) => {
  try {
    const found = await dbGetMessage(req.params.id);
    if (!found) return res.status(404).json({ error: 'Pesan tidak ditemukan.' });

    if (found.passcode) {
      const provided = String(req.query.passcode || '').trim();
      if (provided.toLowerCase() !== String(found.passcode).trim().toLowerCase()) {
        return res.json({
          requiresPasscode: true,
          message: {
            id: found.id,
            recipient: found.recipient,
            occasion: found.occasion || '',
            isPrivate: true,
          },
        });
      }
    }

    const { passcode: _hidden, ...safeMsg } = found;
    res.json({ requiresPasscode: false, message: safeMsg });
  } catch (err) {
    console.error('Get message error:', err);
    res.status(500).json({ error: 'Gagal memuat surat.' });
  }
});

// Verify passcode for a private letter
app.post('/api/messages/:id/unlock', async (req, res) => {
  try {
    const found = await dbGetMessage(req.params.id);
    if (!found) return res.status(404).json({ error: 'Pesan tidak ditemukan.' });

    const provided = String(req.body?.passcode || '').trim();
    if (
      found.passcode &&
      provided.toLowerCase() !== String(found.passcode).trim().toLowerCase()
    ) {
      return res.status(403).json({ error: 'Kode rahasia salah. Coba lagi.' });
    }

    const { passcode: _hidden, ...safeMsg } = found;
    res.json({ message: safeMsg });
  } catch (err) {
    console.error('Unlock message error:', err);
    res.status(500).json({ error: 'Gagal membuka surat.' });
  }
});

// Create a new song message (supports up to 6 memory photos, optional full audio, voice note, & countdown lock)
app.post(
  '/api/messages',
  upload.fields([
    { name: 'photos', maxCount: 6 },
    { name: 'audio', maxCount: 1 },
    { name: 'voiceNote', maxCount: 1 },
  ]),
  async (req, res) => {
    const recipient = (req.body.recipient || '').trim();
    const message = (req.body.message || '').trim();
    const sender = (req.body.sender || '').trim();
    const occasion = (req.body.occasion || '').trim().slice(0, 32);
    const unlockAtRaw = (req.body.unlockAt || '').trim();
    const isPrivate = req.body.isPrivate === 'true' || req.body.isPrivate === '1';
    const passcode = isPrivate ? (req.body.passcode || '').trim().slice(0, 40) : '';
    const songTitle = (req.body.songTitle || '').trim();
    const songArtist = (req.body.songArtist || '').trim();
    const songArtwork = (req.body.songArtwork || '').trim();
    const songYoutubeId = (req.body.songYoutubeId || '').trim();
    const songDurationSeconds = Number(req.body.songDurationSeconds) || 0;
    const songPreviewUrl = (req.body.songPreviewUrl || '').trim();
    const songExternalUrl = (req.body.songExternalUrl || '').trim();
    const theme = ['classic', 'cream', 'blush', 'sky', 'sage'].includes(req.body.theme)
      ? req.body.theme
      : 'classic';

    const photoFiles = req.files?.photos || [];
    const audioFile = req.files?.audio?.[0] || null;
    const voiceFile = req.files?.voiceNote?.[0] || null;

    function fileToUrl(f) {
      if (!f) return '';
      if (IS_VERCEL) {
        try {
          const buf = fs.readFileSync(f.path);
          const mime = f.mimetype || 'application/octet-stream';
          return `data:${mime};base64,${buf.toString('base64')}`;
        } catch {
          return `/uploads/${f.filename}`;
        }
      }
      return `/uploads/${f.filename}`;
    }

    const audioUrl = fileToUrl(audioFile);
    const voiceNoteUrl = fileToUrl(voiceFile);

    let unlockAt = '';
    if (unlockAtRaw) {
      const parsedDate = new Date(unlockAtRaw);
      if (!Number.isNaN(parsedDate.getTime())) {
        unlockAt = parsedDate.toISOString();
      }
    }

    if (!recipient || !message || (!songTitle && !audioFile)) {
      return res.status(400).json({
        error: 'Nama penerima, pesan, dan lagu wajib diisi.',
      });
    }

    const id = crypto.randomBytes(4).toString('hex');
    const uploadedPhotos = photoFiles.map(fileToUrl).filter(Boolean);
    const photoUrl = uploadedPhotos[0] || '';

    const finalTitle =
      songTitle || (audioFile ? path.parse(audioFile.originalname).name : 'Lagu Khusus');

    const newMessage = {
      id,
      recipient: recipient.slice(0, 60),
      sender: sender.slice(0, 40),
      occasion,
      unlockAt,
      isPrivate,
      passcode,
      message: message.slice(0, 5000),
      song: {
        title: finalTitle.slice(0, 120),
        artist: (songArtist || (audioFile ? 'Audio Unggahan' : 'Unknown Artist')).slice(0, 100),
        artwork: songArtwork,
        youtubeId: songYoutubeId,
        durationSeconds: songDurationSeconds,
        audioUrl,
        previewUrl: songPreviewUrl,
        externalUrl: songExternalUrl,
      },
      photoUrl,
      photos: uploadedPhotos,
      voiceNoteUrl,
      theme,
      likes: 0,
      createdAt: new Date().toISOString(),
    };

    try {
      await dbSaveMessage(newMessage);
      res.status(201).json({
        message: newMessage,
        sharePath: `/s/${id}`,
      });
    } catch (err) {
      console.error('Save message error:', err);
      res.status(500).json({ error: 'Gagal menyimpan surat ke database.' });
    }
  }
);

// Like / heart a message
app.post('/api/messages/:id/like', async (req, res) => {
  try {
    const found = await dbGetMessage(req.params.id);
    if (!found) return res.status(404).json({ error: 'Pesan tidak ditemukan.' });
    found.likes = (found.likes || 0) + 1;
    await dbSaveMessage(found);
    res.json({ likes: found.likes });
  } catch (err) {
    console.error('Like error:', err);
    res.status(500).json({ error: 'Gagal menyimpan like.' });
  }
});

// Multer & general error handler
app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: 'Ukuran foto maksimal 5MB.' });
  }
  if (err) {
    return res.status(400).json({ error: err.message || 'Terjadi kesalahan.' });
  }
});

// Image proxy for clean Canvas export (Save to Gallery without CORS taint)
app.get('/api/proxy-image', async (req, res) => {
  const target = (req.query.url || '').trim();
  if (!target || !/^https?:\/\//i.test(target)) {
    return res.status(400).end();
  }
  try {
    const imgRes = await fetch(target);
    if (!imgRes.ok) return res.status(502).end();
    const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return res.status(400).end();
    const buf = Buffer.from(await imgRes.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch {
    res.status(502).end();
  }
});

// SPA fallback for client-side routes (/s/:id, /submit, /browse)
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`MarieNote server running at http://localhost:${PORT}`);
    hydrateSeedSongs();
  });
}

module.exports = app;
