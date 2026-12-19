
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
{
const $ = id => document.getElementById(id);
const W = 60, HZ = 32, LIMIT = 160000;

// ---------- number formatting ----------
const SUP = {'0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','-':'⁻'};
const sup = n => String(n).replace(/./g, c => SUP[c]);
const fmt = n => Math.round(n).toLocaleString('en-US');
const cmp = new Intl.NumberFormat('en-US', {notation:'compact', maximumFractionDigits:1});
const sciL = (lg, d = 2) => { const x = Math.floor(lg); let m = 10 ** (lg - x); if (+m.toFixed(d) >= 10) return `${(m/10).toFixed(d)}×10${sup(x+1)}`; return `${m.toFixed(d)}×10${sup(x)}`; };
const sci = (v, d = 2) => sciL(Math.log10(v), d);
const short = v => v === 0 ? '0' : v < 1e4 ? fmt(v) : v < 1e15 ? cmp.format(v) : sci(v, 1);
const approx = v => v < 1e6 ? '≈ ' + fmt(v) : '≈ ' + sci(v, 3);
const big = s => { try { return BigInt(s).toLocaleString('en-US'); } catch { return String(s); } };

// ---------- state ----------
const S = {mode:'exact', rows:3000, layout:'steps', height:'log', sigma:1, dots:true, ldots:true, ps:700, src:'all', fcmp:true};
try { Object.assign(S, JSON.parse(localStorage.getItem('c3d5') || '{}')); } catch {}
const H0 = location.hash.slice(1); if (['exact', 'smooth', 'limit', 'pred'].includes(H0)) S.mode = H0;

// cells as typed columns, sorted by row then o
let NC = 0, CS, CO, CN, CEX, MM = new Map(), ROWLOG = [], ROWMAX = [], ROWEND = [], EXMAX = 116, MAXROW = 3000, LIM = null;

// ---------- colour ----------
const STOPS = ['#440154','#3b528b','#21918c','#5ec962','#fde725'].map(h => new THREE.Color(h));
function cmap(t, out = new THREE.Color()){
  t = Math.min(1, Math.max(0, t)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(t));
  return out.copy(STOPS[i]).lerp(STOPS[i+1], t - i);
}

// ---------- scene ----------
const cv = $('cv'), stage = $('stage');
const renderer = new THREE.WebGLRenderer({canvas:cv, antialias:true, alpha:true});
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 0.3, 3000);
const controls = new OrbitControls(camera, cv);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.maxPolarAngle = Math.PI * 0.495;
scene.add(new THREE.HemisphereLight(0xcfd8ff, 0x1a1f33, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(40, 90, 60); scene.add(sun);
const fill = new THREE.DirectionalLight(0x8fb4ff, 0.5); fill.position.set(-60, 30, -40); scene.add(fill);
let world = new THREE.Group(); scene.add(world);
let G = {}, bars = null, limitMesh = null, predMesh = null, EXT = null, ROWD = [];

const posX = i => S.layout === 'lattice' ? CS[i] - 2*CO[i] : CS[i] - CO[i];   // lower-left corner of the unit square
const posY = i => S.layout === 'lattice' ? CS[i] : CO[i];
const vOf = (n, s) => S.height === 'count' ? n : S.height === 'log' ? Math.log10(1 + n) : n / ROWMAX[s];
const zTitle = () => S.height === 'count' ? 'numbers in square' : S.height === 'log' ? 'log₁₀(1 + count)' : "share of row's largest";
const fmtZ = v => S.height === 'count' ? short(v) : S.height === 'log' ? String(+v.toFixed(1)) : Math.round(v*100) + '%';
function niceStep(max, target = 6){
  const raw = max / target, p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}
function label(text, size = 1.6, color = '#c9d3ea', weight = 500){
  const c = document.createElement('canvas'), g = c.getContext('2d'), F = 64;
  g.font = `${weight} ${F}px "Red Hat Text", sans-serif`;
  c.width = Math.ceil(g.measureText(text).width) + 16; c.height = F * 1.3;
  g.font = `${weight} ${F}px "Red Hat Text", sans-serif`; g.fillStyle = color; g.textBaseline = 'middle';
  g.fillText(text, 8, c.height / 2);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({map:tex, transparent:true, depthWrite:false}));
  sp.scale.set(size * c.width / c.height, size, 1);
  return sp;
}
function dispose(o){ o.traverse(m => { m.geometry?.dispose(); if (m.material){ m.material.map?.dispose(); m.material.dispose(); } }); }
function lineSeg(pts, color, opacity = 1){
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({color, transparent: opacity < 1, opacity}));
}
// floor, grid, walls, axes and labels. Ticks: arrays of [value, text]; positions in world units given by fx, fy, fz
function frame({D, vmax, sz, xt, yt, zt, xT, yT, zT, gridX, gridY}){
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshBasicMaterial({color:0x0d1324, transparent:true, opacity:.85, side:THREE.DoubleSide}));
  floor.rotation.x = -Math.PI/2; floor.position.set(W/2, -0.02, -D/2); world.add(floor);
  const gl = [];
  for (const x of gridX) gl.push(x,0.01,0, x,0.01,-D);
  for (const y of gridY) gl.push(0,0.01,-y, W,0.01,-y);
  for (const [v] of zt) if (v > 0){ gl.push(0,v*sz,0, 0,v*sz,-D); gl.push(0,v*sz,-D, W,v*sz,-D); }
  world.add(lineSeg(gl, 0x26304b, .7));
  const wallM = new THREE.MeshBasicMaterial({color:0x0f1528, transparent:true, opacity:.45, side:THREE.DoubleSide, depthWrite:false});
  const w1 = new THREE.Mesh(new THREE.PlaneGeometry(W, HZ), wallM); w1.position.set(W/2, HZ/2, -D); world.add(w1);
  const w2 = new THREE.Mesh(new THREE.PlaneGeometry(D, HZ), wallM.clone()); w2.rotation.y = Math.PI/2; w2.position.set(0, HZ/2, -D/2); world.add(w2);
  world.add(lineSeg([0,0,0, W+3,0,0, 0,0,0, 0,0,-D-3, 0,0,0, 0,HZ+3,0], 0x9fb0d6));
  const T = 2.1;
  for (const [x, s] of xt){ const l = label(s, T); l.position.set(x, -0.2, 2.8); world.add(l); }
  for (const [y, s] of yt){ const l = label(s, T); l.position.set(-3.6, -0.2, -y); world.add(l); }
  for (const [v, s] of zt) if (v > 0){ const l = label(s, T); l.position.set(-2.8, v*sz, 2.2); world.add(l); }
  let l = label(xT, 2.6, '#ff8a8e', 700); l.position.set(W/2, -0.2, 9.5); world.add(l);
  l = label(yT, 2.6, '#6fe3a6', 700); l.position.set(-6, -0.2, -D - 4.5); world.add(l);
  l = label(zT, 2.6, '#ffd166', 700); l.position.set(0, HZ + 5, 0); world.add(l);
}

