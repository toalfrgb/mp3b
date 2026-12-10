// ---------- State ----------
const tracks = []; // { id, file, url, title, artist, artUrl, duration }
let currentIndex = -1;

const audio = document.getElementById('audio');
const playlistEl = document.getElementById('playlist');
const emptyState = document.getElementById('emptyState');
const albumArt = document.getElementById('albumArt');
const artPlaceholder = document.getElementById('artPlaceholder');
const trackTitle = document.getElementById('trackTitle');
const trackArtist = document.getElementById('trackArtist');
const progressBar = document.getElementById('progressBar');
const progressFill = document.getElementById('progressFill');
const curTimeEl = document.getElementById('curTime');
const totTimeEl = document.getElementById('totTime');
const playBtn = document.getElementById('playBtn');
const playIcon = document.getElementById('playIcon');

// ---------- File upload ----------
document.getElementById('uploadBtn').addEventListener('click', () => fileInput.click());
const fileInput = document.getElementById('fileInput');
fileInput.addEventListener('change', async (e) => {
  const files = [...e.target.files].filter(f => f.type.startsWith('audio') || /\.(mp3|m4a|flac|ogg|wav)$/i.test(f.name));
  for (const file of files) {
    const track = {
      id: crypto.randomUUID(),
      file,
      url: URL.createObjectURL(file),
      title: prettyName(file.name),
      artist: 'Unknown Artist',
      artUrl: null,
      duration: null,
    };
    tracks.push(track);
    // read metadata async (non-blocking)
    parseTags(file).then(meta => {
      if (meta.title) track.title = meta.title;
      if (meta.artist) track.artist = meta.artist;
      if (meta.art) track.artUrl = URL.createObjectURL(new Blob([meta.art], { type: meta.mime || 'image/jpeg' }));
      renderPlaylist();
      if (tracks[currentIndex] === track) loadIntoPlayer(track, false);
    });
  }
  fileInput.value = '';
  renderPlaylist();
  if (currentIndex === -1 && tracks.length) selectTrack(0, true);
});

function prettyName(name) {
  // strip leading track number like "01 - " or "01_"
  let n = name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
  return n;
}

// ---------- Pre-loaded album (tracks.json manifest) ----------
async function loadManifest() {
  try {
    const res = await fetch('tracks.json');
    if (!res.ok) return;
    const list = await res.json();
    for (const entry of list) {
      const name = decodeURIComponent(entry.file.split('/').pop());
      const track = {
        id: crypto.randomUUID(),
        file: null,
        url: encodeURI(entry.file),
        title: prettyName(name).replace(/^\d+\s*-?\s*/, ''),
        artist: 'Unknown Artist',
        artUrl: null,
        duration: null,
      };
      tracks.push(track);
      // read embedded ID3 tags (title/artist/art) from the served file
      fetch(track.url)
        .then(r => r.blob())
        .then(b => parseTags(b))
        .then(meta => {
          if (meta.title) track.title = meta.title;
          if (meta.artist) track.artist = meta.artist;
          if (meta.art) track.artUrl = URL.createObjectURL(new Blob([meta.art], { type: meta.mime || 'image/jpeg' }));
          renderPlaylist();
          if (tracks[currentIndex] === track) loadIntoPlayer(track, false);
        })
        .catch(() => {});
    }
    renderPlaylist();
    if (tracks.length) selectTrack(0, false);
  } catch { /* no manifest — empty player */ }
}
loadManifest();

