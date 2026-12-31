const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PUBLIC_DIR = path.join(__dirname, 'public');
const TMP_DIR = path.join(os.tmpdir(), 'squeezebox-video');
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB safety limit
const STALE_TMP_MS = 60 * 60 * 1000; // 1 hour

if (!fs.existsSync(TMP_DIR)) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

// Prefer bundled ffmpeg-static / ffprobe-static (including app.asar.unpacked) when installed
function resolveBinary(pkgName, fallbackCmd) {
  try {
    let resolved = require(pkgName);
    if (resolved && typeof resolved.path === 'string') resolved = resolved.path;
    if (typeof resolved === 'string') {
      const unpacked = resolved.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
      if (fs.existsSync(unpacked)) return unpacked;
      if (fs.existsSync(resolved)) return resolved;
    }
  } catch (_) {}
  return fallbackCmd;
}

const FFMPEG_BIN = resolveBinary('ffmpeg-static', 'ffmpeg');
const FFPROBE_BIN = resolveBinary('ffprobe-static', 'ffprobe');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN'
};

// Active jobs registry for SSE progress, cancel, and clean shutdown
const jobs = new Map();

function sanitizeExt(name) {
  const ext = path.extname(name || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  return ext && ext.length <= 8 ? ext : '.mp4';
}

function safeUnlink(filePath) {
  if (!filePath) return;
  fs.unlink(filePath, () => {});
}

function cleanupJobFiles(job) {
  if (!job) return;
  safeUnlink(job.tmpIn);
  safeUnlink(job.tmpOut);
  if (job.passLogPrefix) {
    safeUnlink(`${job.passLogPrefix}-0.log`);
    safeUnlink(`${job.passLogPrefix}-0.log.mbtree`);
  }
}

function cleanupStaleTempFiles() {
  const now = Date.now();
  fs.readdir(TMP_DIR, (err, entries) => {
    if (err) return;
    for (const entry of entries) {
      const full = path.join(TMP_DIR, entry);
      fs.stat(full, (statErr, stat) => {
        if (!statErr && stat.isFile() && now - stat.mtimeMs > STALE_TMP_MS) {
          safeUnlink(full);
        }
      });
    }
  });
}

function runCommand(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr || `${cmd} exited with code ${code}`));
    });
  });
}

async function probeVideo(filePath) {
  const args = [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath
  ];
  const { stdout } = await runCommand(FFPROBE_BIN, args);
  const info = JSON.parse(stdout);
  const vStream = (info.streams || []).find((s) => s.codec_type === 'video') || {};
  const aStream = (info.streams || []).find((s) => s.codec_type === 'audio');
  const duration = parseFloat(info.format?.duration || vStream.duration || 0) || 0;
  const size = parseInt(info.format?.size || fs.statSync(filePath).size, 10) || 0;

  let fps = 0;
  if (vStream.r_frame_rate && vStream.r_frame_rate.includes('/')) {
    const [n, d] = vStream.r_frame_rate.split('/').map(Number);
    if (d > 0) fps = Math.round((n / d) * 10) / 10;
  }

  return {
    duration,
    size,
    width: vStream.width || 0,
    height: vStream.height || 0,
    codec: vStream.codec_name || 'unknown',
    fps,
    hasAudio: Boolean(aStream),
    audioCodec: aStream?.codec_name || null
  };
}

function saveRequestBodyToFile(req, destPath, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    let written = 0;
    const ws = fs.createWriteStream(destPath);
    req.on('data', (chunk) => {
      written += chunk.length;
      if (written > maxBytes) {
        req.destroy();
        ws.destroy();
        safeUnlink(destPath);
        reject(new Error('File exceeds 1 GB local safety limit.'));
      }
    });
    req.pipe(ws);
    ws.on('finish', () => {
      if (written === 0) {
        safeUnlink(destPath);
        reject(new Error('Uploaded file is empty.'));
      } else {
        resolve(written);
      }
    });
    ws.on('error', (err) => {
      safeUnlink(destPath);
      reject(err);
    });
    req.on('error', (err) => {
      ws.destroy();
      safeUnlink(destPath);
      reject(err);
    });
  });
}

