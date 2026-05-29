const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');

const bcrypt = require('bcryptjs');
const cookieParser = require('cookie-parser');
const express = require('express');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const sqlite3 = require('sqlite3').verbose();
const { WebSocketServer } = require('ws');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'screenmint.db');
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || 'screenmint-dev-secret-change-me';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@screenmint.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme123';

for (const dir of [
  DATA_DIR,
  path.join(UPLOAD_DIR, 'images'),
  path.join(UPLOAD_DIR, 'videos'),
  path.join(UPLOAD_DIR, 'html')
]) {
  fs.mkdirSync(dir, { recursive: true });
}

const db = new sqlite3.Database(DB_PATH);
db.run('PRAGMA foreign_keys = ON');

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ id: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

function exec(sql) {
  return new Promise((resolve, reject) => {
    db.exec(sql, (err) => (err ? reject(err) : resolve()));
  });
}

async function initDb() {
  await exec(fs.readFileSync(path.join(ROOT, 'schema.sql'), 'utf8'));
  const existing = await get('SELECT id FROM users WHERE email = ?', [ADMIN_EMAIL]);
  if (!existing) {
    const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 10);
    await run('INSERT INTO users (email, password_hash) VALUES (?, ?)', [ADMIN_EMAIL, passwordHash]);
    console.log(`Seeded admin user: ${ADMIN_EMAIL} / ${ADMIN_PASSWORD}`);
  }
}

function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '7d' });
}

function authRequired(req, res, next) {
  const bearer = req.headers.authorization && req.headers.authorization.replace(/^Bearer\s+/i, '');
  const token = req.cookies.screenmint_token || bearer;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function cleanText(value, max = 120) {
  return String(value || '').trim().slice(0, max);
}

function ensureInt(value, fallback = null) {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? number : fallback;
}

function publicContentUrl(row) {
  if (row.type === 'url') return row.url;
  return row.path;
}

function contentTypeFromFile(file) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) return 'image';
  if (['.mp4', '.webm'].includes(ext)) return 'video';
  if (['.html', '.htm'].includes(ext)) return 'html';
  return null;
}

function uploadFolderForType(type) {
  if (type === 'image') return 'images';
  if (type === 'video') return 'videos';
  if (type === 'html') return 'html';
  throw new Error('Unsupported content type');
}

const upload = multer({
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 250) * 1024 * 1024 },
  storage: multer.diskStorage({
    destination(req, file, cb) {
      const type = contentTypeFromFile(file);
      if (!type) return cb(new Error('Unsupported file type'));
      return cb(null, path.join(UPLOAD_DIR, uploadFolderForType(type)));
    },
    filename(req, file, cb) {
      const ext = path.extname(file.originalname).toLowerCase();
      const base = path.basename(file.originalname, ext).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 64);
      cb(null, `${Date.now()}-${crypto.randomBytes(5).toString('hex')}-${base}${ext}`);
    }
  }),
  fileFilter(req, file, cb) {
    const type = contentTypeFromFile(file);
    const safeMime = /^image\/(jpeg|png|webp)$|^video\/(mp4|webm)$|^text\/html$|^application\/octet-stream$/.test(file.mimetype);
    if (!type || !safeMime) return cb(new Error('Only JPG, PNG, WEBP, MP4, WEBM, and HTML files are supported'));
    cb(null, true);
  }
});

const app = express();
const server = http.createServer(app);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use('/uploads', express.static(UPLOAD_DIR, {
  etag: true,
  maxAge: '30d',
  setHeaders(res) {
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
  }
}));
app.use('/cms', express.static(path.join(ROOT, 'public', 'cms')));
app.use('/player', express.static(path.join(ROOT, 'public', 'player')));
app.use('/shared', express.static(path.join(ROOT, 'public', 'shared')));

app.get('/', (req, res) => res.redirect('/cms/'));
app.get('/manifest.json', (req, res) => res.sendFile(path.join(ROOT, 'public', 'player', 'manifest.json')));
app.get('/service-worker.js', (req, res) => res.sendFile(path.join(ROOT, 'public', 'player', 'service-worker.js')));

app.post('/api/login', async (req, res, next) => {
  try {
    const email = cleanText(req.body.email, 180).toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const user = await get('SELECT * FROM users WHERE email = ?', [email]);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const token = signToken(user);
    res.cookie('screenmint_token', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true',
      maxAge: 7 * 24 * 60 * 60 * 1000
    });
    res.json({ user: { id: user.id, email: user.email } });
  } catch (err) {
    next(err);
  }
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('screenmint_token');
  res.json({ ok: true });
});

