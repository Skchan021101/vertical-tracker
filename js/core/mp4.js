// Reads the true frame timing of an MP4 / MOV file from its container, so the
// app never has to guess the frame rate. Phone slow-motion files in particular
// often show as 30 fps in players; the sample table says what is really there.
//
// Reads only box headers and the `moov` box (a few hundred KB at most), never
// the video data, so it is fast even for large clips.
//
// Pure functions only (no DOM): runs in the browser and in Node tests.

// readRange(start, end) -> Promise<Uint8Array> of bytes [start, end).
// size: file size in bytes.
// Returns {
//   frameTimes: presentation time of every video frame, seconds, ascending,
//   fps: average frame rate over the clip, nominalFps: from the typical gap,
//   variable: true when frame gaps vary by more than 5%,
//   duration (s), timescale, codec (e.g. 'avc1', 'hvc1'), width, height
// }
export async function readVideoTiming(readRange, size) {
  const moov = await findTopLevelBox(readRange, size, 'moov');
  if (!moov) throw new Error('No movie header found. Use an MP4 or MOV file straight from the phone camera.');
  const tracks = parseMoov(moov);
  const video = tracks.filter((t) => t.handler === 'vide' && t.sampleCount > 0)
    .sort((a, b) => b.sampleCount - a.sampleCount)[0];
  if (!video) throw new Error('No video track found in this file.');
  return trackTiming(video, tracks.movieTimescale);
}

// Convenience wrapper for a browser File / Blob.
export function readFileTiming(file) {
  const readRange = async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer());
  return readVideoTiming(readRange, file.size);
}

// ---------- box walking ----------

async function findTopLevelBox(readRange, size, want) {
  let pos = 0;
  while (pos + 8 <= size) {
    const head = await readRange(pos, Math.min(size, pos + 16));
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let len = dv.getUint32(0);
    const type = fourcc(head, 4);
    let headerLen = 8;
    if (len === 1) {
      if (head.byteLength < 16) break;
      len = Number(dv.getBigUint64(8));
      headerLen = 16;
    } else if (len === 0) {
      len = size - pos;
    }
    if (len < headerLen) break; // corrupt
    if (type === want) return readRange(pos + headerLen, Math.min(size, pos + len));
    pos += len;
  }
  return null;
}