function formatReadableCmd(args) {
  return 'ffmpeg ' + args.map((a) => {
    if (a.includes(TMP_DIR)) return `<file${path.extname(a)}>`;
    return /\s/.test(a) ? `"${a}"` : a;
  }).join(' ');
}

function buildScaleFilter(maxHeight) {
  const h = Number(maxHeight);
  if (!h || h <= 0) return null;
  return `scale=-2:'min(${h},ih)'`;
}

function makeOutputName(origName, mode, ext) {
  const base = path.basename(origName || 'video', path.extname(origName || 'video'))
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'video';
  const suffix = mode === 'compress' ? 'squeezed' : mode === 'trim' ? 'trimmed' : 'converted';
  return `${base}-${suffix}${ext}`;
}

function buildPlan({ mode, params, meta, tmpIn, tmpOutId, passLogPrefix }) {
  const duration = Math.max(meta.duration || 1, 0.25);

  if (mode === 'compress') {
    const targetMb = Math.max(0.5, Math.min(2000, parseFloat(params.get('targetMb') || '25')));
    const maxHeight = parseInt(params.get('maxHeight') || '0', 10) || 0;
    const audioBitrateKbps = meta.hasAudio ? (targetMb <= 8 ? 64 : targetMb <= 16 ? 96 : 128) : 0;

    // 8% safety margin keeps container overhead under target MB
    const totalBits = targetMb * 0.92 * 1024 * 1024 * 8;
    const totalKbps = totalBits / duration / 1000;
    const videoKbps = Math.max(80, Math.floor(totalKbps - audioBitrateKbps));
    const scaleFilter = buildScaleFilter(maxHeight);
    const vfArgs = scaleFilter ? ['-vf', scaleFilter] : [];
    const tmpOut = path.join(TMP_DIR, `out-${tmpOutId}.mp4`);
    const nullOut = process.platform === 'win32' ? 'NUL' : '/dev/null';
    const audioArgs = meta.hasAudio ? ['-c:a', 'aac', '-b:a', `${audioBitrateKbps}k`] : ['-an'];

    const pass1Args = [
      '-y', '-i', tmpIn, ...vfArgs,
      '-c:v', 'libx264', '-preset', 'fast', '-b:v', `${videoKbps}k`,
      '-pass', '1', '-passlogfile', passLogPrefix, '-an', '-f', 'mp4', nullOut
    ];
    const pass2Args = [
      '-y', '-i', tmpIn, ...vfArgs,
      '-c:v', 'libx264', '-preset', 'fast', '-b:v', `${videoKbps}k`,
      '-pass', '2', '-passlogfile', passLogPrefix, '-movflags', '+faststart',
      ...audioArgs, tmpOut
    ];

    return {
      tmpOut,
      outExt: '.mp4',
      outMime: 'video/mp4',
      targetDuration: duration,
      passes: [
        { label: 'Pass 1 of 2 · Analyzing', args: pass1Args, weightStart: 0, weightSpan: 45 },
        { label: 'Pass 2 of 2 · Compressing', args: pass2Args, weightStart: 45, weightSpan: 55 }
      ],
      readableCmd: formatReadableCmd(pass2Args)
    };
  }

  if (mode === 'trim') {
    const start = Math.max(0, parseFloat(params.get('start') || '0'));
    const endParam = parseFloat(params.get('end') || String(duration));
    const end = Math.min(duration, Math.max(start + 0.1, endParam));
    const clipDuration = Math.max(0.1, end - start);
    const exact = params.get('exact') !== '0';
    const tmpOut = path.join(TMP_DIR, `out-${tmpOutId}.mp4`);

    const args = exact
      ? ['-y', '-ss', start.toFixed(2), '-i', tmpIn, '-t', clipDuration.toFixed(2),
         '-c:v', 'libx264', '-preset', 'fast', '-crf', '22',
         ...(meta.hasAudio ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']),
         '-movflags', '+faststart', tmpOut]
      : ['-y', '-ss', start.toFixed(2), '-i', tmpIn, '-t', clipDuration.toFixed(2),
         '-c', 'copy', '-movflags', '+faststart', tmpOut];

    return {
      tmpOut,
      outExt: '.mp4',
      outMime: 'video/mp4',
      targetDuration: clipDuration,
      passes: [{ label: exact ? 'Trimming clip' : 'Instant stream copy', args, weightStart: 0, weightSpan: 100 }],
      readableCmd: formatReadableCmd(args)
    };
  }

  if (mode === 'convert') {
    const format = (params.get('format') || 'mp4').toLowerCase();
    const maxHeight = parseInt(params.get('maxHeight') || '0', 10) || 0;
    const scaleFilter = buildScaleFilter(maxHeight);

    if (format === 'gif') {
      const tmpOut = path.join(TMP_DIR, `out-${tmpOutId}.gif`);
      const gifW = maxHeight === 480 ? 480 : maxHeight === 720 ? 640 : 480;
      const gifDuration = Math.min(duration, 20);
      const filter = `fps=12,scale=${gifW}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer`;
      const args = ['-y', '-i', tmpIn, '-t', gifDuration.toFixed(2), '-vf', filter, tmpOut];
      return {
        tmpOut, outExt: '.gif', outMime: 'image/gif', targetDuration: gifDuration,
        passes: [{ label: 'Creating GIF', args, weightStart: 0, weightSpan: 100 }],
        readableCmd: formatReadableCmd(args)
      };
    }

    if (format === 'mp3') {
      const tmpOut = path.join(TMP_DIR, `out-${tmpOutId}.mp3`);
      const args = ['-y', '-i', tmpIn, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', tmpOut];
      return {
        tmpOut, outExt: '.mp3', outMime: 'audio/mpeg', targetDuration: duration,
        passes: [{ label: 'Extracting MP3 audio', args, weightStart: 0, weightSpan: 100 }],
        readableCmd: formatReadableCmd(args)
      };
    }

    if (format === 'webm') {
      const tmpOut = path.join(TMP_DIR, `out-${tmpOutId}.webm`);
      const vfArgs = scaleFilter ? ['-vf', scaleFilter] : [];
      const args = [
        '-y', '-i', tmpIn, ...vfArgs,
        '-c:v', 'libvpx-vp9', '-crf', '34', '-b:v', '0', '-cpu-used', '4', '-row-mt', '1',
        ...(meta.hasAudio ? ['-c:a', 'libopus', '-b:a', '96k'] : ['-an']),
        tmpOut
      ];
      return {
        tmpOut, outExt: '.webm', outMime: 'video/webm', targetDuration: duration,
        passes: [{ label: 'Encoding WebM', args, weightStart: 0, weightSpan: 100 }],
        readableCmd: formatReadableCmd(args)
      };
    }

    const tmpOut = path.join(TMP_DIR, `out-${tmpOutId}.mp4`);
    const vfArgs = scaleFilter ? ['-vf', scaleFilter] : [];
    const args = [
      '-y', '-i', tmpIn, ...vfArgs,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-movflags', '+faststart',
      ...(meta.hasAudio ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']),
      tmpOut
    ];
    return {
      tmpOut, outExt: '.mp4', outMime: 'video/mp4', targetDuration: duration,
      passes: [{ label: 'Encoding MP4', args, weightStart: 0, weightSpan: 100 }],
      readableCmd: formatReadableCmd(args)
    };
  }

  throw new Error(`Unsupported mode: ${mode}`);
}

function sendJson(res, status, data) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function broadcastJob(job, eventData) {
  job.lastEvent = eventData;
  const payload = `data: ${JSON.stringify(eventData)}\n\n`;
  for (const client of job.clients) {
    try { client.write(payload); } catch (_) {}
  }
}

function runFfmpegPass(job, pass, targetDuration) {
  return new Promise((resolve, reject) => {
    if (job.cancelled) return reject(new Error('Cancelled by user.'));

    const fullArgs = ['-progress', 'pipe:1', '-nostats', ...pass.args];
    const proc = spawn(FFMPEG_BIN, fullArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    job.proc = proc;

    let stderr = '';
    let buf = '';
    let currentSpeed = '';

    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      let outTimeUs = null;

      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        const eq = line.indexOf('=');
        if (eq === -1) continue;
        const k = line.slice(0, eq);
        const v = line.slice(eq + 1);
        if (k === 'out_time_us' || k === 'out_time_ms') {
          const parsed = parseInt(v, 10);
          if (Number.isFinite(parsed) && parsed >= 0) outTimeUs = parsed;
        } else if (k === 'speed' && v && v !== 'N/A') {
          currentSpeed = v;
        }
      }

      if (outTimeUs !== null && targetDuration > 0) {
        const frac = Math.min(1, outTimeUs / (targetDuration * 1_000_000));
        const percent = Math.min(99, Math.max(1, Math.round(pass.weightStart + frac * pass.weightSpan)));
        const elapsedMs = Date.now() - job.startedAt;
        const etaSec = percent > 4 ? Math.max(0, Math.round(((elapsedMs / percent) * (100 - percent)) / 1000)) : null;

        broadcastJob(job, {
          status: 'running',
          stage: pass.label,
          percent,
          elapsedMs,
          etaSec,
          speed: currentSpeed || null
        });
      }
    });

    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (err) => {
      job.proc = null;
      reject(err);
    });
    proc.on('close', (code) => {
      job.proc = null;
      if (job.cancelled) return reject(new Error('Cancelled by user.'));
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-800) || `Processing exited with code ${code}`));
    });
  });
}

