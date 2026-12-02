const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;

const IS_VERCEL = Boolean(process.env.VERCEL);
const SUPABASE_URL = (process.env.SUPABASE_URL || '')
  .trim()
  .replace(/\/rest\/v1\/?$/i, '')
  .replace(/\/$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY || '').trim();
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);
const SPOTIFY_CLIENT_ID = (process.env.SPOTIFY_CLIENT_ID || '').trim();
const SPOTIFY_CLIENT_SECRET = (process.env.SPOTIFY_CLIENT_SECRET || '').trim();
const USE_SPOTIFY_API = Boolean(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET);
let spotifyTokenCache = { token: '', expiresAt: 0 };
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

// Fast JSON+Gzip sender for large payloads (photos/letters)
function sendFastJson(req, res, payload, cacheHeader = '') {
  if (cacheHeader) res.setHeader('Cache-Control', cacheHeader);
  const body = JSON.stringify(payload);
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (body.length > 1024 && acceptEnc.includes('gzip')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    return res.send(zlib.gzipSync(body));
  }
  return res.json(payload);
}

async function dbListMessagesLight() {
  if (!USE_SUPABASE) return readMessages();
  try {
    // Select ONLY lightweight metadata columns via PostgREST JSON paths — NEVER downloads heavy base64 photos!
    const selectCols = [
      'id',
      'created_at',
      'recipient:data->>recipient',
      'sender:data->>sender',
      'occasion:data->>occasion',
      'unlockAt:data->>unlockAt',
      'isPrivate:data->>isPrivate',
      'theme:data->>theme',
      'likes:data->>likes',
      'message:data->>message',
      'songTitle:data->song->>title',
      'songArtist:data->song->>artist',
      'songArtwork:data->song->>artwork',
    ].join(',');
    const rows = await sbFetch(`messages?select=${encodeURIComponent(selectCols)}&order=created_at.desc&limit=50`);
    if (!Array.isArray(rows)) return [];
    return rows.map((r) => ({
      id: r.id,
      recipient: r.recipient || '',
      sender: r.sender || '',
      occasion: r.occasion || '',
      unlockAt: r.unlockAt || '',
      isPrivate: r.isPrivate === 'true' || r.isPrivate === true,
      theme: r.theme || 'classic',
      likes: Number(r.likes) || 0,
      message: (r.message || '').slice(0, 260),
      song: {
        title: r.songTitle || '',
        artist: r.songArtist || '',
        artwork: r.songArtwork || '',
      },
      photoUrl: '',
      photosCount: 0,
      hasVoiceNote: false,
      createdAt: r.created_at,
    }));
  } catch (err) {
    console.error('Supabase dbListMessagesLight failed, falling back:', err.message);
    return readMessages();
  }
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

// Initial seed/dummy messages with real Spotify tracks & HD artwork
const SEED_MESSAGES = [
  {
    id: 'msg-ava-01',
    recipient: 'ava',
    sender: '',
    occasion: 'Kangen',
    message:
      'i still replay our long walks by the beach in my head sometimes... the wind, the orange sky, and how we stayed until the stars came out.',
    song: {
      title: 'Harvest Moon',
      artist: 'Neil Young',
      spotifyId: '7sCHy8QQUz3CRvUMp53Cbm',
      durationSeconds: 303,
      artwork: 'https://i.scdn.co/image/ab67616d00001e029ccaa7931619cf504014a987',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/7sCHy8QQUz3CRvUMp53Cbm',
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
    occasion: 'Rahasia',
    message: 'u ever listen to that song i showed u? it feels like ur kind of vibe, late night city lights and loud laughs.',
    song: {
      title: 'Habits (Stay High)',
      artist: 'Tove Lo',
      spotifyId: '5JCi3pyggvk4B0yd0BK3ow',
      durationSeconds: 258,
      artwork: 'https://i.scdn.co/image/ab67616d00001e02cfd5436b507260b0a75a0702',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/5JCi3pyggvk4B0yd0BK3ow',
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
    occasion: 'Terima Kasih',
    message: 'that movie we hated together still cracks me up... it was so bad it was good. let us do another midnight snack marathon soon!',
    song: {
      title: 'Happy',
      artist: 'Pharrell Williams',
      spotifyId: '60nZcImufyMA1MKQY3dcCH',
      durationSeconds: 233,
      artwork: 'https://i.scdn.co/image/ab67616d00001e02e89d2c2a3db129062b3b4e4f',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/60nZcImufyMA1MKQY3dcCH',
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
    occasion: 'Kangen',
    message:
      'setiap kali hujan sore turun, lagu ini selalu bikin aku inget kopi dan obrolan kita waktu itu.\n\naku masih ingat gimana kita duduk berjam-jam di sudut kafe kecil itu, bahas hal-hal random dari masa kecil sampai rencana lima tahun ke depan. kalau hari ini kamu lagi capek atau ngerasa dunia terlalu berisik, semoga lagu ini bisa sedikit nenangin pikiranmu ya. terima kasih sudah pernah jadi rumah yang paling nyaman buat cerita.',
    song: {
      title: 'Monokrom',
      artist: 'Tulus',
      spotifyId: '4GfK1qOF3uBWidbPlTCQRL',
      durationSeconds: 215,
      artwork: 'https://i.scdn.co/image/ab67616d00001e0271c65edbeed32af70b900637',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/4GfK1qOF3uBWidbPlTCQRL',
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
    occasion: 'Semangat',
    message: 'u always told me to never give up... i hear ur voice every time i feel like quitting.',
    song: {
      title: 'Fix You',
      artist: 'Coldplay',
      spotifyId: '7LVHVU3tWfcxj5aiPFEW4Q',
      durationSeconds: 296,
      artwork: 'https://i.scdn.co/image/ab67616d00001e024e0362c225863f6ae2432651',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/7LVHVU3tWfcxj5aiPFEW4Q',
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
    occasion: 'Terima Kasih',
    message: "if there's ever a day when u feel alone, just remember u once changed my world...",
    song: {
      title: 'Yellow',
      artist: 'Coldplay',
      spotifyId: '3AJwUDP919kvQ9QcozQPxg',
      durationSeconds: 267,
      artwork: 'https://i.scdn.co/image/ab67616d00001e029164bafe9aaa168d93f4816a',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/3AJwUDP919kvQ9QcozQPxg',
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
    occasion: 'Semangat',
    message:
      'terima kasih sudah selalu ada di hari-hari terberatku. dengerin lagu ini kalau lagi capek ya.\n\nkita udah lewatin banyak perjalanan bareng — dari jalan kaki kehujanan, ketawa nggak jelas tengah malam, sampai diam-diam saling menguatkan tanpa banyak kata. semoga foto-foto ini selalu ngingetin kamu kalau kamu nggak pernah sendirian.',
    song: {
      title: 'Evaluasi',
      artist: 'Hindia',
      spotifyId: '2dIBMHByUGcNPzmYBJ6OAj',
      durationSeconds: 194,
      artwork: 'https://i.scdn.co/image/ab67616d00001e02d623688488865906052ef96b',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/2dIBMHByUGcNPzmYBJ6OAj',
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
    occasion: 'Anniversary',
    message: 'every time i see someone smiling at the little things, i remember ur laugh.',
    song: {
      title: 'Lover',
      artist: 'Taylor Swift',
      spotifyId: '1dGr1c8CrMLDpV6mPbImSI',
      durationSeconds: 221,
      artwork: 'https://i.scdn.co/image/ab67616d00001e02e787cffec20aa2a396a61647',
      previewUrl: '',
      externalUrl: 'https://open.spotify.com/track/1dGr1c8CrMLDpV6mPbImSI',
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

// Helper: extract Spotify Track ID from any open.spotify.com/track/... link or spotify:track:...
function extractSpotifyTrackId(input) {
  const s = String(input || '').trim();
  const m = s.match(/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]{22})/i) ||
            s.match(/spotify:track:([a-zA-Z0-9]{22})/i);
  return m ? m[1] : '';
}

// Helper: resolve any Spotify track link via official public Spotify oEmbed (no API key needed)
async function resolveSpotifyLink(urlOrId) {
  const trackId = extractSpotifyTrackId(urlOrId) || (/^[a-zA-Z0-9]{22}$/.test(urlOrId) ? urlOrId : '');
  if (!trackId) return null;
  const trackUrl = `https://open.spotify.com/track/${trackId}`;
  const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(trackUrl)}`);
  if (!res.ok) throw new Error(`Spotify oEmbed responded with ${res.status}`);
  const oe = await res.json();

  // Try to fetch artist name from Spotify embed HTML meta if available
  let artist = 'Spotify';
  try {
    const pageRes = await fetch(`https://open.spotify.com/embed/track/${trackId}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (pageRes.ok) {
      const html = await pageRes.text();
      const artistMatch = html.match(/"artists":\[\{"name":"([^"]+)"/);
      if (artistMatch && artistMatch[1]) artist = artistMatch[1];
    }
  } catch {
    // ignore
  }

  return {
    id: trackId,
    spotifyId: trackId,
    title: oe.title || 'Spotify Track',
    artist,
    artwork: oe.thumbnail_url || '',
    duration: 'Spotify',
    externalUrl: trackUrl,
  };
}

// Helper: Official Spotify Web API search (when SPOTIFY_CLIENT_ID & SPOTIFY_CLIENT_SECRET are set)
async function getSpotifyToken() {
  if (spotifyTokenCache.token && Date.now() < spotifyTokenCache.expiresAt - 60000) {
    return spotifyTokenCache.token;
  }
  const basic = Buffer.from(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`).toString('base64');
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`Spotify token error ${res.status}`);
  const data = await res.json();
  spotifyTokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
  return spotifyTokenCache.token;
}

async function searchSpotifyTracks(query, limit = 10) {
  const token = await getSpotifyToken();
  const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=${limit}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Spotify search error ${res.status}`);
  const data = await res.json();
  const items = data.tracks?.items || [];
  return items.map((t) => {
    const sec = Math.round((t.duration_ms || 0) / 1000);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return {
      id: t.id,
      spotifyId: t.id,
      title: t.name,
      artist: (t.artists || []).map((a) => a.name).join(', ') || 'Spotify',
      artwork: t.album?.images?.[1]?.url || t.album?.images?.[0]?.url || '',
      duration: sec ? `${m}:${s < 10 ? '0' : ''}${s}` : '',
      durationSeconds: sec,
      previewUrl: t.preview_url || '',
      externalUrl: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
    };
  });
}

// Hydrate seed messages with real artwork on startup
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
    spotifyApiConfigured: USE_SPOTIFY_API,
    supabaseConnected: USE_SUPABASE && !lastSupabaseError,
    supabaseError: lastSupabaseError || null,
  });
});

// --- API ROUTES ---

// Search songs (Spotify link -> Spotify Web API -> iTunes fallback, zero YouTube)
app.get('/api/songs', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ songs: [], spotifyApiConfigured: USE_SPOTIFY_API });

  try {
    // 1. Direct Spotify track link pasted!
    if (extractSpotifyTrackId(q)) {
      const track = await resolveSpotifyLink(q);
      return res.json({ songs: track ? [track] : [], spotifyApiConfigured: USE_SPOTIFY_API });
    }

    // 2. Official Spotify Web API search (when credentials are configured)
    if (USE_SPOTIFY_API) {
      const songs = await searchSpotifyTracks(q, 10);
      return res.json({ songs, spotifyApiConfigured: true });
    }

    // 3. Fallback: iTunes Search API (clean album art & audio preview)
    const fallback = await searchItunes(q, 10);
    return res.json({ songs: fallback, spotifyApiConfigured: false });
  } catch (err) {
    console.error('Song search error:', err);
    try {
      const fallback = await searchItunes(q, 10);
      return res.json({ songs: fallback, spotifyApiConfigured: USE_SPOTIFY_API });
    } catch {
      res.status(502).json({ error: 'Gagal mencari lagu. Periksa koneksi internet.' });
    }
  }
});

