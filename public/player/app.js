const DB_NAME = 'screenmint-player';
const DB_VERSION = 1;
const DEVICE_KEY = 'screenmint_device_id';
const PLAYLIST_KEY = 'playlist';

let db;
let ws;
let currentPlaylist = null;
let currentIndex = 0;
let playTimer = null;
let heartbeatTimer = null;
let activeObjectUrl = null;
let syncing = false;

const stage = document.getElementById('stage');
const pairing = document.getElementById('pairing');
const pairingCode = document.getElementById('pairing-code');
const message = document.getElementById('message');
const messageTitle = document.getElementById('message-title');
const messageBody = document.getElementById('message-body');

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore('settings');
      database.createObjectStore('media');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbGet(store, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const request = tx.objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbSet(store, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function showMessage(title, body) {
  pairing.hidden = true;
  messageTitle.textContent = title;
  messageBody.textContent = body;
  message.hidden = false;
}

function hideMessage() {
  message.hidden = true;
}

function showPairingCode(code) {
  message.hidden = true;
  pairingCode.textContent = code || '------';
  pairing.hidden = false;
}

function hideOverlays() {
  pairing.hidden = true;
  message.hidden = true;
}

function getDeviceId() {
  return localStorage.getItem(DEVICE_KEY);
}

function setDeviceId(deviceId) {
  if (deviceId) localStorage.setItem(DEVICE_KEY, deviceId);
}

async function boot() {
  db = await openDb();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/service-worker.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'sync-playlist') syncPlaylist();
    });
    navigator.serviceWorker.ready.then((registration) => {
      if ('sync' in registration) registration.sync.register('screenmint-sync').catch(() => {});
    }).catch(() => {});
  }

  const cached = await idbGet('settings', PLAYLIST_KEY);
  if (cached && cached.items && cached.items.length) {
    currentPlaylist = cached;
    hideOverlays();
    playPlaylist();
  } else {
    showMessage('Connecting', 'Preparing this screen for pairing.');
  }

  connectSocket();
  window.addEventListener('online', syncPlaylist);
  setInterval(syncPlaylist, 5 * 60 * 1000);
}

function connectSocket() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${protocol}//${location.host}/ws`);

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'hello', deviceId: getDeviceId() }));
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'heartbeat' }));
    }, 20000);
  });

  ws.addEventListener('message', async (event) => {
    const messageData = JSON.parse(event.data);
    const payload = messageData.payload || {};

    if (messageData.type === 'pairing-code') {
      setDeviceId(payload.deviceId);
      showPairingCode(payload.pairingCode);
    }

    if (messageData.type === 'paired') {
      setDeviceId(payload.deviceId);
      hideOverlays();
      await syncPlaylist();
    }

    if (messageData.type === 'playlist-updated') {
      await syncPlaylist();
    }

    if (messageData.type === 'device-deleted') {
      localStorage.removeItem(DEVICE_KEY);
      currentPlaylist = null;
      currentIndex = 0;
      stage.textContent = '';
      showMessage('Reset', 'This screen was removed. Reconnecting for a new pairing code.');
      if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    }
  });

  ws.addEventListener('close', () => {
    clearInterval(heartbeatTimer);
    setTimeout(connectSocket, 3000);
  });
}

async function syncPlaylist() {
  if (syncing) return;
  const deviceId = getDeviceId();
  if (!deviceId) return;
  syncing = true;
  try {
    const response = await fetch(`/api/playlist/${encodeURIComponent(deviceId)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Playlist unavailable');
    const playlist = await response.json();
    if (!playlist.paired) {
      syncing = false;
      return;
    }
    for (const item of playlist.items) {
      await cacheMedia(item);
    }
    await idbSet('settings', PLAYLIST_KEY, playlist);
    currentPlaylist = playlist;
    currentIndex = 0;
    if (playlist.items.length) {
      hideOverlays();
      playPlaylist();
    } else {
      showMessage('No Content', 'Assign a channel with content from the CMS.');
    }
  } catch (err) {
    const cached = await idbGet('settings', PLAYLIST_KEY);
    if (cached && cached.items && cached.items.length) {
      currentPlaylist = cached;
      hideOverlays();
      playPlaylist();
    }
  } finally {
    syncing = false;
  }
}

async function cacheMedia(item) {
  if (!item.url || /^https?:\/\//i.test(item.url)) return;
  const cached = await idbGet('media', mediaKey(item));
  if (cached && cached.size === item.size) return;
  const response = await fetch(item.url, { cache: 'reload' });
  if (!response.ok) throw new Error(`Could not download ${item.title}`);
  const blob = await response.blob();
  await idbSet('media', mediaKey(item), {
    blob,
    mime: item.mime || blob.type,
    size: item.size,
    updatedAt: Date.now()
  });
}

function mediaKey(item) {
  return `content:${item.contentId}`;
}

async function urlForItem(item) {
  if (/^https?:\/\//i.test(item.url || '')) return item.url;
  const cached = await idbGet('media', mediaKey(item));
  if (cached && cached.blob) return URL.createObjectURL(cached.blob);
  return item.url;
}

async function playPlaylist() {
  clearTimeout(playTimer);
  if (!currentPlaylist || !currentPlaylist.items || !currentPlaylist.items.length) return;
  const item = currentPlaylist.items[currentIndex % currentPlaylist.items.length];
  currentIndex = (currentIndex + 1) % currentPlaylist.items.length;
  await showSlide(item);
}

async function showSlide(item) {
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }

  const src = await urlForItem(item);
  if (src && src.startsWith('blob:')) activeObjectUrl = src;
  let element;
  if (item.type === 'image') {
    element = document.createElement('img');
    element.alt = item.title || '';
    element.src = src;
    scheduleNext((item.durationSeconds || 15) * 1000);
  } else if (item.type === 'video') {
    element = document.createElement('video');
    element.src = src;
    element.muted = true;
    element.autoplay = true;
    element.playsInline = true;
    element.onended = playPlaylist;
    element.onerror = () => scheduleNext(3000);
    element.onloadedmetadata = () => {
      if (!item.playFullVideo && item.durationSeconds) scheduleNext(item.durationSeconds * 1000);
    };
  } else {
    element = document.createElement('iframe');
    element.src = src;
    scheduleNext((item.durationSeconds || 15) * 1000);
  }

  element.className = 'slide';
  stage.appendChild(element);
  requestAnimationFrame(() => element.classList.add('active'));
  trimOldSlides();
  if (item.type === 'video') element.play().catch(() => scheduleNext((item.durationSeconds || 10) * 1000));
}

function scheduleNext(ms) {
  clearTimeout(playTimer);
  playTimer = setTimeout(playPlaylist, ms);
}

function trimOldSlides() {
  const slides = Array.from(stage.children);
  while (slides.length > 2) {
    const slide = slides.shift();
    slide.remove();
  }
  if (slides.length > 1) {
    setTimeout(() => {
      Array.from(stage.children).slice(0, -1).forEach((slide) => slide.remove());
    }, 500);
  }
}

boot();