// ---------- smoothing: Gaussian blur of a grid (σ in grid cells) ----------
function blur(src, nx, ny, sg){
  const R = Math.max(1, Math.ceil(3 * sg)), w = new Float32Array(2*R + 1); let ws = 0;
  for (let k = -R; k <= R; k++){ w[k+R] = Math.exp(-(k*k) / (2*sg*sg)); ws += w[k+R]; }
  for (let k = 0; k < w.length; k++) w[k] /= ws;
  const tmp = new Float32Array(nx*ny), out = new Float32Array(nx*ny);
  for (let j = 0; j < ny; j++){ const row = j*nx;
    for (let i = 0; i < nx; i++){ let a = 0; const lo = Math.max(-R, -i), hi = Math.min(R, nx-1-i);
      for (let k = lo; k <= hi; k++) a += src[row+i+k] * w[k+R]; tmp[row+i] = a; } }
  for (let i = 0; i < nx; i++){
    for (let j = 0; j < ny; j++){ let a = 0; const lo = Math.max(-R, -j), hi = Math.min(R, ny-1-j);
      for (let k = lo; k <= hi; k++) a += tmp[(j+k)*nx+i] * w[k+R]; out[j*nx+i] = a; } }
  return out;
}
function surfaceMesh(NX, NY, at, sz, vmax){            // at(a, b) -> [x, y, v] in world x, world -z, value
  const P = new Float32Array(NX*NY*3), C = new Float32Array(NX*NY*3), col = new THREE.Color();
  for (let b = 0; b < NY; b++) for (let a = 0; a < NX; a++){
    const k = b*NX + a, [x, y, v] = at(a, b);
    P[k*3] = x; P[k*3+1] = v*sz; P[k*3+2] = -y;
    cmap(v / vmax, col); C[k*3] = col.r; C[k*3+1] = col.g; C[k*3+2] = col.b;
  }
  const idx = new Uint32Array((NX-1)*(NY-1)*6); let n = 0;
  for (let b = 0; b < NY-1; b++) for (let a = 0; a < NX-1; a++){
    const p0 = b*NX + a, p1 = p0 + 1, p2 = p0 + NX, p4 = p2 + 1;
    idx[n++] = p0; idx[n++] = p2; idx[n++] = p1; idx[n++] = p1; idx[n++] = p2; idx[n++] = p4;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial({vertexColors:true, roughness:.55, metalness:.05, side:THREE.DoubleSide}));
}

// ---------- build: exact and smooth ----------
function build(){
  scene.remove(world); dispose(world); world = new THREE.Group(); scene.add(world); bars = null; limitMesh = null; predMesh = null;
  if (S.mode === 'limit') return buildLimit();
  if (S.mode === 'pred') return buildPred();
  const n = ROWEND[S.rows];
  let nx = 1, ny = 1;
  for (let i = 0; i < n; i++){ const x = posX(i) + 1, y = posY(i) + 1; if (x > nx) nx = x; if (y > ny) ny = y; }
  const k = n > LIMIT ? Math.ceil(Math.sqrt(n / LIMIT)) : 1;
  const nbx = Math.ceil(nx / k), nby = Math.ceil(ny / k);
  const cellAt = new Int32Array(nbx * nby).fill(-1);
  const IB = new Int32Array(n), ISUM = new Float64Array(n), ISH = new Float64Array(n), ICNT = new Int32Array(n), IMAX = new Int32Array(n), IEX = new Uint8Array(n);
  let m = 0;
  for (let i = 0; i < n; i++){
    const b = Math.floor(posY(i) / k) * nbx + Math.floor(posX(i) / k);
    let it = cellAt[b];
    if (it < 0){ it = cellAt[b] = m++; IB[it] = b; IMAX[it] = i; IEX[it] = 1; }
    ISUM[it] += CN[i]; ISH[it] += CN[i] / ROWMAX[CS[i]]; ICNT[it]++;
    if (CN[i] > CN[IMAX[it]]) IMAX[it] = i;
    if (!CEX[i]) IEX[it] = 0;
  }
  const IV = new Float64Array(m); let vmax = 0;
  for (let it = 0; it < m; it++){
    const mean = ISUM[it] / ICNT[it];
    IV[it] = S.height === 'count' ? mean : S.height === 'log' ? Math.log10(1 + mean) : ISH[it] / ICNT[it];
    if (IV[it] > vmax) vmax = IV[it];
  }
  const sx = W / nx, sy = sx, D = ny * sy;
  G = {n, m, k, nx, ny, nbx, nby, sx, sy, D, cellAt, IB, ISUM, ICNT, IMAX, IEX, IV};

  if (S.mode === 'smooth'){
    const src = new Float32Array(nbx*nby), dens = (k === 1 && S.layout === 'lattice') ? 2 : 1;
    for (let it = 0; it < m; it++) src[IB[it]] = IV[it] * dens;
    G.sm = blur(src, nbx, nby, Math.max(0.5, S.sigma / k));
    let gmax = 0; for (const v of G.sm) if (v > gmax) gmax = v;
    vmax = Math.max(vmax, gmax);
  }
  vmax = vmax || 1; const sz = HZ / vmax; G.sz = sz; G.vmax = vmax;

  const xs = Math.max(1, Math.round(niceStep(nx, 8))), ys = Math.max(1, Math.round(niceStep(ny, 6))), zs = niceStep(vmax, 5);
  const xt = [], yt = [], zt = [], gx = [], gy = [];
  for (let x = 0; x < nx; x += xs) xt.push([(x+0.5)*sx, fmt(x)]);
  for (let y = 0; y < ny; y += ys) yt.push([(y+0.5)*sy, fmt(y)]);
  for (let v = 0; v <= vmax + 1e-9; v += zs) zt.push([v, fmtZ(v)]);
  const gs = nx <= 160 ? 1 : xs; for (let x = 0; x <= nx; x += gs) gx.push(x*sx);
  const gt = ny <= 160 ? 1 : ys; for (let y = 0; y <= ny; y += gt) gy.push(y*sy);
  frame({D, vmax, sz, xt, yt, zt, gridX:gx, gridY:gy,
    xT: S.layout === 'lattice' ? 'x = ÷2 steps − ×3+1 steps' : 'x = ÷2 steps',
    yT: S.layout === 'lattice' ? 'y = total steps (row)' : 'y = ×3+1 steps',
    zT: 'z = ' + zTitle() + (k > 1 ? ` (blocks of ${k}×${k})` : '')});

  // where exact counts end (row 116) and the k_x model begins
  if (S.rows > EXMAX){
    const b = EXMAX + 1, pts = [];
    if (S.layout === 'lattice') pts.push(0, 0.08, -b*sy, W, 0.08, -b*sy);
    else { const y1 = Math.min(ny, b / 2 + 1); pts.push(Math.min(nx, b + 0.5)*sx, 0.08, 0, (b + 0.5 - y1)*sx, 0.08, -y1*sy); }
    world.add(lineSeg(pts, 0xffd166));
  }

  const mx = new THREE.Matrix4(), q = new THREE.Quaternion(), p3 = new THREE.Vector3(), s3 = new THREE.Vector3(), col = new THREE.Color();
  const hgt = new Float32Array(m); for (let it = 0; it < m; it++) hgt[it] = Math.max(IV[it] * sz, 0.04); G.hgt = hgt;
  const cx = it => ((IB[it] % nbx) + 0.5) * k * sx, cz = it => -((Math.floor(IB[it] / nbx)) + 0.5) * k * sy;

  if (S.mode === 'exact'){
    const g = new THREE.BoxGeometry(1, 1, 1); g.translate(0, 0.5, 0);
    bars = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({roughness:.5, metalness:.08}), m);
    for (let it = 0; it < m; it++){
      mx.compose(p3.set(cx(it), 0, cz(it)), q, s3.set(0.94*k*sx, hgt[it], 0.94*k*sy)); bars.setMatrixAt(it, mx);
      bars.setColorAt(it, cmap(IV[it] / vmax, col));
    }
    bars.instanceColor.needsUpdate = true;
    world.add(bars);
  } else {
    const f = Math.max(1, Math.ceil(Math.sqrt(nbx*nby / 250000)));
    const ix = [], iy = [];
    for (let i = 0; i < nbx; i += f) ix.push(i); if (ix[ix.length-1] !== nbx-1) ix.push(nbx-1);
    for (let j = 0; j < nby; j += f) iy.push(j); if (iy[iy.length-1] !== nby-1) iy.push(nby-1);
    world.add(surfaceMesh(ix.length, iy.length, (a, b) => [(ix[a]+0.5)*k*sx, (iy[b]+0.5)*k*sy, G.sm[iy[b]*nbx + ix[a]]], sz, vmax));
    if (S.dots){
      const dp = new Float32Array(m*3);
      for (let it = 0; it < m; it++){ dp[it*3] = cx(it); dp[it*3+1] = IV[it]*sz + 0.05; dp[it*3+2] = cz(it); }
      const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
      world.add(new THREE.Points(dg, new THREE.PointsMaterial({color:0xffffff, size: m > 20000 ? 1.5 : 3.5, sizeAttenuation:false})));
    }
  }
  // total numbers in rows 0..S.rows, from the per-row log10 totals
  let L = -Infinity; for (let s = 0; s <= S.rows; s++) L = Math.max(L, ROWLOG[s]);
  let acc = 0; for (let s = 0; s <= S.rows; s++) acc += 10 ** (ROWLOG[s] - L);
  const totLg = L + Math.log10(acc);
  $('stat').innerHTML = `rows 0–${S.rows} · <span>${fmt(n)}</span> squares${k > 1 ? ` in <span>${fmt(m)}</span> blocks` : ''} · <span>${totLg < 15 ? fmt(10**totLg) : '≈ ' + sciL(totLg, 2)}</span> numbers`;
  $('legT').textContent = (S.mode === 'smooth' ? 'Smoothed ' : '') + zTitle();
  $('legMax').textContent = fmtZ(vmax);
  render();
}