// List/search messages (demo=1 returns instant aesthetic dummy letters for Home marquee)
app.get('/api/messages', async (req, res) => {
  try {
    if (req.query.demo === '1') {
      const dummyList = SEED_MESSAGES.map((m) => ({
        id: m.id,
        recipient: m.recipient,
        sender: m.sender,
        occasion: m.occasion || '',
        message: (m.message || '').slice(0, 260),
        song: {
          title: m.song?.title || '',
          artist: m.song?.artist || '',
          artwork: m.song?.artwork || '',
        },
        photoUrl: m.photoUrl || '',
        photosCount: Array.isArray(m.photos) ? m.photos.length : 0,
        hasVoiceNote: false,
        theme: m.theme,
        likes: m.likes || 0,
        createdAt: m.createdAt,
      }));
      return sendFastJson(
        req,
        res,
        { messages: dummyList },
        'public, s-maxage=3600, stale-while-revalidate=86400'
      );
    }

    if (IS_VERCEL) await ensureSeedIfEmpty();
    const q = (req.query.q || '').trim().toLowerCase();
    // Strictly hide private letters from public Home marquee & Browse search
    let messages = (await dbListMessagesLight()).filter((m) => !m.isPrivate);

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

    const lightweight = messages.slice(0, 40).map((m) => ({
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
      photoUrl: m.photoUrl && !m.photoUrl.startsWith('data:') ? m.photoUrl : '',
      photosCount: typeof m.photosCount === 'number' ? m.photosCount : (Array.isArray(m.photos) ? m.photos.length : 0),
      hasVoiceNote: Boolean(m.hasVoiceNote || m.voiceNoteUrl),
      theme: m.theme,
      likes: m.likes || 0,
      createdAt: m.createdAt,
    }));

    return sendFastJson(
      req,
      res,
      { messages: lightweight },
      q ? 'no-cache' : 'public, s-maxage=15, stale-while-revalidate=120'
    );
  } catch (err) {
    console.error('List messages error:', err);
    res.status(500).json({ error: 'Gagal memuat daftar surat.' });
  }
});