// ---------- Minimal ID3v2 tag reader (title / artist / album art) ----------
async function parseTags(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (!(head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33)) return {}; // no "ID3"
    const version = head[3];
    const flags = head[5];
    const size = (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]; // synchsafe
    const tagBuf = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
    const view = new DataView(tagBuf.buffer);
    const result = {};

    let offset = 0;
    const headerLen = 10;
    while (offset + headerLen <= tagBuf.length) {
      const id = String.fromCharCode(...tagBuf.slice(offset, offset + 4));
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      let frameSize;
      if (version >= 4) {
        frameSize = (view.getUint8(offset+4) << 21) | (view.getUint8(offset+5) << 14) |
                    (view.getUint8(offset+6) << 7) | view.getUint8(offset+7);
      } else {
        frameSize = view.getUint32(offset + 4);
      }
      if (frameSize <= 0 || offset + headerLen + frameSize > tagBuf.length) break;
      const frameData = tagBuf.slice(offset + headerLen, offset + headerLen + frameSize);

      if (id === 'TIT2' && !result.title) result.title = decodeText(frameData);
      else if (id === 'TPE1' && !result.artist) result.artist = decodeText(frameData);
      else if (id === 'APIC') {
        const parsed = parseApic(frameData);
        if (parsed) Object.assign(result, parsed);
      }
      offset += headerLen + frameSize;
    }
    return result;
  } catch { return {}; }
}

function decodeText(data) {
  // strip encoding byte and null terminators
  let enc = data[0];
  let bytes = data.slice(1);
  if (enc === 1 || enc === 2) { // UTF-16
    try { return new TextDecoder(enc === 2 ? 'utf-16be' : 'utf-16le').decode(bytes).replace(/\0+$/,'').trim(); } catch {}
  }
  return new TextDecoder().decode(bytes).replace(/\0+$/g, '').trim();
}

function parseApic(data) {
  let i = 1; // encoding byte
  // skip mime (latin1, null-terminated)
  let mimeEnd = i;
  while (mimeEnd < data.length && data[mimeEnd] !== 0) mimeEnd++;
  const mime = new TextDecoder('latin1').decode(data.slice(i, mimeEnd)) || 'image/jpeg';
  i = mimeEnd + 2; // mime null + picture type byte
  // skip description (null-terminated per encoding)
  if (data[0] === 1 || data[0] === 2) {
    while (i < data.length - 1 && !(data[i] === 0 && data[i+1] === 0)) i += 2;
    i += 2;
  } else {
    while (i < data.length && data[i] !== 0) i++;
    i++;
  }
  const pic = data.slice(i);
  return pic.length > 100 ? { art: pic, mime } : null;
}

// ---------- Placeholder art (deterministic gradient from title) ----------
function placeholderFor(title) {
  let h = 0;
  for (const c of title) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue1 = h % 360, hue2 = (hue1 + 60) % 360;
  return `linear-gradient(135deg, hsl(${hue1},60%,45%), hsl(${hue2},70%,30%))`;
}

// ---------- Playlist rendering ----------
function renderPlaylist() {
  playlistEl.querySelectorAll('.track').forEach(el => el.remove());
  emptyState.style.display = tracks.length ? 'none' : 'flex';

  tracks.forEach((t, i) => {
    const row = document.createElement('div');
    row.className = 'track' + (i === currentIndex ? ' active' : '') + (audio.paused ? ' paused' : '');
    row.innerHTML = `
      <div class="thumb">${t.artUrl ? `<img src="${t.artUrl}" alt="">` : '♪'}</div>
      <div class="info">
        <div class="title"></div>
        <div class="artist"></div>
      </div>
      ${i === currentIndex && !audio.paused ? '<div class="eq"><span></span><span></span><span></span></div>' : ''}
      <span class="dur">${t.duration ? fmt(t.duration) : ''}</span>
      <button class="remove" title="Remove">✕</button>`;
    row.querySelector('.title').textContent = t.title;
    row.querySelector('.artist').textContent = t.artist;
    row.addEventListener('click', (e) => {
      if (e.target.classList.contains('remove')) return;
      selectTrack(i, true);
    });
    row.querySelector('.remove').addEventListener('click', () => removeTrack(i));
    playlistEl.appendChild(row);
  });
}

function removeTrack(i) {
  const t = tracks[i];
  URL.revokeObjectURL(t.url);
  if (t.artUrl) URL.revokeObjectURL(t.artUrl);
  tracks.splice(i, 1);
  if (i === currentIndex) {
    audio.pause();
    if (tracks.length) selectTrack(Math.min(i, tracks.length - 1), true);
    else resetPlayer();
  } else if (i < currentIndex) currentIndex--;
  renderPlaylist();
}