// ---------- build: the infinite-row limit ----------
function fInterp(a){
  const A = LIM.alpha, F = LIM.f, n = A.length - 1;
  if (a <= 0) return F[0]; if (a >= A[n]) return 0;
  const t = a / A[n] * n, i = Math.min(n - 1, Math.floor(t)); return F[i] + (F[i+1] - F[i]) * (t - i);
}
function buildLimit(){
  const latt = S.layout === 'lattice', Sr = S.rows, fS = Math.log(LIM.lambda), hmax = Math.log10(LIM.lambda), aE = LIM.alphaEdge, aS = LIM.alphaStar;
  // the three heights, as the rows go to infinity (count and share are drawn at S = Sr: they narrow to a needle / a wall)
  const H = {
    log:   {vmax:hmax, z:(r, a) => r * fInterp(a) / Math.LN10, ridge:r => r * hmax, zT:'z = log₁₀(count) / S', leg:'log₁₀(count) / S, as S → ∞', fmt:v => v.toFixed(2), step:0.02},
    count: {vmax:1, z:(r, a) => Math.exp(Sr * (r * fInterp(a) - fS)), ridge:r => Math.exp(Sr * fS * (r - 1)), zT:`z = count ÷ largest square (S = ${Sr})`, leg:`count ÷ largest square, S = ${Sr} (→ a needle)`, fmt:v => Math.round(v*100) + '%', step:0.2},
    share: {vmax:1, z:(r, a) => Math.exp(Sr * r * (fInterp(a) - fS)), ridge:() => 1, zT:`z = share of row's largest (S = ${Sr})`, leg:`share of row's largest, S = ${Sr} (→ a wall)`, fmt:v => Math.round(v*100) + '%', step:0.2},
  }[S.height];
  const vmax = H.vmax, sz = HZ / vmax;
  const ymaxF = latt ? 1 : LIM.alphaWall + 0.01, sx = W, sy = sx, D = ymaxF * sy;
  G = {limit:true, sx, sy, D, sz, vmax, H};
  const toFloor = (r, a) => latt ? [r * (1 - 2*a), r] : [r * (1 - a), r * a];
  const xt = [], yt = [], zt = [], gx = [], gy = [];
  for (let x = 0; x <= 1 + 1e-9; x += 0.1){ xt.push([x*sx, x.toFixed(1)]); gx.push(x*sx); }
  for (let y = 0; y <= ymaxF + 1e-9; y += (latt ? 0.1 : 0.05)){ yt.push([y*sy, y.toFixed(2)]); gy.push(y*sy); }
  for (let v = 0; v <= vmax + 1e-9; v += H.step) zt.push([v, H.fmt(v)]);
  frame({D, vmax, sz, xt, yt, zt, gridX:gx, gridY:gy,
    xT: latt ? 'x / S = (÷2 − ×3+1) / S' : 'x / S = ÷2 steps / S',
    yT: latt ? 'y / S = row / S' : 'y / S = ×3+1 steps / S', zT: H.zT});
  // mesh over (r, α): r = s/S, α = o/s; extra points around the peak for the narrow count / share shapes
  const uni = (a, b, n) => Array.from({length:n + 1}, (_, i) => a + (b - a) * i / n);
  const sd = Math.sqrt(LIM.var / Sr);
  let rs = uni(0, 1, 240), als = uni(0, aE, 180);
  if (S.height !== 'log'){
    als = als.concat(uni(-7, 7, 140).map(z => aS + z*sd), uni(-7, 7, 140).map(z => aS + 4*z*sd));
    if (S.height === 'count') rs = rs.concat(uni(0, Math.min(1, 14 / (Sr * fS)), 100).map(d => 1 - d));
  }
  const clean = (v, lo, hi) => [...new Set(v.filter(x => x >= lo && x <= hi).map(x => +x.toFixed(9)))].sort((p, q) => p - q);
  rs = clean(rs, 0, 1); als = clean(als, 0, aE);
  limitMesh = surfaceMesh(rs.length, als.length, (a, b) => {
    const r = rs[a], al = als[b], [x, y] = toFloor(r, al);
    return [x*sx, y*sy, H.z(r, al)];
  }, sz, vmax);
  world.add(limitMesh);
  // ridge (α*), and the hard wall 2^e > 3^o
  const curve = (a, hfun, color) => { const p = []; for (let i = 0; i < 400; i++){ for (const r of [i/400, (i+1)/400]){ const [x, y] = toFloor(r, a); p.push(x*sx, hfun(r)*sz + 0.06, -y*sy); } } world.add(lineSeg(p, color)); };
  curve(aS, H.ridge, 0xffd166);
  curve(LIM.alphaWall, () => 0, 0xff5a5f);
  let l = label('ridge o/s = ' + aS.toFixed(4), 1.8, '#ffd166', 600);
  { const [x, y] = toFloor(1, aS); l.position.set(x*sx + 2, vmax*sz + 2, -y*sy); world.add(l); }
  l = label('wall 2ᵉ = 3ᵒ (o/s = 0.3869)', 1.6, '#ff8a8e', 600);
  { const [x, y] = toFloor(1, LIM.alphaWall); l.position.set(x*sx + 2, 1.2, -y*sy); world.add(l); }
  // the data up to row S, rescaled the same way
  if (S.ldots){
    const n = ROWEND[Sr], stride = Math.max(1, Math.ceil(n / 25000)), dp = [];
    let top = 0; for (let s = 0; s <= Sr; s++) if (ROWMAX[s] > top) top = ROWMAX[s];
    const hz = i => S.height === 'log' ? Math.log10(CN[i]) / Sr : S.height === 'count' ? CN[i] / top : CN[i] / ROWMAX[CS[i]];
    for (let i = 0; i < n; i += stride){
      if (CN[i] < 1) continue;
      dp.push((posX(i) + 0.5) / Sr * sx, hz(i) * sz + 0.04, -(posY(i) + 0.5) / Sr * sy);
    }
    if (S.height !== 'log')            // make sure every square of the last rows near the peak is drawn
      for (let i = ROWEND[Math.max(0, Sr - 40)]; i < n; i++) if (CN[i] / top > 1e-3 || (S.height === 'share' && CN[i] / ROWMAX[CS[i]] > 0.02))
        dp.push((posX(i) + 0.5) / Sr * sx, hz(i) * sz + 0.04, -(posY(i) + 0.5) / Sr * sy);
    const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3));
    const pts = new THREE.Points(dg, new THREE.PointsMaterial({color:0xffffff, size: 2, sizeAttenuation:false, transparent:true, opacity:.55, depthTest:false}));
    pts.renderOrder = 2; world.add(pts);
  }
  $('stat').innerHTML = `λ = (3+√21)/6 ≈ <span>${LIM.lambda.toFixed(5)}</span> · ridge o/s → <span>${aS.toFixed(4)}</span> · edge o/s → <span>${aE.toFixed(4)}</span>${S.ldots ? ` · dots: data to row ${Sr}, rescaled` : ''}`;
  $('legT').textContent = H.leg;
  $('legMax').textContent = H.fmt(vmax);
  render();
}