async function handleApiHealth(res) {
  let ffmpegOk = false;
  let ffprobeOk = false;
  let version = '';
  try {
    const out = await runCommand(FFMPEG_BIN, ['-version']);
    ffmpegOk = true;
    version = (out.stdout.split('\n')[0] || '').trim();
  } catch (_) {}
  try {
    await runCommand(FFPROBE_BIN, ['-version']);
    ffprobeOk = true;
  } catch (_) {}

  sendJson(res, 200, {
    ok: ffmpegOk && ffprobeOk,
    ffmpegOk,
    ffprobeOk,
    version,
    bundled: FFMPEG_BIN !== 'ffmpeg'
  });
}

async function handleApiProbe(req, res) {
  const origName = decodeURIComponent(req.headers['x-file-name'] || 'video.mp4');
  const tmpIn = path.join(TMP_DIR, `probe-${crypto.randomUUID()}${sanitizeExt(origName)}`);
  try {
    await saveRequestBodyToFile(req, tmpIn);
    const meta = await probeVideo(tmpIn);
    sendJson(res, 200, { ok: true, ...meta });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  } finally {
    safeUnlink(tmpIn);
  }
}

async function handleCreateJob(req, res, urlObj) {
  const id = crypto.randomUUID();
  const mode = urlObj.searchParams.get('mode') || 'compress';
  const origName = decodeURIComponent(req.headers['x-file-name'] || 'video.mp4');
  const tmpIn = path.join(TMP_DIR, `in-${id}${sanitizeExt(origName)}`);
  const passLogPrefix = path.join(TMP_DIR, `pass-${id}`);

  const job = {
    id,
    mode,
    origName,
    tmpIn,
    tmpOut: null,
    outMime: 'video/mp4',
    outName: 'output.mp4',
    passLogPrefix,
    originalSize: 0,
    startedAt: Date.now(),
    status: 'queued',
    cancelled: false,
    proc: null,
    clients: new Set(),
    lastEvent: { status: 'queued', stage: 'Preparing video…', percent: 0 }
  };

  try {
    job.originalSize = await saveRequestBodyToFile(req, tmpIn);
    const meta = await probeVideo(tmpIn);
    const plan = buildPlan({ mode, params: urlObj.searchParams, meta, tmpIn, tmpOutId: id, passLogPrefix });

    job.tmpOut = plan.tmpOut;
    job.outMime = plan.outMime;
    job.outName = makeOutputName(origName, mode, plan.outExt);
    job.readableCmd = plan.readableCmd;
    jobs.set(id, job);

    // Return job ID immediately; run FFmpeg asynchronously and stream progress via SSE
    sendJson(res, 202, { ok: true, jobId: id, outputName: job.outName });

    (async () => {
      try {
        job.status = 'running';
        broadcastJob(job, { status: 'running', stage: plan.passes[0].label, percent: 2, elapsedMs: 0, etaSec: null, speed: null });
        for (const pass of plan.passes) {
          await runFfmpegPass(job, pass, plan.targetDuration);
        }
        const outStat = fs.statSync(job.tmpOut);
        const elapsedMs = Date.now() - job.startedAt;
        job.outputSize = outStat.size;
        job.elapsedMs = elapsedMs;
        job.status = 'done';

        broadcastJob(job, {
          status: 'done',
          stage: 'Complete',
          percent: 100,
          elapsedMs,
          etaSec: 0,
          result: {
            jobId: id,
            outputName: job.outName,
            outputMime: job.outMime,
            originalSize: job.originalSize,
            outputSize: outStat.size,
            elapsedMs,
            command: job.readableCmd,
            downloadUrl: `/api/jobs/${id}/download`
          }
        });

        // Auto-expire unclaimed results after 10 minutes
        job.expireTimer = setTimeout(() => {
          cleanupJobFiles(job);
          jobs.delete(id);
        }, 10 * 60 * 1000);
        job.expireTimer.unref();
      } catch (err) {
        if (job.cancelled) {
          job.status = 'cancelled';
          broadcastJob(job, { status: 'cancelled', stage: 'Cancelled', percent: 0 });
        } else {
          job.status = 'error';
          broadcastJob(job, { status: 'error', error: err.message });
        }
        cleanupJobFiles(job);
        const delTimer = setTimeout(() => jobs.delete(id), 60 * 1000);
        delTimer.unref();
      }
    })();
  } catch (err) {
    cleanupJobFiles(job);
    sendJson(res, 400, { ok: false, error: err.message });
  }
}

