// The star brain: a round cloud of small linked stars, and the real stars inside it.
// Star glow, wobble and halo: ported from jarvisOrbRenderer.js by bertrandmbanwi (MIT, commit d17d396).
// Neighbour lines: the three.js "drawrange" example (MIT, r170), computed once and not every frame.
// snoise below: 3D simplex noise by Ian McEwan, Ashima Arts, and Stefan Gustavson (MIT, webgl-noise). THIRD-PARTY-NOTICES.md.
import * as THREE from '../vendor/three/three.module.min.js';
import { rand, inBody } from './data.js';
const NOISE = /* glsl */`
vec3 m9(vec3 x){return x-floor(x*(1./289.))*289.;} vec4 m9(vec4 x){return x-floor(x*(1./289.))*289.;} vec4 perm(vec4 x){return m9(((x*34.)+1.)*x);}
float snoise(vec3 v){const vec2 C=vec2(1./6.,1./3.);vec3 i=floor(v+dot(v,vec3(C.y)));vec3 x0=v-i+dot(i,vec3(C.x));vec3 g=step(x0.yzx,x0.xyz);vec3 l=1.-g;vec3 i1=min(g,l.zxy);vec3 i2=max(g,l.zxy);
vec3 x1=x0-i1+C.x;vec3 x2=x0-i2+C.y;vec3 x3=x0-.5;i=m9(i);vec4 p=perm(perm(perm(i.z+vec4(0.,i1.z,i2.z,1.))+i.y+vec4(0.,i1.y,i2.y,1.))+i.x+vec4(0.,i1.x,i2.x,1.));
vec4 j=p-49.*floor(p*(1./49.));vec4 x_=floor(j*(1./7.));vec4 y_=floor(j-7.*x_);vec4 xx=(x_*2.+.5)/7.-1.;vec4 yy=(y_*2.+.5)/7.-1.;vec4 h=1.-abs(xx)-abs(yy);
vec4 b0=vec4(xx.xy,yy.xy);vec4 b1=vec4(xx.zw,yy.zw);vec4 s0=floor(b0)*2.+1.;vec4 s1=floor(b1)*2.+1.;vec4 sh=-step(h,vec4(0.));vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
vec3 g0=vec3(a0.xy,h.x);vec3 g1=vec3(a0.zw,h.y);vec3 g2=vec3(a1.xy,h.z);vec3 g3=vec3(a1.zw,h.w);vec4 n=1.79284291400159-.85373472095314*vec4(dot(g0,g0),dot(g1,g1),dot(g2,g2),dot(g3,g3));
g0*=n.x;g1*=n.y;g2*=n.z;g3*=n.w;vec4 m=max(.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);m=m*m;return 42.*dot(m*m,vec4(dot(g0,x0),dot(g1,x1),dot(g2,x2),dot(g3,x3)));}
uniform float uT; vec3 wob(vec3 p){ return p + normalize(p + 1e-4)*snoise(p*1.1 + uT*.05)*.035; }`;
const add = (o) => new THREE.ShaderMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, ...o });

