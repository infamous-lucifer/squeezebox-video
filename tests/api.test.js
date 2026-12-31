const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { startServer } = require('../server');

const ROOT = path.resolve(__dirname, '..');
let server;
let baseUrl;
let sampleVideoBuf;
const samplePath = path.join(os.tmpdir(), 'sb-test-fixture.mp4');

async function waitForJobDone(jobId) {
  const res = await fetch(`${baseUrl}/api/jobs/${jobId}/events`);
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const seenPercents = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const chunks = buf.split('\n\n');
    buf = chunks.pop() || '';
    for (const chunk of chunks) {
      const line = chunk.trim();
      if (!line.startsWith('data:')) continue;
      const data = JSON.parse(line.slice(5).trim());
      if (typeof data.percent === 'number') seenPercents.push(data.percent);
      if (data.status === 'done') return { result: data.result, seenPercents };
      if (data.status === 'error') throw new Error(data.error);
      if (data.status === 'cancelled') return { cancelled: true, seenPercents };
    }
  }
  throw new Error('SSE stream ended before job completed');
}

before(async () => {
  const ff = spawnSync('ffmpeg', [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc=duration=4:size=640x360:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    samplePath
  ], { stdio: 'ignore' });
  assert.equal(ff.status, 0, 'Failed generating test video fixture');
  sampleVideoBuf = fs.readFileSync(samplePath);

  const started = await startServer(0);
  server = started.server;
  baseUrl = `http://127.0.0.1:${started.port}`;
});

after(() => {
  if (server) server.close();
  if (fs.existsSync(samplePath)) fs.unlinkSync(samplePath);
});

test('GET /api/health reports ffmpeg & ffprobe ready', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.ffmpegOk, true);
  assert.equal(json.ffprobeOk, true);
});

test('GET / serves full SEO/OG/CSP metadata and zero Google Fonts CDN refs', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /property="og:image"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /rel="manifest" href="\.\/site\.webmanifest"/);
  assert.match(html, /http-equiv="Content-Security-Policy"/);
  assert.match(html, /href="\.\/fonts\/fonts\.css"/);
  assert.doesNotMatch(html, /fonts\.googleapis\.com/);
  assert.doesNotMatch(html, /fonts\.gstatic\.com/);
});

test('All brand icons, fonts, manifest, robots, sitemap exist and serve cleanly', async () => {
  const expected = [
    ['/favicon.svg', 'image/svg+xml'],
    ['/favicon.ico', 'image/x-icon'],
    ['/apple-touch-icon.png', 'image/png'],
    ['/icon-192.png', 'image/png'],
    ['/icon-512.png', 'image/png'],
    ['/icon-maskable-512.png', 'image/png'],
    ['/og-preview.png', 'image/png'],
    ['/site.webmanifest', 'application/manifest+json'],
    ['/robots.txt', 'text/plain'],
    ['/sitemap.xml', 'application/xml'],
    ['/fonts/fonts.css', 'text/css'],
    ['/fonts/fredoka-500-latin.woff2', 'font/woff2'],
    ['/fonts/nunito-sans-400-latin.woff2', 'font/woff2']
  ];
  for (const [urlPath, expectedMime] of expected) {
    const res = await fetch(`${baseUrl}${urlPath}`);
    assert.equal(res.status, 200, `Missing ${urlPath}`);
    const ct = res.headers.get('content-type') || '';
    assert.ok(ct.includes(expectedMime), `Wrong MIME for ${urlPath}: got ${ct}, expected ${expectedMime}`);
    const buf = await res.arrayBuffer();
    assert.ok(buf.byteLength > 0, `Empty asset ${urlPath}`);
  }
  // Verify desktop build icons exist on disk
  for (const p of ['build/icon.png', 'build/icon.ico', 'build/icon.icns']) {
    assert.ok(fs.existsSync(path.join(ROOT, p)), `Missing ${p}`);
  }
});