function handleJobEvents(req, res, jobId) {
  const job = jobs.get(jobId);
  if (!job) return sendJson(res, 404, { ok: false, error: 'Job not found.' });

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive'
  });
  res.write(`data: ${JSON.stringify(job.lastEvent)}\n\n`);
  job.clients.add(res);

  req.on('close', () => {
    job.clients.delete(res);
  });
}

function handleJobCancel(res, jobId) {
  const job = jobs.get(jobId);
  if (!job) return sendJson(res, 404, { ok: false, error: 'Job not found.' });

  job.cancelled = true;
  if (job.expireTimer) clearTimeout(job.expireTimer);
  if (job.proc) {
    try { job.proc.kill('SIGTERM'); } catch (_) {}
    const procRef = job.proc;
    setTimeout(() => {
      try { if (!procRef.killed) procRef.kill('SIGKILL'); } catch (_) {}
    }, 1000).unref();
  }
  job.status = 'cancelled';
  broadcastJob(job, { status: 'cancelled', stage: 'Cancelled', percent: 0 });
  cleanupJobFiles(job);
  sendJson(res, 200, { ok: true, cancelled: true });
}

function handleJobDownload(res, jobId) {
  const job = jobs.get(jobId);
  if (!job || job.status !== 'done' || !job.tmpOut || !fs.existsSync(job.tmpOut)) {
    return sendJson(res, 404, { ok: false, error: 'Output file not ready or already removed.' });
  }
  if (job.expireTimer) clearTimeout(job.expireTimer);

  const stat = fs.statSync(job.tmpOut);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': job.outMime,
    'Content-Length': stat.size,
    'Content-Disposition': `attachment; filename="${job.outName}"`,
    'X-Output-Name': job.outName,
    'X-Original-Size': String(job.originalSize),
    'X-Output-Size': String(stat.size),
    'X-Elapsed-Ms': String(job.elapsedMs || 0),
    'X-Ffmpeg-Command': job.readableCmd || '',
    'Cache-Control': 'no-store'
  });

  const rs = fs.createReadStream(job.tmpOut);
  rs.pipe(res);
  rs.on('close', () => {
    // Wait briefly in case browser preview fetches alongside download
    setTimeout(() => {
      cleanupJobFiles(job);
      jobs.delete(jobId);
    }, 5000).unref();
  });
}