export function makeCloud(count = 3600, R = [3.5, 2.3, 1.9]) {
  const r = rand(0x4a415256), pos = [], home = [], look = [], U = { uGo: { value: 0 }, uT: { value: 0 }, uPR: { value: 1 }, uA: { value: 1 }, uIn: { value: new THREE.Color('#ffd9c0') }, uMid: { value: new THREE.Color('#b9a4ff') }, uOut: { value: new THREE.Color('#5f8dff') } };
  for (let i = 0; i < count; i++) {
    const u = r() * 2 - 1, t = r() * 6.2832, q = Math.sqrt(1 - u * u), k = Math.pow(r(), 0.62) * (r() < 0.06 ? 1.22 : 1), size = Math.min(5.2, 0.85 * Math.pow(1 - r() * 0.985, -0.42)); // few big, many tiny
    pos.push(q * Math.cos(t) * k * R[0], u * k * R[1], q * Math.sin(t) * k * R[2]); { const x = q * Math.cos(t) * k * 4.6; home.push(x, inBody(x, u * k * 0.74), 0.4); } look.push(size, k, r());
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('look', new THREE.Float32BufferAttribute(look, 3)); g.setAttribute('home', new THREE.Float32BufferAttribute(home, 3));
  const pts = new THREE.Points(g, add({ uniforms: U, vertexShader: NOISE + /* glsl */`uniform float uPR,uGo; attribute vec3 home; attribute vec3 look; varying float vA; varying float vK;
    void main(){ vec4 mv=modelViewMatrix*vec4(wob(mix(home,position,uGo)),1.); gl_Position=projectionMatrix*mv; float d=max(-mv.z,.4);
      float tw=.8+.2*sin(uT*(.4+look.z)+look.z*40.); gl_PointSize=clamp(look.x*4.1*uPR*pow(9./d,.6),2.,34.*uPR); vK=look.y; vA=(.20+.13*look.x)*tw*smoothstep(.5,1.6,d); }`,
    fragmentShader: /* glsl */`uniform vec3 uIn,uMid,uOut; uniform float uA; varying float vA,vK; void main(){ float d=length(gl_PointCoord-.5); if(d>.5) discard; float core=exp(-d*d*120.), glow=exp(-d*d*18.);
      vec3 c=mix(mix(uIn,uMid,smoothstep(0.,.45,vK)),uOut,smoothstep(.4,1.,vK)); gl_FragColor=vec4(mix(c,vec3(1.),core*.7)*(core*.95+glow*.42)*vA*uA*2.1,1.); }` }));
  pts.frustumCulled = false; pts.renderOrder = -20;
  // each star is joined to its two nearest neighbours, if they are close
  const seg = [], segH = [], fade = [], n = pos.length / 3, seen = new Set();
  for (let i = 0; i < n; i += 1) { if (look[i * 3] < 0.95) continue; const best = []; for (let j = 0; j < n; j++) { if (j === i) continue; const d = (pos[i * 3] - pos[j * 3]) ** 2 + (pos[i * 3 + 1] - pos[j * 3 + 1]) ** 2 + (pos[i * 3 + 2] - pos[j * 3 + 2]) ** 2; if (d < 0.055 && (best.length < 2 || d < best[1][0])) { best.push([d, j]); best.sort((a, b) => a[0] - b[0]); best.length = Math.min(2, best.length); } }
    for (const [d, j] of best) { const k = i < j ? i * n + j : j * n + i; if (seen.has(k)) continue; seen.add(k); for (const q of [i, j]) { seg.push(pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]); segH.push(home[q * 3], home[q * 3 + 1], home[q * 3 + 2]); } const a = (1 - Math.sqrt(d / 0.055)) * (0.35 + 0.65 * look[i * 3 + 1]); fade.push(a, a); } }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3)); lg.setAttribute('home', new THREE.Float32BufferAttribute(segH, 3)); lg.setAttribute('a', new THREE.Float32BufferAttribute(fade, 1));
  const lines = new THREE.LineSegments(lg, add({ uniforms: U, vertexShader: NOISE + `uniform float uGo; attribute vec3 home; attribute float a; varying float vA; void main(){ vA=a*uGo; gl_Position=projectionMatrix*modelViewMatrix*vec4(wob(mix(home,position,uGo)),1.); }`, fragmentShader: `uniform vec3 uMid,uOut; uniform float uA; varying float vA; void main(){ gl_FragColor=vec4(mix(uMid,uOut,.5)*vA*.62*uA,1.); }` }));
  lines.frustumCulled = false; lines.renderOrder = -21;
  const group = new THREE.Group(); group.add(lines, pts); return { group, U, lines };
}