test('GET /does-not-exist returns styled 404 page', async () => {
  const res = await fetch(`${baseUrl}/does-not-exist`);
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.match(html, /Clip not found/);
});

test('POST /api/probe inspects video metadata accurately', async () => {
  const res = await fetch(`${baseUrl}/api/probe`, {
    method: 'POST',
    headers: { 'X-File-Name': 'sample.mp4' },
    body: sampleVideoBuf
  });
  assert.equal(res.status, 200);
  const meta = await res.json();
  assert.equal(meta.ok, true);
  assert.equal(meta.width, 640);
  assert.equal(meta.height, 360);
  assert.equal(meta.hasAudio, true);
  assert.ok(meta.duration >= 3.8 && meta.duration <= 4.2);
});

test('POST /api/probe rejects empty payload cleanly', async () => {
  const res = await fetch(`${baseUrl}/api/probe`, {
    method: 'POST',
    headers: { 'X-File-Name': 'empty.mp4' },
    body: Buffer.alloc(0)
  });
  assert.equal(res.status, 400);
});

test('Job API compresses with real progress events and downloads output', async () => {
  const created = await (await fetch(`${baseUrl}/api/jobs?mode=compress&targetMb=1&maxHeight=360`, {
    method: 'POST',
    headers: { 'X-File-Name': 'clip.mp4' },
    body: sampleVideoBuf
  })).json();
  assert.equal(created.ok, true);
  const { result, seenPercents } = await waitForJobDone(created.jobId);
  assert.ok(seenPercents.includes(100), 'Expected 100% completion event');
  assert.ok(result.outputSize > 0);
  assert.match(result.outputName, /clip-squeezed\.mp4/);

  const dl = await fetch(`${baseUrl}${result.downloadUrl}`);
  assert.equal(dl.status, 200);
  const outBuf = await dl.arrayBuffer();
  assert.equal(outBuf.byteLength, result.outputSize);
});

test('Job API trims and converts GIF & MP3 accurately', async () => {
  const trimCreated = await (await fetch(`${baseUrl}/api/jobs?mode=trim&start=0.5&end=2.0&exact=1`, {
    method: 'POST',
    headers: { 'X-File-Name': 'cut.mp4' },
    body: sampleVideoBuf
  })).json();
  const trimDone = await waitForJobDone(trimCreated.jobId);
  assert.match(trimDone.result.outputName, /cut-trimmed\.mp4/);
  assert.ok(trimDone.result.outputSize > 0);

  const gifCreated = await (await fetch(`${baseUrl}/api/jobs?mode=convert&format=gif`, {
    method: 'POST',
    headers: { 'X-File-Name': 'loop.mp4' },
    body: sampleVideoBuf
  })).json();
  const gifDone = await waitForJobDone(gifCreated.jobId);
  assert.match(gifDone.result.outputName, /loop-converted\.gif/);
  assert.equal(gifDone.result.outputMime, 'image/gif');

  const mp3Created = await (await fetch(`${baseUrl}/api/jobs?mode=convert&format=mp3`, {
    method: 'POST',
    headers: { 'X-File-Name': 'song.mp4' },
    body: sampleVideoBuf
  })).json();
  const mp3Done = await waitForJobDone(mp3Created.jobId);
  assert.match(mp3Done.result.outputName, /song-converted\.mp3/);
  assert.equal(mp3Done.result.outputMime, 'audio/mpeg');
});

test('DELETE /api/jobs/:id cancels an active job cleanly', async () => {
  const created = await (await fetch(`${baseUrl}/api/jobs?mode=convert&format=webm`, {
    method: 'POST',
    headers: { 'X-File-Name': 'slow.mp4' },
    body: sampleVideoBuf
  })).json();
  assert.equal(created.ok, true);

  const delRes = await fetch(`${baseUrl}/api/jobs/${created.jobId}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.cancelled, true);
});