// ---------- Predicted ∞: the landscape from the data's own trend ----------
const PS_INF = 960, SMIN = 20, SMAX = 1e7;
const psToS = p => p >= PS_INF ? Infinity : SMIN * (SMAX / SMIN) ** (p / PS_INF);
const psLabel = p => { const s = psToS(p); return s === Infinity ? '∞' : s < 1e6 ? fmt(s) : sci(s, 1); };
function extArr(name, a){           // interpolate a fitted array over the α grid; NaN where there is no fit
  const E = EXT[S.src], AGd = EXT.alphaGrid, n = AGd.length - 1, t = a / AGd[n] * n;
  if (t < 0 || t > n) return NaN;
  const i = Math.min(n - 1, Math.floor(t)), f = t - i, x = E[name][i], y = E[name][i+1];
  if (x == null || y == null) return f < 0.5 && x != null ? x : (y != null ? y : NaN);
  return x + (y - x) * f;
}
function gData(k, a){               // log10 N(k, a k) / k from the data, linear between squares
  const row = ROWD[k]; if (!row) return NaN;
  const x = a * k, i = Math.floor(x), f = x - i;
  if (i < 0 || i >= row.length) return NaN;
  const p = row[i], q = i + 1 < row.length ? row[i+1] : NaN;
  if (f < 1e-9) return p / k;
  if (isNaN(p) || isNaN(q)) return NaN;
  return (p + (q - p) * f) / k;
}
function gAt(s, a){                 // per-row profile at row s: data up to the source's last row, fitted trend beyond
  if (s === Infinity) return extArr('ginf', a);
  const top = S.src === 'exact' ? EXMAX : MAXROW;
  if (s < 3) return a === 0 ? 0 : NaN;
  if (s <= top){
    const k0 = Math.floor(s), k1 = Math.min(top, k0 + 1), w = s - k0;
    const g0 = gData(k0, a), g1 = gData(k1, a);
    if (isNaN(g0)) return w > 0.5 ? g1 : NaN; if (isNaN(g1)) return w < 0.5 ? g0 : NaN;
    return g0 + (g1 - g0) * w;
  }
  return extArr('ginf', a) + (extArr('A', a) * Math.log(s) + extArr('B', a)) / s;
}
let PRED = null;
function buildPred(){
  const latt = S.layout === 'lattice', E = EXT[S.src];
  const aRidge = E.ridge, aWall = LIM.alphaWall, aTop = Math.min(aWall, 0.39);
  const vmax = S.height === 'log' ? 0.105 : 1, sz = HZ / vmax;
  const ymaxF = latt ? 1 : aWall + 0.01, sx = W, sy = sx, D = ymaxF * sy;
  G = {pred:true, sx, sy, D, sz, vmax};
  const toFloor = (r, a) => latt ? [r * (1 - 2*a), r] : [r * (1 - a), r * a];
  const xt = [], yt = [], zt = [], gx = [], gy = [];
  for (let x = 0; x <= 1 + 1e-9; x += 0.1){ xt.push([x*sx, x.toFixed(1)]); gx.push(x*sx); }
  for (let y = 0; y <= ymaxF + 1e-9; y += (latt ? 0.1 : 0.05)){ yt.push([y*sy, y.toFixed(2)]); gy.push(y*sy); }
  const step = S.height === 'log' ? 0.02 : 0.2, fz = v => S.height === 'log' ? v.toFixed(2) : Math.round(v*100) + '%';
  for (let v = 0; v <= vmax + 1e-9; v += step) zt.push([v, fz(v)]);
  frame({D, vmax, sz, xt, yt, zt, gridX:gx, gridY:gy,
    xT: latt ? 'x / S = (÷2 − ×3+1) / S' : 'x / S = ÷2 steps / S', yT: latt ? 'y / S = row / S' : 'y / S = ×3+1 steps / S',
    zT: 'z = ' + (S.height === 'log' ? 'log₁₀(count) / S' : S.height === 'count' ? 'count ÷ largest square' : "share of row's largest")});
  // mesh in (r, α); extra α lines around the predicted ridge for the narrow count / share shapes
  const uni = (a, b, n) => Array.from({length:n + 1}, (_, i) => a + (b - a) * i / n);
  let als = uni(0, aTop, 200);
  if (S.height !== 'log') for (const w of [0.002, 0.008, 0.03]) als = als.concat(uni(-1, 1, 60).map(z => aRidge + z*w));
  let rs = uni(0, 1, 160);
  if (S.height === 'count') rs = rs.concat(uni(0, 0.05, 60).map(d => 1 - d*d*20));
  const clean = (v, lo, hi) => [...new Set(v.filter(x => x >= lo && x <= hi).map(x => +x.toFixed(9)))].sort((p, q) => p - q);
  als = clean(als, 0, aTop); rs = clean(rs, 0, 1);
  const NX = rs.length, NY = als.length;
  const geo = new THREE.BufferGeometry(), P = new Float32Array(NX*NY*3), C = new Float32Array(NX*NY*3);
  const idx = new Uint32Array((NX-1)*(NY-1)*6); let n = 0;
  for (let b = 0; b < NY-1; b++) for (let a = 0; a < NX-1; a++){ const p0 = b*NX + a, p1 = p0 + 1, p2 = p0 + NX, p4 = p2 + 1; idx[n++] = p0; idx[n++] = p2; idx[n++] = p1; idx[n++] = p1; idx[n++] = p2; idx[n++] = p4; }
  for (let b = 0; b < NY; b++) for (let a = 0; a < NX; a++){ const k = b*NX + a, [x, y] = toFloor(rs[a], als[b]); P[k*3] = x*sx; P[k*3+2] = -y*sy; }
  geo.setAttribute('position', new THREE.BufferAttribute(P, 3)); geo.setAttribute('color', new THREE.BufferAttribute(C, 3)); geo.setIndex(new THREE.BufferAttribute(idx, 1));
  predMesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({vertexColors:true, roughness:.55, metalness:.05, side:THREE.DoubleSide}));
  world.add(predMesh);
  // the infinite-row needle / wall (shown only at S = ∞)
  const spike = new THREE.Group(); world.add(spike);
  if (S.height === 'count'){ const [x, y] = toFloor(1, aRidge); spike.add(lineSeg([x*sx, 0, -y*sy, x*sx, HZ, -y*sy], 0xffd166)); }
  if (S.height === 'share'){
    const p = []; for (let i = 1; i <= 120; i++){ const r = i/120, [x, y] = toFloor(r, aRidge); p.push(x*sx, 0, -y*sy, x*sx, HZ, -y*sy); }
    spike.add(lineSeg(p, 0xfde725));
  }
  // predicted ridge line on the floor, and the hard wall
  const curve = (a, color) => { const p = []; for (let i = 0; i < 200; i++) for (const r of [i/200, (i+1)/200]){ const [x, y] = toFloor(r, a); p.push(x*sx, 0.05, -y*sy); } world.add(lineSeg(p, color)); };
  curve(aRidge, 0xffd166); curve(aWall, 0xff5a5f);
  let l = label(`predicted ridge o/s = ${aRidge.toFixed(4)}`, 1.7, '#ffd166', 600); { const [x, y] = toFloor(1, aRidge); l.position.set(x*sx + 2, 1.2, -y*sy); world.add(l); }
  // the k_x formula's limit, for comparison (log height only)
  if (S.fcmp && S.height === 'log'){
    const p = [], NR = 24, NA = 30, h = (r, a) => r * fInterp(a) / Math.LN10;
    for (let i = 0; i <= NR; i++) for (let j = 0; j < NA; j++){ const r = i/NR, a0 = j/NA*LIM.alphaEdge, a1 = (j+1)/NA*LIM.alphaEdge, [x0, y0] = toFloor(r, a0), [x1, y1] = toFloor(r, a1); p.push(x0*sx, h(r,a0)*sz, -y0*sy, x1*sx, h(r,a1)*sz, -y1*sy); }
    for (let j = 0; j <= NA; j++) for (let i = 0; i < NR; i++){ const a = j/NA*LIM.alphaEdge, r0 = i/NR, r1 = (i+1)/NR, [x0, y0] = toFloor(r0, a), [x1, y1] = toFloor(r1, a); p.push(x0*sx, h(r0,a)*sz, -y0*sy, x1*sx, h(r1,a)*sz, -y1*sy); }
    world.add(lineSeg(p, 0xffffff, .28));
  }
  PRED = {rs, als, NX, NY, P, C, geo, spike, sz, vmax};
  $('legT').textContent = S.height === 'log' ? 'log₁₀(count) / S' : S.height === 'count' ? 'count ÷ largest square' : "share of row's largest";
  $('legMax').textContent = S.height === 'log' ? vmax.toFixed(3) : '100%';
  updatePred();
}
function updatePred(){
  if (S.mode !== 'pred' || !PRED) return;
  const {rs, als, NX, NY, P, C, geo, spike, sz, vmax} = PRED, Sv = psToS(S.ps), inf = Sv === Infinity, col = new THREE.Color();
  const g = new Float32Array(NX*NY);
  for (let a = 0; a < NX; a++){ const s = inf ? Infinity : rs[a] * Sv; for (let b = 0; b < NY; b++) g[b*NX + a] = gAt(s, als[b]); }
  let M = -Infinity; const rowM = new Float32Array(NX).fill(-Infinity);
  for (let a = 0; a < NX; a++) for (let b = 0; b < NY; b++){ const v = g[b*NX + a]; if (!isNaN(v)){ if (v > rowM[a]) rowM[a] = v; if (rs[a]*v > M) M = rs[a]*v; } }
  for (let a = 0; a < NX; a++) for (let b = 0; b < NY; b++){
    const k = b*NX + a, v = g[k], r = rs[a]; let z = 0;
    if (!isNaN(v) && v > 0){
      if (S.height === 'log') z = r * v;
      else if (inf) z = 0;
      else if (S.height === 'count') z = 10 ** (Sv * (r*v - M));
      else z = 10 ** (r * Sv * (v - rowM[a]));
    }
    P[k*3+1] = z * sz; cmap(z / vmax, col); C[k*3] = col.r; C[k*3+1] = col.g; C[k*3+2] = col.b;
  }
  geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true; geo.computeVertexNormals(); geo.computeBoundingSphere();
  spike.visible = inf && S.height !== 'log';
  const E = EXT[S.src], top = S.src === 'exact' ? EXMAX : MAXROW;
  const wallNote = E.edge > LIM.alphaWall ? ` <span>(fit ${E.edge.toFixed(3)} is past the 2ᵉ = 3ᵒ wall: these rows cannot pin the edge)</span>` : '';
  $('stat').innerHTML = `S = <span>${psLabel(S.ps)}</span> · ${inf ? 'predicted limit' : Sv <= top ? `data to row ${fmt(Sv)}` : `data to row ${top}, fitted trend beyond`}<br>`
    + `predicted from rows ${E.rows[0]}–${E.rows[1]}: growth <span>${E.lambda.toFixed(5)}</span>/row · ridge o/s <span>${E.ridge.toFixed(4)}</span> · edge o/s <span>${Math.min(E.edge, 9).toFixed(4)}</span>${wallNote}<br>`
    + `k<sub>x</sub> formula: ${LIM.lambda.toFixed(5)} · ${LIM.alphaStar.toFixed(4)} · ${LIM.alphaEdge.toFixed(4)}`;
  render();
}
// small charts: how the ridge, the edge and the growth per row move as rows are added
function charts(){
  const box = $('charts'); if (!EXT) return;
  const E = EXT[S.src], ser = EXT.series, fits = E.fit, Smax = 1e6;
  const fForm = {ridge: (c, s) => c[0] + c[1]/s, edge: (c, s) => c[0] + c[1]*Math.log(s)/s + c[2]/s, growth: (c, s) => c[0] + c[1]/s};
  const defs = [
    ['ridge', 'Ridge: o/s of the fullest square', E.ridge, LIM.alphaStar, 4],
    ['edge', 'Edge: o/s of the last square holding a number', E.edge, LIM.alphaEdge, 4],
    ['growth', 'Growth: numbers per row ÷ previous row', E.lambda, LIM.lambda, 5]];
  box.innerHTML = defs.map(([k, t, pv, fv, d]) => `<figure><figcaption>${t}<span>dots: data · line: fitted trend on rows ${E.rows[0]}–${E.rows[1]} · dashed: predicted limit ${pv.toFixed(d)} · gold: formula ${fv.toFixed(d)}</span></figcaption><svg id="ch_${k}" role="img" aria-label="${t}"></svg></figure>`).join('');
  for (const [k, , pv, fv, d] of defs){
    const svg = $('ch_' + k), Wd = svg.clientWidth || 320, Hd = 170, L = 46, R = 10, T = 8, B = 22;
    const xs = s => L + (Math.log10(s) - Math.log10(20)) / (Math.log10(Smax) - Math.log10(20)) * (Wd - L - R);
    const ys0 = ser[k], vals = ys0.concat([pv, fv]).filter(v => isFinite(v));
    let lo = Math.min(...vals), hi = Math.max(...vals); if (k === 'edge') hi = Math.min(hi, 0.5);
    const pad = (hi - lo) * 0.08 || 0.01; lo -= pad; hi += pad;
    const ys = v => T + (1 - (v - lo) / (hi - lo)) * (Hd - T - B);
    let h = '';
    for (const s of [20, 100, 1000, 10000, 100000, 1000000]) h += `<line x1="${xs(s)}" x2="${xs(s)}" y1="${T}" y2="${Hd-B}" stroke="#26304b"/><text x="${xs(s)}" y="${Hd-6}" fill="#93a0bd" font-size="11" text-anchor="middle">${s >= 1000 ? short(s) : s}</text>`;
    for (let i = 0; i <= 4; i++){ const v = lo + (hi - lo) * i / 4; h += `<text x="${L-4}" y="${ys(v)+4}" fill="#93a0bd" font-size="11" text-anchor="end">${v.toFixed(k === 'growth' ? 3 : 2)}</text>`; }
    h += `<line x1="${L}" x2="${Wd-R}" y1="${ys(fv)}" y2="${ys(fv)}" stroke="#ffd166" stroke-width="1.5"/>`;
    if (pv >= lo && pv <= hi) h += `<line x1="${L}" x2="${Wd-R}" y1="${ys(pv)}" y2="${ys(pv)}" stroke="#5aa9ff" stroke-width="1.5" stroke-dasharray="5 4"/>`;
    h += ser.s.map((s, i) => { const v = ys0[i]; return v >= lo && v <= hi ? `<circle cx="${xs(s).toFixed(1)}" cy="${ys(v).toFixed(1)}" r="1.6" fill="#e6ebf7" opacity=".7"/>` : ''; }).join('');
    const pts = []; for (let i = 0; i <= 120; i++){ const s = E.rows[0] * (Smax / E.rows[0]) ** (i / 120), v = fForm[k](fits[k], s); if (v >= lo && v <= hi) pts.push(`${xs(s).toFixed(1)},${ys(v).toFixed(1)}`); }
    h += `<polyline points="${pts.join(' ')}" fill="none" stroke="#5aa9ff" stroke-width="2"/>`;
    svg.setAttribute('viewBox', `0 0 ${Wd} ${Hd}`); svg.innerHTML = h;
  }
}
addEventListener('resize', () => { if (S.mode === 'pred') charts(); });

