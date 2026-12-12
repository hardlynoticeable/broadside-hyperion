/**
 * BROADSIDE HYPERION — Express 5 HTTP & WebSocket Application Factory
 *
 * Serves static client console assets, /spectate broadcast screen, /api/health endpoint,
 * coordinates low-latency WebSocket messaging, and runs the 60Hz simulation loop
 * with 30Hz state snapshot broadcasting to PC, tablet, and TV clients. Snapshots are sent as
 * deltas against each client's last acknowledged seq (full on connect/resync), and clients with
 * a backed-up socket buffer are skipped and resynced with a full snapshot once they drain.
 */

import express from 'express';
import http from 'http';
import https from 'https';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { GameRoom } from './game-room.js';
import { ensureTlsCredentials } from './tls.js';
import { createFixedStepLoop } from './fixed-step-loop.js';
import { createSnapshotDeltaEncoder, resolveAudienceKey, scopeSnapshotForAudience } from './snapshot-delta.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultPublicDir = path.resolve(__dirname, '../../public');
const sharedDir = path.resolve(__dirname, '../../shared');
const threeBuildDir = path.resolve(__dirname, '../../node_modules/three/build');

/**
 * Returns list of local IPv4 network addresses for LAN party client connection.
 */
export function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push(iface.address);
      }
    }
  }
  return addresses;
}

/**
 * Creates and configures HTTP + WebSocket application server.
 *
 * @param {object} [options={}]
 * @param {number} [options.port=3000]
 * @param {GameRoom} [options.room]
 * @param {boolean} [options.randomizeGrid=true] - random per-match Engineering matrix when app.js creates the room
 * @param {string} [options.publicDir]
 * @param {boolean} [options.listen=true]
 * @param {boolean} [options.autoStartLoop=true]
 * @returns {object} { app, server, wss, room, close }
 */
