# ScreenMint

ScreenMint is a lightweight digital signage MVP for restaurants, retail stores, gyms, salons, clinics, and small businesses. It runs as one Node.js process with Express, SQLite, vanilla HTML/CSS/JavaScript, WebSockets, a PWA player, a service worker, and IndexedDB media caching.

## What Is Included

- CMS dashboard at `/cms/`
- Signage player at `/player/`
- JWT authentication with hashed passwords
- SQLite schema in `schema.sql`
- Uploads for JPG, PNG, WEBP, MP4, WEBM, and local HTML files
- Optional web URL content
- Channels as looping playlists
- Device pairing with a 6-digit code over WebSockets
- Device assignment and status monitoring
- Channel schedules by date and time
- Offline player playback using IndexedDB cached playlists and media
- PWA manifest and service worker
- Docker and docker-compose setup

## Folder Structure

```text
.
├── data/
├── public/
│   ├── cms/
│   │   ├── app.js
│   │   ├── index.html
│   │   └── styles.css
│   └── player/
│       ├── app.js
│       ├── icon.svg
│       ├── index.html
│       ├── manifest.json
│       ├── service-worker.js
│       └── styles.css
├── uploads/
│   ├── html/
│   ├── images/
│   └── videos/
├── Dockerfile
├── docker-compose.yml
├── package.json
├── schema.sql
└── server.js
```

## Quick Start

```bash
npm install
npm start
```

Open:

- CMS: `http://localhost:3000/cms/`
- Player: `http://localhost:3000/player/`

Default development login:

- Email: `admin@screenmint.local`
- Password: `changeme123`

Change these before using the app outside local development.

## Environment Variables

Copy `.env.example` into your deployment environment and set real values:

```text
PORT=3000
DB_PATH=./data/screenmint.db
JWT_SECRET=replace-with-a-long-random-secret
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=replace-this-password
MAX_UPLOAD_MB=250
COOKIE_SECURE=false
```

Set `COOKIE_SECURE=true` when serving the CMS over HTTPS.

## Docker

```bash
docker compose up -d --build
```

The compose file mounts:

- `./data` for SQLite
- `./uploads` for media files

## Device Pairing Flow

1. Open `/player/` on the TV browser.
2. The player creates a device record and displays a 6-digit code.
3. In the CMS, open Device Management.
4. Enter the code and a device name.
5. Assign a channel to the device.
6. The player receives the pairing and playlist update over WebSockets.

## Offline Playback Flow

1. The player fetches `/api/playlist/:deviceId`.
2. It downloads all same-origin media files from the playlist.
3. It stores the playlist and media blobs in IndexedDB.
4. Playback uses cached blobs whenever available.
5. If the network drops, the current cached playlist continues looping.
6. When the network returns, the player syncs the latest playlist and media.

External web URLs are supported, but offline playback for third-party URLs depends on the remote site and browser behavior. Uploaded images, videos, and HTML files are the reliable offline path.

## API Summary

Authentication:

- `POST /api/login`
- `POST /api/logout`
- `GET /api/me`

Content:

- `POST /api/upload`
- `GET /api/content`
- `POST /api/content/:id/replace`
- `DELETE /api/content/:id`

Channels:

- `GET /api/channels`
- `POST /api/channels`
- `PUT /api/channels/:id`
- `DELETE /api/channels/:id`

Devices:

- `GET /api/devices`
- `POST /api/pair-device`
- `POST /api/assign-device`
- `DELETE /api/devices/:deviceId`

Schedules:

- `GET /api/schedules`
- `POST /api/schedules`
- `DELETE /api/schedules/:id`

Playlist:

- `GET /api/playlist/:deviceId`

## VPS Deployment Notes

For a small VPS with less than 512 MB RAM:

1. Use Node.js 20 LTS.
2. Put the app behind Caddy or Nginx with HTTPS.
3. Keep SQLite and uploads on persistent disk.
4. Set a real `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.
5. Set `COOKIE_SECURE=true` after HTTPS is active.
6. Use a process manager such as systemd, PM2, or Docker restart policy.
7. Back up `data/screenmint.db` and `uploads/`.

Example Nginx reverse proxy:

```nginx
server {
  server_name signage.example.com;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
  }
}
```

## Production Checklist

- Change the default admin credentials.
- Use HTTPS.
- Set a long random JWT secret.
- Restrict upload size to what your VPS can handle.
- Back up SQLite and uploads.
- Keep videos web-optimized for browser playback.
- Prefer uploaded content over external URLs for guaranteed offline playback.
