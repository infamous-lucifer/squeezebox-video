#!/usr/bin/env node
/**
 * Generates all brand icons, favicons, desktop icons, and the 1200x630 OG preview image
 * for SqueezeBox using headless Chrome + Python Pillow (zero npm deps required).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const BUILD = path.join(ROOT, 'build');
const TMP = path.join(os.tmpdir(), 'squeezebox-assets');

fs.mkdirSync(PUBLIC, { recursive: true });
fs.mkdirSync(BUILD, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find((p) => fs.existsSync(p));
if (!CHROME) {
  throw new Error('Could not find Chrome/Chromium binary to render assets.');
}

function renderHtmlToPng(html, outPath, width, height) {
  const htmlPath = path.join(TMP, `${path.basename(outPath)}.html`);
  fs.writeFileSync(htmlPath, html, 'utf8');
  const res = spawnSync(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-proxy-server',
    `--window-size=${width},${height}`,
    '--default-background-color=00000000',
    `--screenshot=${outPath}`,
    `file://${htmlPath}`
  ], { stdio: 'pipe' });
  if (res.status !== 0 || !fs.existsSync(outPath)) {
    throw new Error(`Failed rendering ${outPath}: ${res.stderr.toString()}`);
  }
  console.log(`RENDERED ${path.relative(ROOT, outPath)} (${width}x${height}, ${fs.statSync(outPath).size} bytes)`);
}

function iconHtml({ size, bg = 'transparent', pad = 0, radius = 148 }) {
  const inner = size - pad * 2;
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: ${size}px; height: ${size}px; overflow: hidden; background: ${bg}; display: grid; place-items: center; }
  svg { width: ${inner}px; height: ${inner}px; display: block; }
</style>
</head>
<body>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect x="0" y="0" width="512" height="512" rx="${radius}" fill="#ffc61a"/>
    <rect x="82" y="160" width="348" height="206" rx="52" fill="#33190a"/>
    <polygon points="222,208 326,263 222,318" fill="#fff6e8"/>
    <rect x="114" y="192" width="14" height="142" rx="7" fill="#ffc61a" opacity="0.28"/>
    <circle cx="406" cy="110" r="56" fill="#f0442e"/>
  </svg>
</body>
</html>`;
}

// 1. Render master square icons via Chrome
renderHtmlToPng(iconHtml({ size: 512, radius: 132 }), path.join(BUILD, 'icon.png'), 512, 512);
renderHtmlToPng(iconHtml({ size: 512, radius: 112 }), path.join(PUBLIC, 'icon-512.png'), 512, 512);
renderHtmlToPng(iconHtml({ size: 192, radius: 112 }), path.join(PUBLIC, 'icon-192.png'), 192, 192);
renderHtmlToPng(iconHtml({ size: 512, bg: '#ffc61a', pad: 84, radius: 112 }), path.join(PUBLIC, 'icon-maskable-512.png'), 512, 512);
renderHtmlToPng(iconHtml({ size: 180, bg: '#ffc61a', pad: 14, radius: 0 }), path.join(PUBLIC, 'apple-touch-icon.png'), 180, 180);

// 2. Render 1200x630 branded Open Graph / Twitter share card
const fredokaPath = path.join(PUBLIC, 'fonts', 'fredoka-500-latin.woff2');
const nunitoPath = path.join(PUBLIC, 'fonts', 'nunito-sans-400-latin.woff2');
const fredokaB64 = fs.existsSync(fredokaPath) ? fs.readFileSync(fredokaPath).toString('base64') : '';
const nunitoB64 = fs.existsSync(nunitoPath) ? fs.readFileSync(nunitoPath).toString('base64') : '';

const ogHtml = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8">
<style>
  @font-face {
    font-family: 'Fredoka';
    font-weight: 500 700;
    src: url('data:font/woff2;base64,${fredokaB64}') format('woff2');
  }
  @font-face {
    font-family: 'Nunito Sans';
    font-weight: 400 900;
    src: url('data:font/woff2;base64,${nunitoB64}') format('woff2');
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    width: 1200px; height: 630px; overflow: hidden;
    font-family: 'Nunito Sans', system-ui, sans-serif;
    background: linear-gradient(145deg, #3b93ec, #0173e8 48%, #0b4fa8);
    color: #fff;
  }
  .wrap {
    width: 1200px; height: 630px;
    padding: 58px 66px;
    display: grid;
    grid-template-columns: 1.05fr 0.95fr;
    gap: 44px;
    align-items: center;
    position: relative;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    background: #ffc61a;
    color: #33190a;
    font-family: 'Fredoka', sans-serif;
    font-weight: 700;
    font-size: 30px;
    padding: 10px 26px;
    border-radius: 999px;
    transform: rotate(-2deg);
    box-shadow: 0 10px 28px rgba(51,25,10,0.22);
    margin-bottom: 24px;
  }
  .brand::after { content: " ."; color: #f0442e; }
  h1 {
    margin: 0;
    font-family: 'Fredoka', sans-serif;
    font-weight: 700;
    font-size: 86px;
    line-height: 0.94;
    letter-spacing: -0.02em;
    transform: rotate(-1.5deg);
    transform-origin: left center;
  }
  p {
    margin: 22px 0 26px;
    font-size: 25px;
    font-weight: 700;
    line-height: 1.38;
    opacity: 0.96;
    max-width: 500px;
  }
  .pills { display: flex; gap: 12px; flex-wrap: wrap; }
  .pill {
    padding: 9px 18px;
    border-radius: 999px;
    font-weight: 800;
    font-size: 18px;
    background: rgba(255,255,255,0.2);
    box-shadow: inset 0 0 0 2px rgba(255,255,255,0.48);
  }
  .card {
    background: #fffdf7;
    color: #2b1a0c;
    border-radius: 34px;
    padding: 30px;
    box-shadow: 0 26px 60px rgba(10,35,80,0.34);
    transform: rotate(1.5deg);
    position: relative;
  }
  .badge {
    position: absolute;
    top: -34px; right: -26px;
    width: 132px; height: 132px;
    background: #ffc61a; color: #33190a;
    display: grid; place-items: center; text-align: center;
    font-family: 'Fredoka', sans-serif; font-weight: 700;
    font-size: 23px; line-height: 1.05;
    transform: rotate(10deg);
    clip-path: polygon(50% 0%,59% 12%,72% 5%,76% 19%,90% 15%,90% 30%,100% 38%,93% 50%,100% 62%,90% 70%,90% 85%,76% 81%,72% 95%,59% 88%,50% 100%,41% 88%,28% 95%,24% 81%,10% 85%,10% 70%,0% 62%,7% 50%,0% 38%,10% 30%,10% 15%,24% 19%,28% 5%,41% 12%);
  }
  .tag {
    display: inline-block;
    background: #0173e8; color: #fff;
    font-family: 'Fredoka', sans-serif; font-weight: 600;
    font-size: 18px; padding: 6px 18px;
    border-radius: 999px; transform: rotate(-2deg);
    margin-bottom: 18px;
  }
  .drop {
    border: 4px dashed #e2c9a2;
    background: #fff6e8;
    border-radius: 24px;
    padding: 44px 20px;
    text-align: center;
    margin-bottom: 20px;
  }
  .drop-title {
    font-family: 'Fredoka', sans-serif;
    font-weight: 700;
    font-size: 32px;
    color: #33190a;
    margin: 0 0 6px;
  }
  .drop-sub { font-size: 17px; font-weight: 700; color: #7a5a40; margin: 0; }
  .chips { display: flex; gap: 10px; margin-bottom: 18px; }
  .chip {
    background: #fff6e8; color: #33190a;
    font-family: 'Fredoka', sans-serif; font-weight: 600;
    font-size: 17px; padding: 9px 16px; border-radius: 999px;
  }
  .chip.on { background: #33190a; color: #fff6e8; }
  .cta {
    width: 100%; text-align: center;
    background: #0173e8; color: #fff;
    font-family: 'Fredoka', sans-serif; font-weight: 700;
    font-size: 26px; padding: 18px; border-radius: 999px;
  }
  .modes {
    position: absolute; bottom: 0; left: 0; right: 0; height: 14px;
    display: flex;
  }
  .modes span:nth-child(1) { flex: 1; background: #0173e8; }
  .modes span:nth-child(2) { flex: 1; background: #ffc61a; }
  .modes span:nth-child(3) { flex: 1; background: #f0442e; }
</style>
</head>
<body>
  <div class="wrap">
    <div>
      <div class="brand">SqueezeBox</div>
      <h1>Shrink, trim,<br>and convert.</h1>
      <p>Hit exact MB limits, cut clips, and switch formats right on your device. Private, fast, and zero uploads.</p>
      <div class="pills">
        <span class="pill">100% Offline</span>
        <span class="pill">No Watermarks</span>
        <span class="pill">No Account</span>
      </div>
    </div>
    <div class="card">
      <div class="badge">Under<br>25 MB</div>
      <div class="tag">Target MB</div>
      <div class="drop">
        <p class="drop-title">Drop your video here</p>
        <p class="drop-sub">MP4 · MOV · MKV · WebM · AVI</p>
      </div>
      <div class="chips">
        <span class="chip">8 MB</span>
        <span class="chip">10 MB</span>
        <span class="chip on">25 MB · Discord</span>
        <span class="chip">50 MB</span>
      </div>
      <div class="cta">Squeeze it ↗</div>
    </div>
  </div>
  <div class="modes"><span></span><span></span><span></span></div>
</body>
</html>`;

renderHtmlToPng(ogHtml, path.join(PUBLIC, 'og-preview.png'), 1200, 630);

// 3. Build multi-res favicon.ico, build/icon.ico, and build/icon.icns using Python Pillow
const pyScript = `
import struct, io
from PIL import Image

src = Image.open(r"${path.join(BUILD, 'icon.png')}").convert("RGBA")

# public/favicon.ico (16, 32, 48)
src.save(r"${path.join(PUBLIC, 'favicon.ico')}", format="ICO", sizes=[(16,16), (32,32), (48,48)])
print("GENERATED public/favicon.ico (16/32/48)")

# build/icon.ico (16, 32, 48, 64, 128, 256)
src.save(r"${path.join(BUILD, 'icon.ico')}", format="ICO", sizes=[(16,16), (32,32), (48,48), (64,64), (128,128), (256,256)])
print("GENERATED build/icon.ico (16..256)")

# build/icon.icns (macOS PNG-encoded ICNS container: icp4..ic10)
entries = []
for code, sz in [(b'icp4', 16), (b'icp5', 32), (b'icp6', 64), (b'ic07', 128), (b'ic08', 256), (b'ic09', 512)]:
    buf = io.BytesIO()
    src.resize((sz, sz), Image.LANCZOS).save(buf, format="PNG")
    data = buf.getvalue()
    entries.append(code + struct.pack('>I', len(data) + 8) + data)
body = b''.join(entries)
icns = b'icns' + struct.pack('>I', len(body) + 8) + body
with open(r"${path.join(BUILD, 'icon.icns')}", 'wb') as f:
    f.write(icns)
print(f"GENERATED build/icon.icns ({len(icns)} bytes)")
`;

const pyRes = spawnSync('python3', ['-c', pyScript], { stdio: 'inherit' });
if (pyRes.status !== 0) {
  throw new Error('Failed generating ICO/ICNS via Pillow');
}

// 4. Clean temp html files
fs.rmSync(TMP, { recursive: true, force: true });
console.log('ALL ASSETS GENERATED SUCCESSFULLY.');