export function createAppServer(options = {}) {
  const app = express();
  const room = options.room || new GameRoom({ randomizeGrid: options.randomizeGrid !== false });
  const publicDir = options.publicDir || defaultPublicDir;
  const port = options.port !== undefined ? options.port : (process.env.PORT || 3000);

  const httpsOption = options.https !== undefined
    ? options.https
    : (process.env.HTTPS === 'true' || process.env.HTTPS === '1' || Boolean(process.env.SSL_KEY_PATH && process.env.SSL_CERT_PATH));

  let tlsCreds = null;
  let server;
  if (httpsOption) {
    tlsCreds = ensureTlsCredentials(httpsOption, { lanAddresses: getLanAddresses(), env: process.env });
    server = https.createServer({ key: tlsCreds.key, cert: tlsCreds.cert }, app);
  } else {
    server = http.createServer(app);
  }

  app.use(express.json());

  // Serve Three.js vendor library locally
  if (fs.existsSync(threeBuildDir)) {
    app.use('/vendor', express.static(threeBuildDir));
  }

  // Serve shared ES modules (hull registry, etc.) to browser consoles
  if (fs.existsSync(sharedDir)) {
    app.use('/shared', express.static(sharedDir));
  }

  // Static assets from public/
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir, {
      setHeaders(res, filePath) {
        if (path.basename(filePath) === 'sw.js') {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Service-Worker-Allowed', '/');
        } else if (filePath.endsWith('.webmanifest')) {
          res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }));
  }

  // Cinematic Spectator View route
  app.get('/spectate', (req, res) => {
    const spectateFile = path.join(publicDir, 'spectate.html');
    if (fs.existsSync(spectateFile)) {
      return res.sendFile(spectateFile);
    }
    // Fallback diegetic spectator view HTML until Phase 5 client files exist
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>BROADSIDE HYPERION — Cinematic Spectator View</title>
  <style>
    body { background: #0b0f19; color: #38bdf8; font-family: monospace; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    h1 { letter-spacing: 0.2em; font-size: 2rem; margin-bottom: 0.5rem; text-shadow: 0 0 10px #38bdf8; }
    p { color: #94a3b8; font-size: 1rem; }
  </style>
</head>
<body>
  <h1>BROADSIDE HYPERION</h1>
  <p>Cinematic Spectator Broadcast Screen</p>
  <p>Authoritative 60Hz Physics Server Active</p>
</body>
</html>`);
  });

  // Health and LAN status endpoint
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      protocol: tlsCreds ? 'https' : 'http',
      state: room.state,
      playerCount: room.players.size,
      lanAddresses: getLanAddresses(),
    });
  });

  // Music playlist endpoint
  app.get('/api/music', (req, res) => {
    const musicDir = path.join(publicDir, 'music');
    try {
      if (!fs.existsSync(musicDir)) {
        return res.json({ tracks: [] });
      }
      const files = fs.readdirSync(musicDir);
      const audioExtRegex = /\.(mp3|ogg|wav|m4a|webm)$/i;
      const audioFiles = files
        .filter(f => audioExtRegex.test(f))
        .sort((a, b) => a.localeCompare(b));
      res.json({
        tracks: audioFiles.map(f => '/music/' + encodeURIComponent(f)),
      });
    } catch (err) {
      res.json({ tracks: [] });
    }
  });

  // WebSocket Server
  const wss = new WebSocketServer({ server });

  // playerId -> ws, used to deliver per-player room messages (station takeover consent)
  const socketsByPlayer = new Map();
  const flushPlayerMessages = () => {
    for (const { playerId, msg } of room.drainPlayerMessages()) {
      const target = socketsByPlayer.get(playerId);
      if (target && target.readyState === WebSocket.OPEN) {
        target.send(JSON.stringify(msg));
      }
    }
  };

  wss.on('connection', (ws, req) => {
    const playerId = 'player_' + Math.random().toString(36).slice(2, 9);
    ws.playerId = playerId;
    ws.snapshotSeq = null;
    ws.needsFullSnapshot = false;
    socketsByPlayer.set(playerId, ws);

    const isSpectator = Boolean(typeof req?.url === 'string' && req.url.includes('role=spectator'));
    const defaultName = (isSpectator ? 'Spectator_' : 'Crew_') + playerId.slice(-4);

    // Register player
    const player = room.addPlayer(playerId, defaultName, { isSpectator });
    const audienceKey = resolveAudienceKey(player);
    ws.audienceKey = audienceKey;

    const manifest = room.getMatchManifest();
    ws.manifestMatchId = null;

    // Send welcome payload with assigned playerId, match manifest, and initial scoped snapshot
    if (ws.readyState === WebSocket.OPEN) {
      ws.manifestMatchId = manifest.matchId;
      ws.send(JSON.stringify({
        type: 'welcome',
        playerId,
        player,
        musicOwnerId: room.musicOwnerId,
        manifest,
        snapshot: scopeSnapshotForAudience(room.getSnapshot({ drainEvents: false }), audienceKey, { room, slimOtherShips: options.slimOtherShips !== false }),
      }));
    }

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg && msg.type === 'snapshot_resync') {
          ws.needsFullSnapshot = true;
        }
        room.handleClientMessage(ws.playerId, msg);
        flushPlayerMessages();
        if (msg.type === 'register_spectator' || msg.type === 'claim_music') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'music_status',
              musicOwnerId: room.musicOwnerId,
              isMusicOwner: room.musicOwnerId === ws.playerId,
            }));
          }
        }
      } catch (err) {
        // Ignore unparseable client messages
      }
    });

    ws.on('close', () => {
      room.removePlayer(ws.playerId);
      socketsByPlayer.delete(ws.playerId);
      flushPlayerMessages();
    });
  });

  // Audience-scoped delta snapshot broadcast with per-client backpressure (see snapshot-delta.js)
  const audienceEncoders = new Map();
  let lastBroadcastMatchId = null;
  const getAudienceEncoder = (audienceKey) => {
    let enc = audienceEncoders.get(audienceKey);
    if (!enc) {
      enc = createSnapshotDeltaEncoder();
      audienceEncoders.set(audienceKey, enc);
    }
    return enc;
  };
  const maxSnapshotBufferedBytes = options.maxSnapshotBufferedBytes ?? 256 * 1024;
  const broadcastStats = {
    broadcasts: 0,
    fullSent: 0,
    deltaSent: 0,
    skipped: 0,
    lastDeltaBytes: 0,
    lastFullBytes: 0,
  };

  const broadcastSnapshot = () => {
    if (wss.clients.size === 0) return;
    broadcastStats.broadcasts++;
    const manifest = room.getMatchManifest();
    if (lastBroadcastMatchId !== manifest.matchId) {
      audienceEncoders.clear();
      lastBroadcastMatchId = manifest.matchId;
    }
    const fullSnapshot = room.getSnapshot();
    const clientsByAudience = new Map();
    let matchInitJson = null;

    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (client.bufferedAmount > maxSnapshotBufferedBytes) {
        // Slow client: skip this frame and force a full resync once it drains
        client.snapshotSeq = null;
        broadcastStats.skipped++;
        continue;
      }
      if (client.manifestMatchId !== manifest.matchId) {
        if (matchInitJson === null) {
          matchInitJson = JSON.stringify({ type: 'match_init', manifest });
        }
        client.send(matchInitJson);
        client.manifestMatchId = manifest.matchId;
        client.snapshotSeq = null;
      }
      const player = room.players.get(client.playerId);
      const audienceKey = resolveAudienceKey(player);
      if (client.audienceKey !== audienceKey) {
        // Station/role changed: reset client seq so it gets a full snapshot for the new audience
        client.snapshotSeq = null;
        client.audienceKey = audienceKey;
      }
      let group = clientsByAudience.get(audienceKey);
      if (!group) {
        group = [];
        clientsByAudience.set(audienceKey, group);
      }
      group.push(client);
    }

    for (const [audienceKey, group] of clientsByAudience) {
      const scoped = scopeSnapshotForAudience(fullSnapshot, audienceKey, { room, slimOtherShips: options.slimOtherShips !== false });
      const encoded = getAudienceEncoder(audienceKey).encode(scoped);
      for (const client of group) {
        if (!client.needsFullSnapshot && client.snapshotSeq != null && client.snapshotSeq === encoded.baseSeq) {
          client.send(encoded.deltaJson);
          broadcastStats.deltaSent++;
          broadcastStats.lastDeltaBytes = encoded.deltaJson.length;
        } else {
          const fullJson = encoded.getFullJson();
          client.send(fullJson);
          broadcastStats.fullSent++;
          broadcastStats.lastFullBytes = fullJson.length;
        }
        client.snapshotSeq = encoded.seq;
        client.needsFullSnapshot = false;
      }
    }
  };

  const getBroadcastStats = () => ({ ...broadcastStats });

  // 60Hz Authoritative Simulation Loop on real elapsed time (see fixed-step-loop.js)
  let simLoop = null;
  let tickCounter = 0;
  let broadcastDue = false;

  const startLoop = () => {
    if (simLoop) return;
    simLoop = createFixedStepLoop({
      onTick() {
        room.step(1 / 60);
        flushPlayerMessages();
        tickCounter++;

        // Snapshot at 30Hz (every 2 simulation ticks); sent once per pump, after all ticks
        if (tickCounter % 2 === 0) {
          broadcastDue = true;
        }
      },
      onAfterTicks() {
        if (broadcastDue) {
          broadcastDue = false;
          broadcastSnapshot();
        }
      },
    });
    simLoop.start();
  };

  if (options.autoStartLoop !== false) {
    startLoop();
  }

  // Listen if requested
  if (options.listen !== false) {
    server.listen(port);
  }

  /**
   * Gracefully tears down WebSocket server, HTTP server, and simulation loop.
   */
  const close = () => {
    return new Promise((resolve) => {
      if (simLoop) {
        simLoop.stop();
        simLoop = null;
      }
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch (e) {
          // ignore
        }
      }
      wss.close(() => {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close(() => {
          resolve();
        });
      });
    });
  };

  return {
    app,
    server,
    wss,
    room,
    startLoop,
    broadcastSnapshot,
    getBroadcastStats,
    close,
    protocol: tlsCreds ? 'https' : 'http',
    tls: tlsCreds || null,
  };
}
