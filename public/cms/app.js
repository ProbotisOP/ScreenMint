const state = {
  user: null,
  view: 'dashboard',
  content: [],
  channels: [],
  devices: [],
  schedules: [],
  editingChannelId: null
};

const titles = {
  dashboard: 'Dashboard',
  library: 'Content Library',
  upload: 'Upload Content',
  channels: 'Channels',
  devices: 'Device Management',
  scheduling: 'Scheduling',
  settings: 'Settings'
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.hidden = true; }, 2600);
}

function formatDate(value) {
  if (!value) return 'Never';
  return new Date(`${value}Z`).toLocaleString();
}

function sourceOf(item) {
  return item.source || item.path || item.url || '';
}

function previewMarkup(item) {
  const src = sourceOf(item);
  if (item.type === 'image') return `<img src="${src}" alt="${escapeHtml(item.title)}">`;
  if (item.type === 'video') return `<video src="${src}" muted autoplay loop playsinline></video>`;
  if (item.type === 'html' || item.type === 'url') return `<iframe src="${src}" title="${escapeHtml(item.title)}"></iframe>`;
  return `<span>${escapeHtml(item.type)}</span>`;
}

function thumbMarkup(item) {
  const src = sourceOf(item);
  if (item.type === 'image') return `<img src="${src}" alt="">`;
  if (item.type === 'video') return `<video src="${src}" muted playsinline></video>`;
  if (item.type === 'html') return '<span>HTML</span>';
  if (item.type === 'url') return '<span>URL</span>';
  return '<span>File</span>';
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

async function boot() {
  try {
    const me = await api('/api/me');
    state.user = me.user;
    $('#app-shell').hidden = false;
    await refreshAll();
    connectAdminSocket();
    render();
  } catch (err) {
    $('#login-screen').hidden = false;
  }
}

async function refreshAll() {
  const [content, channels, devices, schedules] = await Promise.all([
    api('/api/content'),
    api('/api/channels'),
    api('/api/devices'),
    api('/api/schedules')
  ]);
  state.content = content;
  state.channels = channels;
  state.devices = devices;
  state.schedules = schedules;
  if (!state.editingChannelId && channels[0]) state.editingChannelId = channels[0].id;
}

function render() {
  $('#view-title').textContent = titles[state.view];
  $$('#nav button').forEach((button) => button.classList.toggle('active', button.dataset.view === state.view));
  $$('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${state.view}`));
  renderDashboard();
  renderLibrary();
  renderUpload();
  renderChannels();
  renderDevices();
  renderScheduling();
  renderSettings();
}

function renderDashboard() {
  const online = state.devices.filter((device) => device.status === 'online').length;
  $('#view-dashboard').innerHTML = `
    <section class="grid stats-grid">
      ${stat('Content', state.content.length)}
      ${stat('Channels', state.channels.length)}
      ${stat('Devices', state.devices.length)}
      ${stat('Online', online)}
    </section>
    <section class="grid two-col">
      <div class="panel">
        <h2>Recent Devices</h2>
        ${state.devices.slice(0, 5).map((device) => `
          <p><strong>${escapeHtml(device.name || 'Unpaired screen')}</strong><br><span class="muted">${escapeHtml(device.status)} - ${formatDate(device.last_seen)}</span></p>
        `).join('') || '<p class="muted">No devices have connected yet.</p>'}
      </div>
      <div class="panel">
        <h2>Active Playlists</h2>
        ${state.channels.map((channel) => `
          <p><strong>${escapeHtml(channel.name)}</strong><br><span class="muted">${channel.items.length} item${channel.items.length === 1 ? '' : 's'}</span></p>
        `).join('') || '<p class="muted">Create a channel to begin.</p>'}
      </div>
    </section>
  `;
}

function stat(label, value) {
  return `<div class="panel stat"><span class="muted">${label}</span><strong>${value}</strong></div>`;
}

function renderLibrary() {
  $('#view-library').innerHTML = `
    <div class="toolbar">
      <label>Search
        <input id="content-search" type="search" placeholder="Menu, promo, video">
      </label>
      <span class="chip">${state.content.length} items</span>
    </div>
    <div id="content-grid" class="content-grid"></div>
  `;
  $('#content-search').addEventListener('input', renderContentCards);
  renderContentCards();
}

function renderContentCards() {
  const query = ($('#content-search') && $('#content-search').value.toLowerCase()) || '';
  const items = state.content.filter((item) => item.title.toLowerCase().includes(query) || item.type.includes(query));
  $('#content-grid').innerHTML = items.map((item) => `
    <article class="content-card">
      <div class="thumb">${thumbMarkup(item)}</div>
      <div>
        <strong>${escapeHtml(item.title)}</strong>
        <p class="muted">${escapeHtml(item.type.toUpperCase())} - ${Math.round((item.size || 0) / 1024)} KB</p>
      </div>
      <div class="actions">
        <button data-preview="${item.id}">Preview</button>
        <label class="ghost">Replace
          <input data-replace="${item.id}" type="file" hidden>
        </label>
        <button class="danger" data-delete-content="${item.id}">Delete</button>
      </div>
    </article>
  `).join('') || '<p class="muted">No content found.</p>';
}

function renderUpload() {
  $('#view-upload').innerHTML = `
    <section class="grid two-col">
      <form id="upload-form" class="panel stack">
        <h2>Upload a file</h2>
        <label>Title
          <input name="title" placeholder="Breakfast menu">
        </label>
        <label>File
          <input name="file" type="file" accept=".jpg,.jpeg,.png,.webp,.mp4,.webm,.html,.htm" required>
        </label>
        <button class="primary" type="submit">Upload</button>
      </form>
      <form id="url-form" class="panel stack">
        <h2>Add a web URL</h2>
        <label>Title
          <input name="title" placeholder="Company website">
        </label>
        <label>URL
          <input name="url" type="url" placeholder="https://example.com/menu" required>
        </label>
        <button class="primary" type="submit">Add URL</button>
      </form>
    </section>
  `;
}

function renderChannels() {
  const selected = state.channels.find((channel) => channel.id === Number(state.editingChannelId));
  $('#view-channels').innerHTML = `
    <section class="grid two-col">
      <div class="panel stack">
        <form id="create-channel" class="stack">
          <h2>Create channel</h2>
          <label>Name
            <input name="name" placeholder="Breakfast">
          </label>
          <button class="primary" type="submit">Create</button>
        </form>
        <label>Edit channel
          <select id="channel-select">
            ${state.channels.map((channel) => `<option value="${channel.id}" ${selected && selected.id === channel.id ? 'selected' : ''}>${escapeHtml(channel.name)}</option>`).join('')}
          </select>
        </label>
        <div class="channel-list">
          ${state.channels.map((channel) => `
            <article class="channel-row ${selected && selected.id === channel.id ? 'active' : ''}">
              <button type="button" data-edit-channel="${channel.id}">
                <strong>${escapeHtml(channel.name)}</strong>
                <span>${channel.items.length} item${channel.items.length === 1 ? '' : 's'}</span>
              </button>
              <button type="button" class="danger" data-delete-channel="${channel.id}" data-channel-name="${escapeHtml(channel.name)}">Delete</button>
            </article>
          `).join('') || '<p class="muted">No channels yet.</p>'}
        </div>
      </div>
      <form id="edit-channel" class="panel stack">
        ${selected ? channelEditor(selected) : '<p class="muted">Create a channel, then add content to its playlist.</p>'}
      </form>
    </section>
  `;
}

function channelEditor(channel) {
  return `
    <h2>Playlist</h2>
    <label>Channel name
      <input name="name" value="${escapeHtml(channel.name)}">
    </label>
    <div class="toolbar">
      <label>Add content
        <select id="add-content-select">
          ${state.content.map((item) => `<option value="${item.id}">${escapeHtml(item.title)} (${item.type})</option>`).join('')}
        </select>
      </label>
      <button id="add-content" type="button">Add</button>
    </div>
    <div id="playlist-items" class="stack">
      ${channel.items.map((item, index) => playlistItem(item, index)).join('') || '<p class="muted">This channel is empty.</p>'}
    </div>
    <button class="primary" type="submit">Save playlist</button>
  `;
}

function playlistItem(item, index) {
  return `
    <div class="playlist-item" data-playlist-index="${index}">
      <div>
        <strong>${escapeHtml(item.title)}</strong>
        <p class="muted">${escapeHtml(item.type)} content</p>
      </div>
      <label>Seconds
        <input data-duration type="number" min="1" value="${item.duration_seconds || 15}">
      </label>
      <div class="actions">
        <button type="button" data-move="-1">Up</button>
        <button type="button" data-move="1">Down</button>
        <button type="button" class="danger" data-remove>Remove</button>
      </div>
    </div>
  `;
}

function renderDevices() {
  $('#view-devices').innerHTML = `
    <section class="panel">
      <form id="pair-form" class="toolbar">
        <label>Pairing code
          <input name="pairingCode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="529184" required>
        </label>
        <label>Device name
          <input name="deviceName" placeholder="Front TV">
        </label>
        <button class="primary" type="submit">Pair device</button>
      </form>
    </section>
    <section class="table-wrap">
      <table>
        <thead><tr><th>Name</th><th>Status</th><th>Pairing Code</th><th>Last Seen</th><th>Assigned Channel</th><th>Actions</th></tr></thead>
        <tbody>
          ${state.devices.map((device) => `
            <tr>
              <td>${escapeHtml(device.name || 'Unpaired screen')}<br><small class="muted">${escapeHtml(device.device_id)}</small></td>
              <td><span class="chip"><span class="dot ${device.status === 'online' ? 'online' : ''}"></span>${escapeHtml(device.status)}</span></td>
              <td>${escapeHtml(device.pairing_code || '-')}</td>
              <td>${formatDate(device.last_seen)}</td>
              <td>${escapeHtml(device.channel_name || 'None')}</td>
              <td>
                <div class="actions">
                  <select data-device-channel="${device.device_id}">
                    <option value="">Choose channel</option>
                    ${state.channels.map((channel) => `<option value="${channel.id}" ${device.channel_id === channel.id ? 'selected' : ''}>${escapeHtml(channel.name)}</option>`).join('')}
                  </select>
                  <button data-assign-device="${device.device_id}">Assign</button>
                  <button class="danger" data-delete-device="${device.device_id}" data-device-name="${escapeHtml(device.name || device.device_id)}">Delete</button>
                </div>
              </td>
            </tr>
          `).join('') || '<tr><td colspan="6">Open /player on a screen to generate a pairing code.</td></tr>'}
        </tbody>
      </table>
    </section>
  `;
}

function renderScheduling() {
  $('#view-scheduling').innerHTML = `
    <section class="grid two-col">
      <form id="schedule-form" class="panel stack">
        <h2>Add schedule</h2>
        <label>Channel
          <select name="channelId" required>
            ${state.channels.map((channel) => `<option value="${channel.id}">${escapeHtml(channel.name)}</option>`).join('')}
          </select>
        </label>
        <label>Device
          <select name="deviceId">
            <option value="">All devices</option>
            ${state.devices.map((device) => `<option value="${device.device_id}">${escapeHtml(device.name || device.device_id)}</option>`).join('')}
          </select>
        </label>
        <div class="grid two-col">
          <label>Start date
            <input name="startDate" type="date">
          </label>
          <label>End date
            <input name="endDate" type="date">
          </label>
        </div>
        <div class="grid two-col">
          <label>Start time
            <input name="startTime" type="time" required>
          </label>
          <label>End time
            <input name="endTime" type="time" required>
          </label>
        </div>
        <label>Priority
          <input name="priority" type="number" value="0">
        </label>
        <button class="primary" type="submit">Save schedule</button>
      </form>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Channel</th><th>Device</th><th>Date</th><th>Time</th><th></th></tr></thead>
          <tbody>
            ${state.schedules.map((schedule) => `
              <tr>
                <td>${escapeHtml(schedule.channel_name)}</td>
                <td>${escapeHtml(schedule.device_name || 'All devices')}</td>
                <td>${escapeHtml(schedule.start_date || 'Any')} to ${escapeHtml(schedule.end_date || 'Any')}</td>
                <td>${escapeHtml(schedule.start_time)} to ${escapeHtml(schedule.end_time)}</td>
                <td><button class="danger" data-delete-schedule="${schedule.id}">Delete</button></td>
              </tr>
            `).join('') || '<tr><td colspan="5">No schedules yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderSettings() {
  $('#view-settings').innerHTML = `
    <section class="panel stack">
      <h2>Settings</h2>
      <p><strong>Signed in as:</strong> ${escapeHtml(state.user.email)}</p>
      <p class="muted">Set ADMIN_EMAIL, ADMIN_PASSWORD, JWT_SECRET, PORT, DB_PATH, and MAX_UPLOAD_MB in the server environment for production.</p>
      <p class="muted">Player URL: <a href="/player/" target="_blank" rel="noreferrer">/player/</a></p>
    </section>
  `;
}

async function deleteChannel(channelId, channelName = 'this channel') {
  if (!confirm(`Delete ${channelName}? Devices assigned to it will need another channel.`)) return;
  await api(`/api/channels/${channelId}`, { method: 'DELETE' });
  if (Number(state.editingChannelId) === Number(channelId)) state.editingChannelId = null;
  await refreshAll();
  render();
  showToast('Channel deleted');
}

async function deleteDevice(deviceId, deviceName = 'this device') {
  if (!confirm(`Delete ${deviceName}? This screen will need to be paired again.`)) return;
  await api(`/api/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  await refreshAll();
  render();
  showToast('Device deleted');
}

document.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    if (event.target.id === 'login-form') {
      const body = Object.fromEntries(new FormData(event.target));
      await api('/api/login', { method: 'POST', body: JSON.stringify(body) });
      $('#login-screen').hidden = true;
      $('#app-shell').hidden = false;
      await refreshAll();
      connectAdminSocket();
      render();
    }

    if (event.target.id === 'upload-form') {
      await api('/api/upload', { method: 'POST', body: new FormData(event.target) });
      event.target.reset();
      await refreshAll();
      render();
      showToast('Content uploaded');
    }

    if (event.target.id === 'url-form') {
      await api('/api/upload', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
      event.target.reset();
      await refreshAll();
      render();
      showToast('URL added');
    }

    if (event.target.id === 'create-channel') {
      const channel = await api('/api/channels', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
      state.editingChannelId = channel.id;
      await refreshAll();
      render();
    }

    if (event.target.id === 'edit-channel') {
      const selected = state.channels.find((channel) => channel.id === Number(state.editingChannelId));
      const items = $$('#playlist-items .playlist-item').map((row) => {
        const original = selected.items[Number(row.dataset.playlistIndex)];
        return {
          contentId: original.content_id,
          durationSeconds: Number($('[data-duration]', row).value) || 15,
          playFullVideo: true
        };
      });
      await api(`/api/channels/${selected.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: event.target.name.value, items })
      });
      await refreshAll();
      render();
      showToast('Playlist saved');
    }

    if (event.target.id === 'pair-form') {
      await api('/api/pair-device', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
      event.target.reset();
      await refreshAll();
      render();
      showToast('Device paired');
    }

    if (event.target.id === 'schedule-form') {
      await api('/api/schedules', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
      event.target.reset();
      await refreshAll();
      render();
      showToast('Schedule saved');
    }
  } catch (err) {
    $('#login-error').textContent = err.message;
    showToast(err.message);
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  try {
    if (button.dataset.view) {
      state.view = button.dataset.view;
      render();
    }

    if (button.id === 'logout') {
      await api('/api/logout', { method: 'POST', body: '{}' });
      location.reload();
    }

    if (button.dataset.preview) {
      const item = state.content.find((entry) => entry.id === Number(button.dataset.preview));
      $('#preview-title').textContent = item.title;
      $('#preview-body').innerHTML = previewMarkup(item);
      $('#preview-dialog').showModal();
    }

    if (button.id === 'close-preview') $('#preview-dialog').close();

    if (button.dataset.deleteContent && confirm('Delete this content item?')) {
      await api(`/api/content/${button.dataset.deleteContent}`, { method: 'DELETE' });
      await refreshAll();
      render();
    }

    if (button.dataset.editChannel) {
      state.editingChannelId = Number(button.dataset.editChannel);
      renderChannels();
    }

    if (button.dataset.deleteChannel) {
      await deleteChannel(button.dataset.deleteChannel, button.dataset.channelName);
    }

    if (button.id === 'add-content') {
      const selected = state.channels.find((channel) => channel.id === Number(state.editingChannelId));
      const contentId = Number($('#add-content-select').value);
      const content = state.content.find((item) => item.id === contentId);
      selected.items.push({ content_id: content.id, title: content.title, type: content.type, duration_seconds: content.type === 'video' ? 30 : 15 });
      renderChannels();
    }

    if (button.dataset.move) {
      const selected = state.channels.find((channel) => channel.id === Number(state.editingChannelId));
      const row = button.closest('.playlist-item');
      const from = Number(row.dataset.playlistIndex);
      const to = from + Number(button.dataset.move);
      if (to >= 0 && to < selected.items.length) {
        const [item] = selected.items.splice(from, 1);
        selected.items.splice(to, 0, item);
        renderChannels();
      }
    }

    if (button.hasAttribute('data-remove')) {
      const selected = state.channels.find((channel) => channel.id === Number(state.editingChannelId));
      selected.items.splice(Number(button.closest('.playlist-item').dataset.playlistIndex), 1);
      renderChannels();
    }

    if (button.dataset.assignDevice) {
      const deviceId = button.dataset.assignDevice;
      const channelId = $(`[data-device-channel="${deviceId}"]`).value;
      await api('/api/assign-device', { method: 'POST', body: JSON.stringify({ deviceId, channelId }) });
      await refreshAll();
      render();
      showToast('Device assigned');
    }

    if (button.dataset.deleteDevice) {
      await deleteDevice(button.dataset.deleteDevice, button.dataset.deviceName);
    }

    if (button.dataset.deleteSchedule && confirm('Delete this schedule?')) {
      await api(`/api/schedules/${button.dataset.deleteSchedule}`, { method: 'DELETE' });
      await refreshAll();
      render();
    }
  } catch (err) {
    showToast(err.message);
  }
});

document.addEventListener('change', async (event) => {
  try {
    if (event.target.id === 'channel-select') {
      state.editingChannelId = Number(event.target.value);
      renderChannels();
    }

    if (event.target.dataset.replace) {
      const form = new FormData();
      form.append('file', event.target.files[0]);
      await api(`/api/content/${event.target.dataset.replace}/replace`, { method: 'POST', body: form });
      await refreshAll();
      render();
      showToast('Content replaced');
    }
  } catch (err) {
    showToast(err.message);
  }
});

function connectAdminSocket() {
  if (connectAdminSocket.ws) connectAdminSocket.ws.close();
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}/ws`);
  connectAdminSocket.ws = ws;
  ws.addEventListener('open', () => {
    $('#socket-dot').classList.add('online');
    $('#socket-status').textContent = 'Live';
    ws.send(JSON.stringify({ type: 'subscribe-admin' }));
  });
  ws.addEventListener('close', () => {
    $('#socket-dot').classList.remove('online');
    $('#socket-status').textContent = 'Offline';
    setTimeout(connectAdminSocket, 3000);
  });
  ws.addEventListener('message', async (event) => {
    const message = JSON.parse(event.data);
    if (message.type === 'devices-updated') {
      state.devices = await api('/api/devices');
      if (state.view === 'devices' || state.view === 'dashboard') render();
    }
  });
}

boot();