// Backward-compatible direct synchronous endpoint
async function handleApiProcess(req, res, urlObj) {
  const startedAt = Date.now();
  const id = crypto.randomUUID();
  const mode = urlObj.searchParams.get('mode') || 'compress';
  const origName = decodeURIComponent(req.headers['x-file-name'] || 'video.mp4');
  const tmpIn = path.join(TMP_DIR, `in-${id}${sanitizeExt(origName)}`);
  const passLogPrefix = path.join(TMP_DIR, `pass-${id}`);
  const job = { id, tmpIn, tmpOut: null, passLogPrefix, startedAt, cancelled: false, clients: new Set(), proc: null };

  try {
    const originalSize = await saveRequestBodyToFile(req, tmpIn);
    const meta = await probeVideo(tmpIn);
    const plan = buildPlan({ mode, params: urlObj.searchParams, meta, tmpIn, tmpOutId: id, passLogPrefix });
    job.tmpOut = plan.tmpOut;

    for (const pass of plan.passes) {
      await runFfmpegPass(job, pass, plan.targetDuration);
    }
    const outStat = fs.statSync(plan.tmpOut);
    const outputName = makeOutputName(origName, mode, plan.outExt);

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': plan.outMime,
      'Content-Length': outStat.size,
      'Content-Disposition': `attachment; filename="${outputName}"`,
      'X-Output-Name': outputName,
      'X-Original-Size': String(originalSize),
      'X-Output-Size': String(outStat.size),
      'X-Elapsed-Ms': String(Date.now() - startedAt),
      'X-Ffmpeg-Command': plan.readableCmd,
      'Cache-Control': 'no-store'
    });
    const rs = fs.createReadStream(plan.tmpOut);
    rs.pipe(res);
    rs.on('close', () => cleanupJobFiles(job));
    rs.on('error', () => cleanupJobFiles(job));
  } catch (err) {
    cleanupJobFiles(job);
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

function serveNotFound(res) {
  const nf = path.join(PUBLIC_DIR, '404.html');
  if (fs.existsSync(nf)) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(nf).pipe(res);
  } else {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
}

function serveStatic(req, res, urlPath) {
  let relPath = urlPath === '/' ? '/index.html' : urlPath;
  relPath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(PUBLIC_DIR, relPath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) return serveNotFound(res);
    const ext = path.extname(fullPath).toLowerCase();
    const cache = ['.woff2', '.png', '.ico', '.svg'].includes(ext)
      ? 'public, max-age=604800'
      : 'no-cache';
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cache
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

function killAllActiveJobs() {
  for (const job of jobs.values()) {
    job.cancelled = true;
    if (job.expireTimer) clearTimeout(job.expireTimer);
    if (job.proc) {
      try { job.proc.kill('SIGKILL'); } catch (_) {}
    }
    cleanupJobFiles(job);
  }
  jobs.clear();
}

function startServer(port = process.env.PORT || 4173) {
  cleanupStaleTempFiles();

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const p = urlObj.pathname;

      if (p === '/api/health' && req.method === 'GET') return handleApiHealth(res);
      if (p === '/api/probe' && req.method === 'POST') return handleApiProbe(req, res);
      if (p === '/api/process' && req.method === 'POST') return handleApiProcess(req, res, urlObj);
      if (p === '/api/jobs' && req.method === 'POST') return handleCreateJob(req, res, urlObj);

      const mEvents = p.match(/^\/api\/jobs\/([a-f0-9-]+)\/events$/);
      if (mEvents && req.method === 'GET') return handleJobEvents(req, res, mEvents[1]);

      const mDownload = p.match(/^\/api\/jobs\/([a-f0-9-]+)\/download$/);
      if (mDownload && req.method === 'GET') return handleJobDownload(res, mDownload[1]);

      const mCancel = p.match(/^\/api\/jobs\/([a-f0-9-]+)$/);
      if (mCancel && req.method === 'DELETE') return handleJobCancel(res, mCancel[1]);

      return serveStatic(req, res, p);
    });

    const origClose = server.close.bind(server);
    server.close = (cb) => {
      killAllActiveJobs();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      return origClose(cb);
    };

    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      console.log(`SqueezeBox ready at http://127.0.0.1:${addr.port}`);
      resolve({ server, port: addr.port });
    });
  });
}

if (require.main === module) {
  startServer();
  process.on('SIGINT', () => { killAllActiveJobs(); process.exit(0); });
  process.on('SIGTERM', () => { killAllActiveJobs(); process.exit(0); });
}

module.exports = { startServer, killAllActiveJobs };