app.get('/api/me', authRequired, (req, res) => res.json({ user: req.user }));

app.post('/api/upload', authRequired, upload.single('file'), async (req, res, next) => {
  try {
    if (req.body.url && !req.file) {
      const url = new URL(String(req.body.url));
      if (!['http:', 'https:'].includes(url.protocol)) return res.status(400).json({ error: 'Only http and https URLs are supported' });
      const title = cleanText(req.body.title || url.hostname);
      const result = await run(
        'INSERT INTO content (type, title, url, mime, size) VALUES (?, ?, ?, ?, ?)',
        ['url', title, url.toString(), 'text/html', 0]
      );
      notifyPlayers('playlist-updated', { reason: 'content-created' });
      return res.status(201).json(await getContent(result.id));
    }

    if (!req.file) return res.status(400).json({ error: 'A file or URL is required' });
    const type = contentTypeFromFile(req.file);
    const folder = uploadFolderForType(type);
    const title = cleanText(req.body.title || path.basename(req.file.originalname, path.extname(req.file.originalname)));
    const publicPath = `/uploads/${folder}/${req.file.filename}`;
    const result = await run(
      'INSERT INTO content (type, title, filename, path, mime, size) VALUES (?, ?, ?, ?, ?, ?)',
      [type, title, req.file.originalname, publicPath, req.file.mimetype, req.file.size]
    );
    notifyPlayers('playlist-updated', { reason: 'content-created' });
    res.status(201).json(await getContent(result.id));
  } catch (err) {
    next(err);
  }
});