const SIZE = { project: 210, folder: 34, agent: 30, file: 7 }; // width in pixels of the whole glow on a 1080-high window
export function makeStars(stars) {
  const n = stars.length, f = (k) => new THREE.Float32BufferAttribute(new Float32Array(n * k), k), g = new THREE.BufferGeometry(), c = new THREE.Color();
  const P = f(3), C = f(3), S = f(4), H = f(1), O = f(3);
  stars.forEach((s, i) => { P.setXYZ(i, ...s.p); O.setXYZ(i, ...s.home); c.set(s.tint); C.setXYZ(i, c.r, c.g, c.b); const kind = { project: 0, folder: 1, agent: 2, file: 3 }[s.kind]; s.size = SIZE[s.kind] * (s.kind === 'folder' ? (s.deep ? 0.78 : 0.9 + Math.min(0.5, Math.log10(s.count + 1) * 0.2)) : s.empty ? 0.72 : 1); S.setXYZW(i, s.size, kind, (i * 0.618) % 1, 1); H.setX(i, 1); });
  g.setAttribute('position', P); g.setAttribute('tint', C); g.setAttribute('look', S); g.setAttribute('light', H); g.setAttribute('home', O);
  const U = { uT: { value: 0 }, uPR: { value: 1 }, uNear: { value: 0 }, uGo: { value: 0 } };
  const m = add({ uniforms: U, vertexShader: /* glsl */`uniform float uT,uPR,uNear,uGo; attribute vec3 home; attribute vec3 tint; attribute vec4 look; attribute float light; varying vec3 vC; varying float vK,vA,vPx;
    void main(){ vec4 mv=modelViewMatrix*vec4(mix(home,position,uGo),1.); gl_Position=projectionMatrix*mv; float d=max(-mv.z,.2); float k=look.y; float grow=pow(9./d, k<.5?.22:k<2.5?.62:.85);
      float px=look.x*uPR*grow; if(k>2.5) px=clamp(px,2.,26.*uPR); gl_PointSize=min(px,520.); vPx=px; vK=k; vC=tint;
      float tw=1.+.05*sin(uT*(.5+look.z)+look.z*30.); vA=light*tw*(k>2.5? mix(.25,1.,uNear):1.); }`,
    fragmentShader: /* glsl */`uniform float uNear; varying vec3 vC; varying float vK,vA,vPx; void main(){ vec2 q=(gl_PointCoord-.5)*2.; float r=length(q); if(r>1.) discard; float edge=smoothstep(1.,.55,r); vec3 col;
      if(vK<.5){ float core=exp(-r*r*900.)*1.6+exp(-r*r*190.)*.95; float halo=exp(-r*r*26.)*.42+exp(-r*4.6)*.20; vec2 a=abs(q);
        float sp=exp(-a.y*110.)*exp(-a.x*3.6)+exp(-a.x*110.)*exp(-a.y*3.6); vec2 e=abs(vec2(q.x+q.y,q.x-q.y))*.7071; sp+=.35*(exp(-e.y*120.)*exp(-e.x*8.)+exp(-e.x*120.)*exp(-e.y*8.));
        col=vec3(1.)*core+vC*halo+mix(vC,vec3(1.),.6)*sp*.85; }
      else if(vK<1.5){ float core=exp(-r*r*46.)*1.25; col=vec3(1.)*core+vC*(exp(-r*r*7.)*.42); }
      else if(vK<2.5){ float core=exp(-r*r*70.)*1.25; float ring=exp(-pow((r-.56)*max(vPx,18.)*.42,2.))*mix(.30,.75,uNear); col=vec3(1.)*core+mix(vC,vec3(1.),.45)*(ring+exp(-r*r*9.)*.2); }
      else { col=mix(vC,vec3(1.),.45)*(exp(-r*r*14.)*1.1+exp(-r*r*4.)*.25); }
      gl_FragColor=vec4(col*edge*vA,1.); }` });
  const pts = new THREE.Points(g, m); pts.frustumCulled = false; pts.renderOrder = 20;
  // faint lines from a project to its own agents and folders (one Map of id to star, not a search per deep folder: S98, #848)
  const seg = [], segH = [], lc = [], who = [], ids = new Map(); for (const s of stars) if (!ids.has(s.id)) ids.set(s.id, s); for (const s of stars) if (s.kind === 'folder' || s.kind === 'agent') { const a = (s.deep && ids.get(`${s.root}/${s.path.split('/')[0]}`)) || s.parent; seg.push(...a.p, ...s.p); segH.push(...a.home, ...s.home); c.set(s.tint); lc.push(c.r, c.g, c.b, 0.9, c.r, c.g, c.b, 0.25); who.push(s); }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3)); lg.setAttribute('home', new THREE.Float32BufferAttribute(segH, 3)); lg.setAttribute('col', new THREE.Float32BufferAttribute(lc, 4)); const L = new THREE.Float32BufferAttribute(new Float32Array(who.length * 2).fill(1), 1); lg.setAttribute('light', L);
  const lines = new THREE.LineSegments(lg, add({ uniforms: { uGo: U.uGo }, vertexShader: `uniform float uGo; attribute vec3 home; attribute vec4 col; attribute float light; varying vec3 vC; void main(){ vC=col.rgb*col.a*light; gl_Position=projectionMatrix*modelViewMatrix*vec4(mix(home,position,uGo),1.); }`, fragmentShader: `varying vec3 vC; void main(){ gl_FragColor=vec4(vC*.34,1.); }` })); lines.frustumCulled = false; lines.renderOrder = 19;
  const group = new THREE.Group(); group.add(lines, pts);
  // light(fn): how bright each star is, 1 = normal
  return { group, U, light(fn) { stars.forEach((s, i) => H.setX(i, fn(s))); H.needsUpdate = true; who.forEach((s, i) => { const v = fn(s); L.setX(i * 2, v); L.setX(i * 2 + 1, v); }); L.needsUpdate = true; }, dispose() { g.dispose(); lg.dispose(); m.dispose(); lines.material.dispose(); } };
}