function fitView(){
  const {D} = G;
  controls.target.set(W*0.5, HZ*0.24, -D*0.5);
  const r = 0.5 * Math.hypot(W + 8, HZ + 6, D + 8), half = THREE.MathUtils.degToRad(camera.fov / 2);
  const fit = r / Math.sin(Math.min(half, Math.atan(Math.tan(half) * camera.aspect)));
  camera.position.copy(controls.target).addScaledVector(new THREE.Vector3(0.42, 0.62, 0.66).normalize(), fit * 0.68);
  controls.update(); render();
}

// ---------- picking: walk the ray across the block grid ----------
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2(), tip = $('tip');
let hovered = -1, needs = true;
function floorRay(){        // in block units
  const {sx, sy, k} = G, o = ray.ray.origin, d = ray.ray.direction;
  return {ox:o.x/(sx*k), oy:-o.z/(sy*k), oz:o.y, dx:d.x/(sx*k), dy:-d.z/(sy*k), dz:d.y};
}
function slab(r, nx, ny){
  let t0 = 0, t1 = 1e9;
  for (const [o, d, lo, hi] of [[r.ox, r.dx, 0, nx], [r.oy, r.dy, 0, ny]]){
    if (Math.abs(d) < 1e-12){ if (o < lo || o > hi) return null; continue; }
    let a = (lo - o) / d, b = (hi - o) / d; if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
  }
  return t0 < t1 ? [t0, t1] : null;
}
function pickBar(){
  const {nbx:nx, nby:ny, cellAt, hgt} = G, r = floorRay(), tt = slab(r, nx, ny); if (!tt) return -1;
  let [t, tEnd] = tt; t += 1e-6;
  let x = r.ox + r.dx*t, y = r.oy + r.dy*t, i = Math.min(nx-1, Math.floor(x)), j = Math.min(ny-1, Math.floor(y));
  const stX = r.dx > 0 ? 1 : -1, stY = r.dy > 0 ? 1 : -1, dX = Math.abs(1 / r.dx), dY = Math.abs(1 / r.dy);
  let tX = r.dx === 0 ? Infinity : t + (r.dx > 0 ? (i + 1 - x) : (x - i)) * dX, tY = r.dy === 0 ? Infinity : t + (r.dy > 0 ? (j + 1 - y) : (y - j)) * dY;
  for (let n = 0; n < nx + ny + 2; n++){
    const tOut = Math.min(tX, tY, tEnd), it = cellAt[j*nx + i];
    const zIn = r.oz + r.dz*t, zOut = r.oz + r.dz*tOut;
    if (Math.min(zIn, zOut) < 0) return -1;
    if (it >= 0 && Math.min(zIn, zOut) <= hgt[it]) return it;
    if (tOut >= tEnd) return -1;
    t = tOut;
    if (tX < tY){ i += stX; tX += dX; } else { j += stY; tY += dY; }
    if (i < 0 || j < 0 || i >= nx || j >= ny) return -1;
  }
  return -1;
}
function smAt(x, y){        // block units
  const {nbx:nx, nby:ny, sm} = G; x -= 0.5; y -= 0.5;
  if (nx < 2 || ny < 2) return sm[0];
  const i = Math.max(0, Math.min(nx-2, Math.floor(x))), j = Math.max(0, Math.min(ny-2, Math.floor(y)));
  const fx = Math.min(1, Math.max(0, x - i)), fy = Math.min(1, Math.max(0, y - j));
  return (sm[j*nx+i]*(1-fx) + sm[j*nx+i+1]*fx)*(1-fy) + (sm[(j+1)*nx+i]*(1-fx) + sm[(j+1)*nx+i+1]*fx)*fy;
}
function pickSurface(){
  const {nbx, nby, sz} = G, r = floorRay(), tt = slab(r, nbx, nby); if (!tt) return null;
  const [t0, t1] = tt, step = 0.25 / Math.max(1e-6, Math.hypot(r.dx, r.dy));
  for (let t = t0; t <= t1; t += step){
    const x = r.ox + r.dx*t, y = r.oy + r.dy*t, z = r.oz + r.dz*t;
    if (z < 0) return null;
    if (z <= smAt(x, y) * sz) return [x, y];
  }
  return null;
}
function setHover(i){
  if (!bars || i === hovered) return;
  const col = new THREE.Color();
  if (hovered >= 0 && hovered < G.m) bars.setColorAt(hovered, cmap(G.IV[hovered] / G.vmax, col));
  hovered = i;
  if (i >= 0) bars.setColorAt(i, col.set('#ffffff'));
  bars.instanceColor.needsUpdate = true; render();
}
function cellHTML(i){
  const s = CS[i], o = CO[i], e = s - o, n = CN[i], mm = MM.get(i);
  return `<b>e = ${e} <span class="r">÷2</span> · o = ${o} <span class="g">×3+1</span></b><br>
  <span class="k">total steps (row)</span> ${s}<br>
  <span class="k">numbers in square</span> <b>${CEX[i] ? fmt(n) : approx(n)}</b> <span class="k">(${CEX[i] ? 'exact' : 'k<sub>x</sub> model'})</span><br>
  <span class="k">share of row's largest</span> ${(100*n/ROWMAX[s]).toFixed(1)}%<br>
  <span class="k">share of row ${s}</span> ${(100 * 10**(Math.log10(n) - ROWLOG[s])).toPrecision(3)}%`
  + (mm ? `<br><span class="k">smallest</span> ${big(mm[0])}<br><span class="k">largest</span> ${big(mm[1])}` : '');
}
function itemHTML(it){
  const {k, nbx, IB, ISUM, ICNT, IMAX, IEX} = G;
  if (k === 1) return cellHTML(IMAX[it]);
  const bx = IB[it] % nbx, by = Math.floor(IB[it] / nbx);
  const xl = S.layout === 'lattice' ? '÷2 − ×3+1' : 'e', yl = S.layout === 'lattice' ? 'row' : 'o';
  return `<b>block of ${k}×${k} squares</b><br><span class="k">${xl}</span> ${bx*k}–${bx*k+k-1} · <span class="k">${yl}</span> ${by*k}–${by*k+k-1}<br>
  <span class="k">squares in block</span> ${ICNT[it]}<br>
  <span class="k">numbers in block</span> <b>${IEX[it] ? fmt(ISUM[it]) : approx(ISUM[it])}</b><br>
  <span class="k">average per square</span> ${approx(ISUM[it] / ICNT[it])}<br>
  <span class="k">largest square in block:</span><br>${cellHTML(IMAX[it])}`;
}
let lastEv = null, pend = false;
function onMove(ev){ lastEv = ev; if (!pend){ pend = true; requestAnimationFrame(hover); } }
function hover(){
  pend = false; const ev = lastEv; if (!ev || !G.sx) return;
  const r = cv.getBoundingClientRect();
  ptr.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ptr, camera);
  let html = '';
  if (S.mode === 'pred'){
    const hit = predMesh && ray.intersectObject(predMesh, false)[0];
    if (!hit){ tip.style.display = 'none'; return; }
    const x = hit.point.x / G.sx, y = -hit.point.z / G.sy;
    const [rr, al] = S.layout === 'lattice' ? [y, y > 0 ? (y - x) / (2*y) : 0] : [x + y, x + y > 0 ? y / (x + y) : 0];
    const Sv = psToS(S.ps), s = Sv === Infinity ? Infinity : rr * Sv, g = gAt(s, al), top = S.src === 'exact' ? EXMAX : MAXROW;
    html = `<b>row = ${rr.toFixed(3)}·S, o/s = ${al.toFixed(4)}</b><br>
      <span class="k">log₁₀(count) / row</span> ${isNaN(g) ? '—' : g.toFixed(5)}<br>
      <span class="k">from</span> ${s === Infinity ? 'the predicted limit g∞' : s <= top ? 'the data, row ' + fmt(s) : 'the fitted trend at row ' + (s < 1e6 ? fmt(s) : sci(s, 2))}<br>
      <span class="k">k<sub>x</sub> formula limit here</span> ${(fInterp(al) / Math.LN10).toFixed(5)}`;
  } else if (S.mode === 'limit'){
    const hit = limitMesh && ray.intersectObject(limitMesh, false)[0];
    if (!hit){ tip.style.display = 'none'; return; }
    const x = hit.point.x / G.sx, y = -hit.point.z / G.sy;
    const [rr, al] = S.layout === 'lattice' ? [y, y > 0 ? (y - x) / (2*y) : 0] : [x + y, x + y > 0 ? y / (x + y) : 0];
    const h = rr * fInterp(al) / Math.LN10, Sr = S.rows, z = G.H.z(rr, al);
    html = `<b>row = ${rr.toFixed(3)}·S, o/s = ${al.toFixed(4)}</b><br>
      <span class="k">${G.H.leg}</span> ${S.height === 'log' ? z.toFixed(5) : (100*z).toPrecision(3) + '%'}<br>
      <span class="k">e/o here</span> ${al > 0 ? ((1 - al) / al).toFixed(2) : '∞'}<br>
      <span class="k">so at S = ${Sr}: square (e ≈ ${Math.round(rr*Sr*(1-al))}, o ≈ ${Math.round(rr*Sr*al)}) holds about 10${sup(Math.round(h*Sr))} numbers</span>`;
  } else if (S.mode === 'exact'){
    const it = pickBar(); setHover(it);
    if (it < 0){ tip.style.display = 'none'; return; }
    html = itemHTML(it);
  } else {
    const p = pickSurface(); if (!p){ tip.style.display = 'none'; return; }
    const [x, y] = p, z = smAt(x, y), it = G.cellAt[Math.floor(y)*G.nbx + Math.floor(x)];
    html = `<b>smoothed height ${fmtZ(z)}</b><br><span class="k">x</span> ${(x*G.k-0.5).toFixed(2)} · <span class="k">y</span> ${(y*G.k-0.5).toFixed(2)}`
         + (it >= 0 ? `<br><span class="k">under the pointer:</span><br>${itemHTML(it)}` : '');
  }
  tip.innerHTML = html; tip.style.display = 'block';
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let lx = ev.clientX - r.left + 16, ly = ev.clientY - r.top + 16;
  if (lx + tw > r.width - 8) lx = ev.clientX - r.left - tw - 16;
  if (ly + th > r.height - 8) ly = Math.max(8, r.height - th - 8);
  tip.style.left = lx + 'px'; tip.style.top = ly + 'px';
}
cv.addEventListener('pointermove', onMove);
cv.addEventListener('pointerleave', () => { lastEv = null; tip.style.display = 'none'; setHover(-1); });

