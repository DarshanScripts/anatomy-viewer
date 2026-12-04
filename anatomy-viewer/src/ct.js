// CT loading and an axial slice viewer. Everything stays in the browser.
// Reads uncompressed DICOM series (explicit or implicit VR little endian), NIfTI-1 (.nii, .nii.gz)
// and plain image stacks (PNG/JPG, shown as greyscale).

const COMPRESSED = /^1\.2\.840\.10008\.1\.2\.4|^1\.2\.840\.10008\.1\.2\.5|^1\.2\.840\.10008\.1\.2\.1\.99/;
const LONG_VR = new Set(['OB', 'OW', 'OF', 'SQ', 'UT', 'UN', 'OD', 'OL', 'UC', 'UR', 'OV', 'SV', 'UV']);

/** Parse one DICOM file into { rows, cols, pixels:Float32Array (HU), z, instance }. */
function parseDicom(buf) {
  const dv = new DataView(buf);
  let off = 132;
  if (buf.byteLength < 136 || String.fromCharCode(dv.getUint8(128), dv.getUint8(129), dv.getUint8(130), dv.getUint8(131)) !== 'DICM') off = 0;
  const td = new TextDecoder('ascii');
  const str = (o, n) => td.decode(new Uint8Array(buf, o, n)).replace(/\0/g, '').trim();
  let explicit = true, syntax = '';
  const tags = {};
  const readEl = (o, expl) => {
    const group = dv.getUint16(o, true), elem = dv.getUint16(o + 2, true);
    let vr = '', len, hdr;
    if (expl && group !== 0xfffe) {
      vr = String.fromCharCode(dv.getUint8(o + 4), dv.getUint8(o + 5));
      if (LONG_VR.has(vr)) { len = dv.getUint32(o + 8, true); hdr = 12; } else { len = dv.getUint16(o + 6, true); hdr = 8; }
    } else { len = dv.getUint32(o + 4, true); hdr = 8; }
    return { group, elem, vr, len, start: o + hdr };
  };
  // skip an undefined-length sequence or item; returns the offset after its delimiter
  const skipUndefined = (o, expl) => {
    while (o < buf.byteLength - 8) {
      const e = readEl(o, expl);
      if (e.group === 0xfffe && (e.elem === 0xe0dd || e.elem === 0xe00d)) return e.start;
      if (e.len === 0xffffffff) o = skipUndefined(e.start, expl);
      else o = e.start + e.len;
    }
    return o;
  };
  while (off < buf.byteLength - 8) {
    const expl = off < 132 + 12 || (tags.metaEnd && off < tags.metaEnd) ? true : explicit;
    const e = readEl(off, expl);
    const key = ((e.group << 16) | e.elem) >>> 0;
    if (e.group === 0x0002 && e.elem === 0x0000) tags.metaEnd = e.start + 4 + dv.getUint32(e.start, true);
    if (key === 0x00020010) {
      syntax = str(e.start, e.len);
      explicit = syntax !== '1.2.840.10008.1.2';
    }
    if (key === 0x7fe00010) { tags.pixel = { start: e.start, len: e.len }; break; }
    if (e.len === 0xffffffff) { off = skipUndefined(e.start, expl); continue; }
    if (e.group === 0x0028 || e.group === 0x0020) {
      if (key === 0x00280010) tags.rows = dv.getUint16(e.start, true);
      if (key === 0x00280011) tags.cols = dv.getUint16(e.start, true);
      if (key === 0x00280100) tags.bits = dv.getUint16(e.start, true);
      if (key === 0x00280103) tags.signed = dv.getUint16(e.start, true) === 1;
      if (key === 0x00281052) tags.intercept = parseFloat(str(e.start, e.len));
      if (key === 0x00281053) tags.slope = parseFloat(str(e.start, e.len));
      if (key === 0x00200013) tags.instance = parseInt(str(e.start, e.len), 10);
      if (key === 0x00200032) tags.z = parseFloat(str(e.start, e.len).split('\\')[2]);
    }
    off = e.start + e.len;
  }
  if (COMPRESSED.test(syntax)) throw new Error('Compressed DICOM is not supported here. Export the series uncompressed, or as NIfTI.');
  if (!tags.pixel || !tags.rows || !tags.cols) throw new Error('No image data found in a DICOM file.');
  const n = tags.rows * tags.cols;
  const px = new Float32Array(n);
  const slope = Number.isFinite(tags.slope) ? tags.slope : 1, icpt = Number.isFinite(tags.intercept) ? tags.intercept : 0;
  const p = tags.pixel.start;
  if ((tags.bits ?? 16) === 8) for (let i = 0; i < n; i++) px[i] = dv.getUint8(p + i) * slope + icpt;
  else for (let i = 0; i < n; i++) px[i] = (tags.signed ? dv.getInt16(p + i * 2, true) : dv.getUint16(p + i * 2, true)) * slope + icpt;
  return { rows: tags.rows, cols: tags.cols, pixels: px, z: tags.z, instance: tags.instance };
}