// Get single message by ID (protects passcode-locked private letters + instant dummy lookup + gzip + CDN cache)
app.get('/api/messages/:id', async (req, res) => {
  try {
    const dummyMatch = SEED_MESSAGES.find((m) => m.id === req.params.id);
    const found = dummyMatch || (await dbGetMessage(req.params.id));
    if (!found) return res.status(404).json({ error: 'Pesan tidak ditemukan.' });

    if (found.passcode) {
      const provided = String(req.query.passcode || '').trim();
      if (provided.toLowerCase() !== String(found.passcode).trim().toLowerCase()) {
        return sendFastJson(req, res, {
          requiresPasscode: true,
          message: {
            id: found.id,
            recipient: found.recipient,
            occasion: found.occasion || '',
            isPrivate: true,
          },
        });
      }
      const { passcode: _hidden, ...safeMsg } = found;
      return sendFastJson(req, res, { requiresPasscode: false, message: safeMsg }, 'private, no-store');
    }

    const { passcode: _hidden, ...safeMsg } = found;
    return sendFastJson(
      req,
      res,
      { requiresPasscode: false, message: safeMsg },
      'public, s-maxage=30, stale-while-revalidate=300'
    );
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
    const songSpotifyId = (req.body.songSpotifyId || '').trim();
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
        spotifyId: songSpotifyId,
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