// ---------- render loop ----------
function render(){ needs = true; }
controls.addEventListener('change', render);
function loop(){ requestAnimationFrame(loop); controls.update(); if (needs){ needs = false; renderer.render(scene, camera); } }
const ro = new ResizeObserver(() => {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); render();
});
ro.observe(stage);

// ---------- controls ----------
function save(){ try { localStorage.setItem('c3d5', JSON.stringify(S)); } catch {} }
function syncUI(){
  for (const [id, m] of [['tExact','exact'], ['tSmooth','smooth'], ['tLimit','limit'], ['tPred','pred']]) $(id).setAttribute('aria-selected', S.mode === m);
  document.body.classList.toggle('pred', S.mode === 'pred');
  $('ps').value = S.ps; $('psV').textContent = psLabel(S.ps); $('src').value = S.src; $('fcmp').checked = S.fcmp;
  document.body.classList.toggle('smooth', S.mode === 'smooth');
  document.body.classList.toggle('limit', S.mode === 'limit');
  $('rows').max = MAXROW; $('rows').value = S.rows; $('rowsV').textContent = S.rows;
  $('layout').value = S.layout; $('height').value = S.height;
  $('sig').value = S.sigma; $('sigV').textContent = (+S.sigma).toFixed(1); $('dots').checked = S.dots; $('ldots').checked = S.ldots;
}
let rq = 0;
function rebuild(refit){ cancelAnimationFrame(rq); rq = requestAnimationFrame(() => { hovered = -1; build(); if (refit) fitView(); save(); }); }
function setMode(m){ const was = S.mode; S.mode = m; history.replaceState(null, '', '#' + m); syncUI(); rebuild(['limit','pred'].includes(was) || ['limit','pred'].includes(m)); if (m === 'pred') charts(); }
$('tExact').onclick = () => setMode('exact');
$('tSmooth').onclick = () => setMode('smooth');
$('tLimit').onclick = () => setMode('limit');
$('tPred').onclick = () => setMode('pred');
$('ps').oninput = e => { S.ps = +e.target.value; $('psV').textContent = psLabel(S.ps); updatePred(); };
$('ps').onchange = () => save();
$('src').onchange = e => { S.src = e.target.value; rebuild(false); charts(); };
$('fcmp').onchange = e => { S.fcmp = e.target.checked; rebuild(false); };
let playing = 0;
$('play').onclick = () => {
  if (playing){ cancelAnimationFrame(playing); playing = 0; $('play').textContent = 'Play to ∞'; return; }
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce){ S.ps = 1000; syncUI(); updatePred(); return; }
  let p0 = S.ps >= 1000 ? 0 : S.ps, t0 = performance.now();
  $('play').textContent = 'Pause';
  const tick = now => { S.ps = Math.min(1000, p0 + (now - t0) / 9); $('ps').value = S.ps; $('psV').textContent = psLabel(S.ps); updatePred();
    if (S.ps < 1000) playing = requestAnimationFrame(tick); else { playing = 0; $('play').textContent = 'Play to ∞'; save(); } };
  playing = requestAnimationFrame(tick);
};
$('rows').oninput = e => { $('rowsV').textContent = e.target.value; };
$('rows').onchange = e => { S.rows = +e.target.value; rebuild(S.mode !== 'limit'); };
$('layout').onchange = e => { S.layout = e.target.value; rebuild(true); };
$('height').onchange = e => { S.height = e.target.value; rebuild(S.mode === 'limit'); };
$('sig').oninput = e => { $('sigV').textContent = (+e.target.value).toFixed(1); };
$('sig').onchange = e => { S.sigma = +e.target.value; rebuild(false); };
$('dots').onchange = e => { S.dots = e.target.checked; rebuild(false); };
$('ldots').onchange = e => { S.ldots = e.target.checked; rebuild(false); };
$('reset').onclick = fitView;
$('full').onclick = async () => { try { document.fullscreenElement ? await document.exitFullscreen() : await stage.requestFullscreen(); } catch { stage.scrollIntoView({block:'start'}); } };
document.addEventListener('fullscreenchange', () => { $('full').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'; setTimeout(fitView, 120); });
addEventListener('hashchange', () => { const m = location.hash.slice(1); if (['exact', 'smooth', 'limit', 'pred'].includes(m) && m !== S.mode) setMode(m); });

// ---------- data ----------
const NPARTS = 9;
async function load(){
  let got = 0;
  const parts = await Promise.all(Array.from({length: NPARTS}, async (_, i) => {
    const r = await fetch(`parts/p${i}.bin`); if (!r.ok) throw new Error(`parts/p${i}.bin: ` + r.status);
    const b = new Uint8Array(await r.arrayBuffer()); got += b.length; $('load').textContent = `Loading counts… ${(got/1e6).toFixed(2)} MB`; return b; }));
  $('load').textContent = 'Unpacking…';
  const raw = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const jl = new DataView(raw.buffer, raw.byteOffset).getUint32(0, true);
  const D = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + jl)));
  EXMAX = D.exactMax; MAXROW = D.maxRow; ROWLOG = D.rowsLog10; LIM = D.limit; EXT = D.extrap;
  // model rows: per row [o0, count, first log10×1000]; the rest as second differences (zigzag varints), turned back into steps here
  let ndif = 0; for (const r of D.modelMeta) ndif += r[1] - 1;
  const dif = new Int32Array(ndif), vb = raw.subarray(4 + jl);
  { let k = 0, at = 0;
    for (const [, len] of D.modelMeta){ let prev = 0;
      for (let i = 0; i < len - 1; i++){ let z = 0, sh = 0, b;
        do { b = vb[at++]; z += (b & 0x7F) * 2 ** sh; sh += 7; } while (b & 0x80);
        const x = z % 2 ? -(z + 1) / 2 : z / 2; prev += x; dif[k++] = prev; } } }
  let total = D.cells.length; for (const r of D.modelMeta) total += r[1];
  CS = new Int16Array(total); CO = new Int16Array(total); CN = new Float64Array(total); CEX = new Uint8Array(total);
  for (const [s, o, e, n, mn, mx] of D.cells){ CS[NC] = s; CO[NC] = o; CN[NC] = n; CEX[NC] = 1; if (mn != null) MM.set(NC, [mn, mx]); NC++; }
  let p = 0;
  D.modelMeta.forEach(([o0, len, q0], k) => {
    const s = EXMAX + 1 + k; let q = q0;
    for (let i = 0; i < len; i++){
      if (i > 0) q += dif[p++];
      if (q >= -301){ CS[NC] = s; CO[NC] = o0 + i; CN[NC] = 10 ** (q / 1000); CEX[NC] = 0; NC++; }
    }
  });
  CS = CS.subarray(0, NC); CO = CO.subarray(0, NC); CN = CN.subarray(0, NC); CEX = CEX.subarray(0, NC);
  for (let i = 0; i < NC; i++){ const s = CS[i]; if (!(ROWMAX[s] >= CN[i])) ROWMAX[s] = CN[i]; }
  let i = 0; for (let s = 0; s <= MAXROW; s++){ while (i < NC && CS[i] <= s) i++; ROWEND[s] = i; }
  for (let s = 0; s <= MAXROW; s++){      // dense log10 count per row, NaN where a square is empty
    const a = s ? ROWEND[s-1] : 0, b = ROWEND[s]; let om = 0; for (let j = a; j < b; j++) om = Math.max(om, CO[j]);
    const r = new Float32Array(om + 1).fill(NaN); for (let j = a; j < b; j++) if (CN[j] >= 1) r[CO[j]] = Math.log10(CN[j]); ROWD[s] = r; }
  S.rows = Math.min(Math.max(4, S.rows || MAXROW), MAXROW);
}
load().then(() => { $('load').remove(); syncUI(); build(); fitView(); loop(); if (S.mode === 'pred') charts(); document.fonts?.ready.then(() => rebuild(false)); })
      .catch(err => { $('load').textContent = 'Could not load the counts (' + err.message + ').'; });
}