function resetPlayer() {
  currentIndex = -1;
  audio.removeAttribute('src');
  albumArt.style.display = 'none';
  artPlaceholder.style.display = 'flex';
  trackTitle.textContent = 'Nothing playing';
  trackArtist.textContent = 'Upload tracks to get started';
  progressFill.style.width = '0%';
  curTimeEl.textContent = totTimeEl.textContent = '0:00';
  setPlayIcon(false);
}

// ---------- Playback ----------
function selectTrack(i, autoplay) {
  currentIndex = i;
  loadIntoPlayer(tracks[i], autoplay);
  renderPlaylist();
}

function loadIntoPlayer(t, autoplay) {
  audio.src = t.url;
  trackTitle.textContent = t.title;
  trackArtist.textContent = t.artist;
  if (t.artUrl) {
    albumArt.src = t.artUrl;
    albumArt.style.display = 'block';
    artPlaceholder.style.display = 'none';
  } else {
    albumArt.style.display = 'none';
    artPlaceholder.style.display = 'flex';
    artPlaceholder.textContent = '♪';
  }
  document.getElementById('artWrap').style.background = placeholderFor(t.title);
  if (autoplay) audio.play().catch(() => {});
}

function togglePlay() {
  if (!tracks.length) return;
  if (currentIndex === -1) { selectTrack(0, true); return; }
  if (audio.paused) audio.play(); else audio.pause();
}

function nextTrack() {
  if (!tracks.length) return;
  selectTrack((currentIndex + 1) % tracks.length, true);
}

function prevTrack() {
  if (!tracks.length) return;
  // restart if >3s in, otherwise go back
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  selectTrack((currentIndex - 1 + tracks.length) % tracks.length, true);
}

function setPlayIcon(playing) {
  playIcon.innerHTML = playing
    ? '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>'   // pause
    : '<path d="M8 5v14l11-7z"/>';               // play
}

// ---------- Audio events ----------
audio.addEventListener('play', () => { setPlayIcon(true); renderPlaylist(); });
audio.addEventListener('pause', () => { setPlayIcon(false); renderPlaylist(); });
audio.addEventListener('ended', nextTrack);
audio.addEventListener('loadedmetadata', () => {
  totTimeEl.textContent = fmt(audio.duration);
  if (tracks[currentIndex] && !tracks[currentIndex].duration) {
    tracks[currentIndex].duration = audio.duration;
    renderPlaylist();
  }
});
audio.addEventListener('timeupdate', () => {
  curTimeEl.textContent = fmt(audio.currentTime);
  const pct = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
  progressFill.style.width = pct + '%';
});

// seek by clicking the progress bar
progressBar.addEventListener('click', (e) => {
  if (!audio.duration) return;
  const rect = progressBar.getBoundingClientRect();
  audio.currentTime = ((e.clientX - rect.left) / rect.width) * audio.duration;
});

// ---------- Buttons & keyboard ----------
playBtn.addEventListener('click', togglePlay);
document.getElementById('nextBtn').addEventListener('click', nextTrack);
document.getElementById('prevBtn').addEventListener('click', prevTrack);

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowRight') nextTrack();
  else if (e.code === 'ArrowLeft') prevTrack();
});

// drag & drop files anywhere on the page
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  const dt = new DataTransfer();
  for (const f of e.dataTransfer.files) if (f.type.startsWith('audio') || /\.(mp3|m4a|flac|ogg|wav)$/i.test(f.name)) dt.items.add(f);
  if (dt.files.length) {
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('change'));
  }
});

function fmt(s) {
  if (!isFinite(s)) return '0:00';
  s = Math.floor(s);
  const m = Math.floor(s / 60), sec = String(s % 60).padStart(2, '0');
  return `${m}:${sec}`;
}