async function gunzip(buf) {
  const ds = new DecompressionStream('gzip');
  return new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer();
}

/** Parse NIfTI-1 into a volume { nx, ny, nz, slices:Float32Array[] } (axial = third axis). */
function parseNifti(buf) {
  let dv = new DataView(buf);
  let le = dv.getInt32(0, true) === 348;
  if (!le && dv.getInt32(0, false) !== 348) throw new Error('Not a NIfTI-1 file.');
  const i16 = (o) => dv.getInt16(o, le), f32 = (o) => dv.getFloat32(o, le);
  const nx = i16(42), ny = i16(44), nz = Math.max(1, i16(46));
  const type = i16(70);
  const vox = Math.max(352, Math.round(f32(108)));
  let slope = f32(112), inter = f32(116);
  if (!slope) { slope = 1; inter = 0; }
  const read = {
    2: [1, (o) => dv.getUint8(o)], 256: [1, (o) => dv.getInt8(o)], 4: [2, (o) => dv.getInt16(o, le)], 512: [2, (o) => dv.getUint16(o, le)],
    8: [4, (o) => dv.getInt32(o, le)], 16: [4, (o) => dv.getFloat32(o, le)], 64: [8, (o) => dv.getFloat64(o, le)],
  }[type];
  if (!read) throw new Error(`NIfTI data type ${type} is not supported.`);
  const [bytes, get] = read;
  const slices = [];
  for (let k = 0; k < nz; k++) {
    const s = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      // flip rows so anterior is up in the usual radiological display
      s[(ny - 1 - j) * nx + i] = get(vox + ((k * ny + j) * nx + i) * bytes) * slope + inter;
    }
    slices.push(s);
  }
  return { cols: nx, rows: ny, slices, spacing: [f32(80), f32(84), f32(88)].map((v) => Math.abs(v) || 1) };
}

async function imageToSlice(file) {
  const bmp = await createImageBitmap(file);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
  const s = new Float32Array(bmp.width * bmp.height);
  // map 0..255 grey onto a soft-tissue window so presets still behave
  for (let i = 0; i < s.length; i++) s[i] = ((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3 / 255) * 400 - 160;
  return { cols: bmp.width, rows: bmp.height, pixels: s, name: file.name };
}

/** Load a list of Files into a stack: { name, cols, rows, slices, kind, hu } */
export async function loadScan(files) {
  files = [...files].filter((f) => f.size > 0);
  if (!files.length) throw new Error('No files.');
  const nii = files.find((f) => /\.nii(\.gz)?$/i.test(f.name));
  if (nii) {
    let buf = await nii.arrayBuffer();
    if (/\.gz$/i.test(nii.name)) buf = await gunzip(buf);
    const v = parseNifti(buf);
    return { name: nii.name.replace(/\.nii(\.gz)?$/i, ''), kind: 'NIfTI', hu: true, ...v };
  }
  const imgs = files.filter((f) => /\.(png|jpe?g)$/i.test(f.name));
  if (imgs.length && imgs.length === files.length) {
    imgs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const sl = await Promise.all(imgs.map(imageToSlice));
    return { name: imgs[0].name.replace(/\.\w+$/, ''), kind: 'Images', hu: false, cols: sl[0].cols, rows: sl[0].rows, slices: sl.filter((s) => s.cols === sl[0].cols && s.rows === sl[0].rows).map((s) => s.pixels) };
  }
  const parsed = [];
  const errors = [];
  for (const f of files) {
    try { parsed.push(parseDicom(await f.arrayBuffer())); } catch (e) { errors.push(e.message); }
  }
  if (!parsed.length) throw new Error(errors[0] ?? 'These files could not be read as DICOM, NIfTI or images.');
  const ref = parsed[0];
  const same = parsed.filter((p) => p.rows === ref.rows && p.cols === ref.cols);
  same.sort((a, b) => (Number.isFinite(a.z) && Number.isFinite(b.z) ? b.z - a.z : (a.instance ?? 0) - (b.instance ?? 0)));
  const folder = files[0].webkitRelativePath?.split('/')[0];
  return { name: folder || files[0].name.replace(/\.dcm$/i, ''), kind: 'DICOM', hu: true, cols: ref.cols, rows: ref.rows, slices: same.map((p) => p.pixels) };
}

export const WINDOWS = { soft: [40, 400], bone: [400, 1800], lung: [-600, 1500] };

/** Draw slice `k` of a scan into a canvas with a window [centre, width]. */
export function drawSlice(canvas, scan, k, [c, w]) {
  const { cols, rows } = scan;
  if (canvas.width !== cols || canvas.height !== rows) { canvas.width = cols; canvas.height = rows; }
  const g = canvas.getContext('2d');
  const img = g.createImageData(cols, rows);
  const s = scan.slices[k];
  const lo = c - w / 2;
  for (let i = 0; i < s.length; i++) {
    const v = Math.max(0, Math.min(255, ((s[i] - lo) / w) * 255));
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}