app.get('/api/content', authRequired, async (req, res, next) => {
  try {
    const rows = await all('SELECT *, COALESCE(path, url) AS source FROM content ORDER BY updated_at DESC, id DESC');
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

app.post('/api/content/:id/replace', authRequired, upload.single('file'), async (req, res, next) => {
  try {
    const id = ensureInt(req.params.id);
    const existing = await getContent(id);
    if (!existing) return res.status(404).json({ error: 'Content not found' });
    if (!req.file) return res.status(400).json({ error: 'Replacement file is required' });

    const type = contentTypeFromFile(req.file);
    const folder = uploadFolderForType(type);
    if (existing.path) {
      fs.promises.unlink(path.join(ROOT, existing.path)).catch(() => {});
    }
    await run(
      'UPDATE content SET type = ?, title = ?, filename = ?, path = ?, url = NULL, mime = ?, size = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [
        type,
        cleanText(req.body.title || existing.title),
        req.file.originalname,
        `/uploads/${folder}/${req.file.filename}`,
        req.file.mimetype,
        req.file.size,
        id
      ]
    );
    notifyPlayers('playlist-updated', { reason: 'content-replaced' });
    res.json(await getContent(id));
  } catch (err) {
    next(err);
  }
});

app.delete('/api/content/:id', authRequired, async (req, res, next) => {
  try {
    const id = ensureInt(req.params.id);
    const existing = await getContent(id);
    if (!existing) return res.status(404).json({ error: 'Content not found' });
    await run('DELETE FROM content WHERE id = ?', [id]);
    if (existing.path) fs.promises.unlink(path.join(ROOT, existing.path)).catch(() => {});
    notifyPlayers('playlist-updated', { reason: 'content-deleted' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get('/api/channels', authRequired, async (req, res, next) => {
  try {
    res.json(await listChannels());
  } catch (err) {
    next(err);
  }
});

app.post('/api/channels', authRequired, async (req, res, next) => {
  try {
    const name = cleanText(req.body.name);
    if (!name) return res.status(400).json({ error: 'Channel name is required' });
    const result = await run('INSERT INTO channels (name) VALUES (?)', [name]);
    res.status(201).json(await getChannel(result.id));
  } catch (err) {
    next(err);
  }
});

app.put('/api/channels/:id', authRequired, async (req, res, next) => {
  const id = ensureInt(req.params.id);
  try {
    const channel = await getChannel(id);
    if (!channel) return res.status(404).json({ error: 'Channel not found' });
    const name = cleanText(req.body.name || channel.name);
    const items = Array.isArray(req.body.items) ? req.body.items : null;

    await run('BEGIN IMMEDIATE');
    await run('UPDATE channels SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [name, id]);
    if (items) {
      await run('DELETE FROM channel_items WHERE channel_id = ?', [id]);
      for (let position = 0; position < items.length; position += 1) {
        const item = items[position];
        const contentId = ensureInt(item.contentId || item.content_id);
        if (!contentId) continue;
        await run(
          'INSERT INTO channel_items (channel_id, content_id, position, duration_seconds, play_full_video) VALUES (?, ?, ?, ?, ?)',
          [
            id,
            contentId,
            position,
            Math.max(1, ensureInt(item.durationSeconds || item.duration_seconds, 15)),
            item.playFullVideo === false || item.play_full_video === 0 ? 0 : 1
          ]
        );
      }
    }
    await run('COMMIT');
    notifyPlayers('playlist-updated', { reason: 'channel-updated', channelId: id });
    res.json(await getChannel(id));
  } catch (err) {
    await run('ROLLBACK').catch(() => {});
    next(err);
  }
});

app.delete('/api/channels/:id', authRequired, async (req, res, next) => {
  try {
    const id = ensureInt(req.params.id);
    await run('DELETE FROM channels WHERE id = ?', [id]);
    notifyPlayers('playlist-updated', { reason: 'channel-deleted' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get('/api/devices', authRequired, async (req, res, next) => {
  try {
    const devices = await all(`
      SELECT d.*, da.channel_id, c.name AS channel_name
      FROM devices d
      LEFT JOIN device_assignments da ON da.device_id = d.device_id
      LEFT JOIN channels c ON c.id = da.channel_id
      ORDER BY COALESCE(d.last_seen, d.created_at) DESC
    `);
    res.json(devices);
  } catch (err) {
    next(err);
  }
});

app.post('/api/pair-device', authRequired, async (req, res, next) => {
  try {
    const pairingCode = cleanText(req.body.pairingCode || req.body.pairing_code, 6);
    const name = cleanText(req.body.deviceName || req.body.name || `Screen ${pairingCode}`);
    if (!/^\d{6}$/.test(pairingCode)) return res.status(400).json({ error: 'A 6-digit pairing code is required' });
    const device = await get('SELECT * FROM devices WHERE pairing_code = ?', [pairingCode]);
    if (!device) return res.status(404).json({ error: 'Pairing code not found' });
    await run(
      'UPDATE devices SET name = ?, pairing_code = NULL, status = ?, paired_at = CURRENT_TIMESTAMP, last_seen = CURRENT_TIMESTAMP WHERE device_id = ?',
      [name, 'online', device.device_id]
    );
    sendToDevice(device.device_id, 'paired', { deviceId: device.device_id, name });
    notifyAdmins();
    res.json(await getDevice(device.device_id));
  } catch (err) {
    next(err);
  }
});

app.post('/api/assign-device', authRequired, async (req, res, next) => {
  try {
    const deviceId = cleanText(req.body.deviceId || req.body.device_id, 80);
    const channelId = ensureInt(req.body.channelId || req.body.channel_id);
    if (!deviceId || !channelId) return res.status(400).json({ error: 'Device and channel are required' });
    const device = await getDevice(deviceId);
    const channel = await getChannel(channelId);
    if (!device || !channel) return res.status(404).json({ error: 'Device or channel not found' });
    await run(`
      INSERT INTO device_assignments (device_id, channel_id)
      VALUES (?, ?)
      ON CONFLICT(device_id) DO UPDATE SET channel_id = excluded.channel_id, updated_at = CURRENT_TIMESTAMP
    `, [deviceId, channelId]);
    sendToDevice(deviceId, 'playlist-updated', { reason: 'device-assigned' });
    notifyAdmins();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/devices/:deviceId', authRequired, async (req, res, next) => {
  try {
    const deviceId = cleanText(req.params.deviceId, 80);
    const device = await getDevice(deviceId);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    await run('BEGIN IMMEDIATE');
    await run('DELETE FROM device_assignments WHERE device_id = ?', [deviceId]);
    await run('DELETE FROM schedules WHERE device_id = ?', [deviceId]);
    await run('DELETE FROM devices WHERE device_id = ?', [deviceId]);
    await run('COMMIT');

    sendToDevice(deviceId, 'device-deleted', {});
    const socket = deviceSockets.get(deviceId);
    if (socket) socket.close(1000, 'Device deleted');
    deviceSockets.delete(deviceId);
    notifyAdmins();
    res.json({ ok: true });
  } catch (err) {
    await run('ROLLBACK').catch(() => {});
    next(err);
  }
});

app.get('/api/schedules', authRequired, async (req, res, next) => {
  try {
    const schedules = await all(`
      SELECT s.*, c.name AS channel_name, d.name AS device_name
      FROM schedules s
      JOIN channels c ON c.id = s.channel_id
      LEFT JOIN devices d ON d.device_id = s.device_id
      ORDER BY s.priority DESC, s.start_time ASC
    `);
    res.json(schedules);
  } catch (err) {
    next(err);
  }
});

app.post('/api/schedules', authRequired, async (req, res, next) => {
  try {
    const channelId = ensureInt(req.body.channelId || req.body.channel_id);
    const deviceId = cleanText(req.body.deviceId || req.body.device_id || '', 80) || null;
    const startDate = cleanText(req.body.startDate || req.body.start_date || '', 10) || null;
    const endDate = cleanText(req.body.endDate || req.body.end_date || '', 10) || null;
    const startTime = cleanText(req.body.startTime || req.body.start_time, 5);
    const endTime = cleanText(req.body.endTime || req.body.end_time, 5);
    const priority = ensureInt(req.body.priority, 0);
    if (!channelId || !/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) {
      return res.status(400).json({ error: 'Channel, start time, and end time are required' });
    }
    await run(
      'INSERT INTO schedules (device_id, channel_id, start_date, end_date, start_time, end_time, priority) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [deviceId, channelId, startDate, endDate, startTime, endTime, priority]
    );
    notifyPlayers('playlist-updated', { reason: 'schedule-created' });
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/schedules/:id', authRequired, async (req, res, next) => {
  try {
    await run('DELETE FROM schedules WHERE id = ?', [ensureInt(req.params.id)]);
    notifyPlayers('playlist-updated', { reason: 'schedule-deleted' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get('/api/playlist/:deviceId', async (req, res, next) => {
  try {
    const playlist = await buildPlaylist(cleanText(req.params.deviceId, 80));
    res.json(playlist);
  } catch (err) {
    next(err);
  }
});

async function getContent(id) {
  return get('SELECT *, COALESCE(path, url) AS source FROM content WHERE id = ?', [id]);
}

async function getDevice(deviceId) {
  return get('SELECT * FROM devices WHERE device_id = ?', [deviceId]);
}

async function getChannel(id) {
  const channel = await get('SELECT * FROM channels WHERE id = ?', [id]);
  if (!channel) return null;
  channel.items = await channelItems(id);
  return channel;
}

async function listChannels() {
  const channels = await all('SELECT * FROM channels ORDER BY updated_at DESC, id DESC');
  for (const channel of channels) channel.items = await channelItems(channel.id);
  return channels;
}

async function channelItems(channelId) {
  return all(`
    SELECT ci.id, ci.channel_id, ci.content_id, ci.position, ci.duration_seconds, ci.play_full_video,
           c.type, c.title, c.filename, c.path, c.url, c.mime, c.size
    FROM channel_items ci
    JOIN content c ON c.id = ci.content_id
    WHERE ci.channel_id = ?
    ORDER BY ci.position ASC, ci.id ASC
  `, [channelId]);
}

function minutes(value) {
  const [hours, mins] = String(value || '00:00').split(':').map((n) => Number.parseInt(n, 10));
  return hours * 60 + mins;
}

function scheduleMatches(schedule, deviceId, now = new Date()) {
  if (schedule.device_id && schedule.device_id !== deviceId) return false;
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('-');
  if (schedule.start_date && today < schedule.start_date) return false;
  if (schedule.end_date && today > schedule.end_date) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  const start = minutes(schedule.start_time);
  const end = minutes(schedule.end_time);
  if (start <= end) return current >= start && current < end;
  return current >= start || current < end;
}

async function resolveChannelForDevice(deviceId) {
  const schedules = await all('SELECT * FROM schedules ORDER BY priority DESC, id DESC');
  const match = schedules.find((schedule) => scheduleMatches(schedule, deviceId));
  if (match) return getChannel(match.channel_id);
  const assignment = await get('SELECT channel_id FROM device_assignments WHERE device_id = ?', [deviceId]);
  return assignment ? getChannel(assignment.channel_id) : null;
}

async function buildPlaylist(deviceId) {
  const device = await getDevice(deviceId);
  if (!device || !device.paired_at) {
    return { deviceId, paired: false, channel: null, items: [], serverTime: new Date().toISOString() };
  }
  await run('UPDATE devices SET status = ?, last_seen = CURRENT_TIMESTAMP WHERE device_id = ?', ['online', deviceId]);
  const channel = await resolveChannelForDevice(deviceId);
  if (!channel) {
    return { deviceId, paired: true, channel: null, items: [], serverTime: new Date().toISOString() };
  }
  const items = channel.items.map((item) => ({
    id: item.id,
    contentId: item.content_id,
    type: item.type,
    title: item.title,
    url: publicContentUrl(item),
    mime: item.mime,
    size: item.size,
    durationSeconds: item.duration_seconds || (item.type === 'video' ? 0 : 15),
    playFullVideo: item.play_full_video === 1
  }));
  return {
    deviceId,
    paired: true,
    channel: { id: channel.id, name: channel.name },
    items,
    serverTime: new Date().toISOString()
  };
}

const wss = new WebSocketServer({ server, path: '/ws' });
const deviceSockets = new Map();
const adminSockets = new Set();

function sendJson(ws, type, payload = {}) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, payload }));
}

function sendToDevice(deviceId, type, payload = {}) {
  const ws = deviceSockets.get(deviceId);
  if (ws) sendJson(ws, type, payload);
}

function notifyPlayers(type, payload = {}) {
  for (const [deviceId, ws] of deviceSockets.entries()) {
    sendJson(ws, type, { ...payload, deviceId });
  }
}

function notifyAdmins() {
  for (const ws of adminSockets) sendJson(ws, 'devices-updated', {});
}

async function uniquePairingCode() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const existing = await get('SELECT id FROM devices WHERE pairing_code = ?', [code]);
    if (!existing) return code;
  }
  throw new Error('Could not generate pairing code');
}

async function createPairingDevice() {
  const deviceId = crypto.randomUUID();
  const pairingCode = await uniquePairingCode();
  await run(
    'INSERT INTO devices (device_id, pairing_code, status, last_seen) VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
    [deviceId, pairingCode, 'pairing']
  );
  return { deviceId, pairingCode };
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message.toString());
      if (data.type === 'subscribe-admin') {
        adminSockets.add(ws);
        return sendJson(ws, 'ready', {});
      }

      if (data.type === 'hello') {
        let deviceId = cleanText(data.deviceId, 80);
        let device = deviceId ? await getDevice(deviceId) : null;
        if (!device) {
          const created = await createPairingDevice();
          deviceId = created.deviceId;
          device = await getDevice(deviceId);
        }
        ws.deviceId = deviceId;
        deviceSockets.set(deviceId, ws);
        await run('UPDATE devices SET status = ?, last_seen = CURRENT_TIMESTAMP WHERE device_id = ?', [device.paired_at ? 'online' : 'pairing', deviceId]);
        if (device.paired_at) sendJson(ws, 'paired', { deviceId, name: device.name });
        else sendJson(ws, 'pairing-code', { deviceId, pairingCode: device.pairing_code });
        notifyAdmins();
      }

      if (data.type === 'heartbeat' && ws.deviceId) {
        await run('UPDATE devices SET status = ?, last_seen = CURRENT_TIMESTAMP WHERE device_id = ?', ['online', ws.deviceId]);
      }
    } catch (err) {
      sendJson(ws, 'error', { message: err.message });
    }
  });

  ws.on('close', async () => {
    adminSockets.delete(ws);
    if (ws.deviceId && deviceSockets.get(ws.deviceId) === ws) {
      deviceSockets.delete(ws.deviceId);
      await run('UPDATE devices SET status = ?, last_seen = CURRENT_TIMESTAMP WHERE device_id = ?', ['offline', ws.deviceId]).catch(() => {});
      notifyAdmins();
    }
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

app.use((err, req, res, next) => {
  if (req.file && req.file.path) fs.promises.unlink(req.file.path).catch(() => {});
  const status = err.message && err.message.includes('UNIQUE') ? 409 : 400;
  console.error(err);
  res.status(status).json({ error: err.message || 'Request failed' });
});

initDb()
  .then(() => {
    if (process.argv.includes('--init-db')) {
      console.log(`Database initialized at ${DB_PATH}`);
      process.exit(0);
    }
    server.listen(PORT, () => {
      console.log(`ScreenMint running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