function fourcc(bytes, at) {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

// Children of a container box body.
function* boxes(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  while (pos + 8 <= bytes.byteLength) {
    let len = dv.getUint32(pos);
    const type = fourcc(bytes, pos + 4);
    let headerLen = 8;
    if (len === 1) {
      len = Number(dv.getBigUint64(pos + 8));
      headerLen = 16;
    } else if (len === 0) {
      len = bytes.byteLength - pos;
    }
    if (len < headerLen || pos + len > bytes.byteLength) break;
    yield { type, body: bytes.subarray(pos + headerLen, pos + len) };
    pos += len;
  }
}

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// ---------- moov parsing ----------

export function parseMoov(moov) {
  const tracks = [];
  tracks.movieTimescale = 1000;
  for (const box of boxes(moov)) {
    if (box.type === 'mvhd') {
      const dv = view(box.body);
      tracks.movieTimescale = dv.getUint32(box.body[0] === 1 ? 20 : 12);
    } else if (box.type === 'trak') {
      tracks.push(parseTrak(box.body));
    }
  }
  return tracks;
}

function parseTrak(body) {
  const t = { handler: null, timescale: 0, stts: [], ctts: null, edits: [], sampleCount: 0, codec: null, width: 0, height: 0 };
  const walk = (bytes) => {
    for (const box of boxes(bytes)) {
      const dv = view(box.body);
      const v = box.body[0];
      switch (box.type) {
        case 'mdia': case 'minf': case 'stbl': case 'edts':
          walk(box.body);
          break;
        case 'mdhd':
          t.timescale = dv.getUint32(v === 1 ? 20 : 12);
          break;
        case 'hdlr':
          // The media handler comes first. QuickTime files also carry a data
          // handler ('alis', 'url ') inside minf, which must not replace it.
          if (!t.handler) t.handler = fourcc(box.body, 8);
          break;
        case 'stsd': {
          // First sample entry: its type is the codec; visual entries carry size.
          const entry = box.body.subarray(8);
          if (entry.byteLength >= 8) {
            t.codec = fourcc(entry, 4);
            if (entry.byteLength >= 36) {
              const ev = view(entry);
              t.width = ev.getUint16(32);
              t.height = ev.getUint16(34);
            }
          }
          break;
        }
        case 'stts': {
          const n = dv.getUint32(4);
          for (let i = 0; i < n; i++) {
            const count = dv.getUint32(8 + i * 8), delta = dv.getUint32(12 + i * 8);
            t.stts.push([count, delta]);
            t.sampleCount += count;
          }
          break;
        }
        case 'ctts': {
          const n = dv.getUint32(4);
          t.ctts = [];
          for (let i = 0; i < n; i++) {
            const count = dv.getUint32(8 + i * 8);
            // Version 1 offsets are signed; some encoders write negative
            // offsets in version 0 too, so read them signed either way.
            const off = dv.getInt32(12 + i * 8);
            t.ctts.push([count, off]);
          }
          break;
        }
        case 'elst': {
          const n = dv.getUint32(4);
          let p = 8;
          for (let i = 0; i < n; i++) {
            let segment, mediaTime;
            if (v === 1) {
              segment = Number(dv.getBigUint64(p)); mediaTime = Number(dv.getBigInt64(p + 8)); p += 16;
            } else {
              segment = dv.getUint32(p); mediaTime = dv.getInt32(p + 4); p += 8;
            }
            const rate = dv.getInt16(p); p += 4;
            t.edits.push({ segment, mediaTime, rate });
          }
          break;
        }
        default:
          break;
      }
    }
  };
  walk(body);
  return t;
}

// Presentation times of a track's samples, in seconds on the movie timeline.
export function trackTiming(t, movieTimescale = 1000) {
  if (!t.timescale) throw new Error('The video track has no timescale.');
  // Decode times from stts, then presentation times with ctts offsets.
  const pts = new Float64Array(t.sampleCount);
  let dts = 0, k = 0;
  for (const [count, delta] of t.stts) {
    for (let i = 0; i < count; i++) { pts[k++] = dts; dts += delta; }
  }
  const endDts = dts;
  if (t.ctts) {
    k = 0;
    for (const [count, off] of t.ctts) {
      for (let i = 0; i < count && k < pts.length; i++) pts[k++] += off;
    }
  }
  pts.sort();

  // Edit list: leading empty edits delay the track; the first media edit says
  // where in the media the movie starts (B-frame encoders shift it this way).
  let delay = 0, mediaStart = 0, mediaEnd = Infinity;
  for (const e of t.edits) {
    if (e.mediaTime === -1) { delay += e.segment / movieTimescale; continue; }
    mediaStart = e.mediaTime;
    if (e.segment > 0) mediaEnd = mediaStart + (e.segment / movieTimescale) * t.timescale;
    break;
  }
  const frameTimes = [];
  for (let i = 0; i < pts.length; i++) {
    // Allow half a tick of rounding at the edit boundaries.
    if (pts[i] < mediaStart - 0.5 || pts[i] >= mediaEnd - 0.5) continue;
    frameTimes.push(delay + (pts[i] - mediaStart) / t.timescale);
  }
  if (!frameTimes.length) throw new Error('The video track has no frames.');

  const gaps = [];
  for (let i = 1; i < frameTimes.length; i++) gaps.push(frameTimes[i] - frameTimes[i - 1]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const typical = sorted.length ? sorted[sorted.length >> 1] : 0;
  const lastGap = typical || 0;
  const span = frameTimes[frameTimes.length - 1] - frameTimes[0];
  const fps = frameTimes.length > 1 && span > 0 ? (frameTimes.length - 1) / span : 0;
  const nominalFps = typical > 0 ? 1 / typical : fps;
  const variable = gaps.some((g) => Math.abs(g - typical) > 0.05 * typical);
  const mediaDuration = Math.min(mediaEnd, endDts) - mediaStart;
  return {
    frameTimes,
    fps,
    nominalFps,
    variable,
    duration: Math.max(delay + mediaDuration / t.timescale, frameTimes[frameTimes.length - 1] + lastGap),
    timescale: t.timescale,
    codec: t.codec,
    width: t.width,
    height: t.height,
  };
}

// A frame rate rounded to what a phone setting would call it (29.97 -> 30).
export function roundFps(fps) {
  if (!(fps > 0)) return 0;
  const common = [24, 25, 30, 48, 50, 60, 90, 100, 120, 180, 240, 480, 960];
  const near = common.find((c) => Math.abs(fps - c) / c < 0.02);
  return near || Math.round(fps * 10) / 10;
}
