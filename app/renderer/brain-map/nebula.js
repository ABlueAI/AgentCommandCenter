// The one nebula: a real photograph of Orion (ESO/G. Beccari, CC BY 4.0), its own stars taken out and recoloured.
// From outside you see it only through the shark's body. As you fly in it opens until it fills the view.
// Both use the same picture at the same place on the screen, so there is no jump between them.
import * as THREE from '../vendor/three/three.module.min.js';
const GAS = /* glsl */`uniform sampler2D map; uniform float uAsp,uZoom,uT,uGain,uOpen; uniform vec2 uAt,uLook; uniform vec4 uC;
uniform vec3 uCool,uWarm,uHeart; uniform vec4 uMood; float lum(vec3 c){ return dot(c,vec3(.3,.5,.2)); }
vec3 gas(vec2 v, out float h){ float w=.88/uZoom; vec2 uv=uAt+v*.5*vec2(w, w/uAsp*1.288);
  uv+=vec2(sin(uv.y*7.+uT*.05)+.5*sin(uv.y*15.-uT*.04),cos(uv.x*6.-uT*.045)+.5*cos(uv.x*13.+uT*.035))*.0022;  // slow drift
  h=sqrt(lum(textureLod(map,uv,6.).rgb)); uv+=uLook*(.05-.16*h);                                            // depth: bright gas moves more
  vec3 c=pow(texture2D(map,uv).rgb,vec3(1.08)); float l=lum(c), k=sqrt(l), t=c.r/(c.r+c.b+.002);
  vec3 p=mix(mix(uCool,uWarm,smoothstep(.12,.72,t)),uHeart,smoothstep(.5,.82,k)); c=mix(c,p/max(lum(p),.12)*l,uMood.x+step(.01,uMood.x)*(.9-uMood.x)*smoothstep(.42,.75,k)); c=max(mix(vec3(l),c,uMood.y),0.); // the chosen colours
  c*=uMood.z*mix(1.,smoothstep(.02,.5,k)*1.15,uMood.w)*uGain; float m=max(c.r,max(c.g,c.b)); return uMood.z>1.? c/sqrt(1.+.9*m*m) : c; } /* the soft limit keeps cloud detail, and keeps the stars brightest */`;
// "A Rich", picked by Blue on 2026-12-24 (the others are in v2/src-colour-options). cool, warm and heart repaint the photo's own
// blue parts, pink parts and bright middle; mix is how much, sat is colour strength, gain is brightness, deep darkens the dark parts.
const RICH = { cool: '#4a30ff', warm: '#ff4a9c', heart: '#ffb4c8', mix: 0.12, sat: 1.35, gain: 1.4, deep: 0.3 };
export function makeNebula(url, ready) {
  const tex = new THREE.TextureLoader().load(url, ready, undefined, () => ready(new Error('picture')));
  tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping; tex.anisotropy = 4;
  const v = (n) => ({ value: n }), U = { map: v(tex), uAsp: v(1.7), uAt: v(new THREE.Vector2(0.47, 0.60)), uLook: v(new THREE.Vector2()), uZoom: v(1), uT: v(0), uC: v(new THREE.Vector4(0, 0, 0.5, 0.2)), uGain: v(1), uOpen: v(0), uRes: v(new THREE.Vector2(1, 1)), uSkin: v(1), uCool: v(new THREE.Color()), uWarm: v(new THREE.Color()), uHeart: v(new THREE.Color()), uMood: v(new THREE.Vector4()) };
  { const c = RICH; U.uCool.value.set(c.cool); U.uWarm.value.set(c.warm); U.uHeart.value.set(c.heart); U.uMood.value.set(c.mix, c.sat, c.gain, c.deep); }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: U, transparent: true, depthTest: false, depthWrite: false, vertexShader: 'varying vec2 v; void main(){ v=position.xy; gl_Position=vec4(position.xy,.9999,1.); }',
    fragmentShader: GAS + /* glsl */`varying vec2 v; void main(){ if(uOpen<.002) discard; float h; vec3 c=gas(v,h);
      float r=length((v-uC.xy)/uC.zw)-(h-.4)*1.6*uOpen, R=uOpen*uOpen*9.; float a=1.-smoothstep(R*.35,R+.001,r); a=mix(a,1.,smoothstep(.8,1.,uOpen)); // spills out of the body as you near it
      c*=1.-.45*smoothstep(.75,1.5,length(v*vec2(.95,1.)))*uOpen; gl_FragColor=vec4(c+vec3(.0012,.0016,.005),a); }` }));
  m.frustumCulled = false; m.renderOrder = -900;
  const skin = (sharkU, vertexShader, fin) => new THREE.ShaderMaterial({ uniforms: { ...sharkU, ...U, uCoreScale: v(fin ? 1 : 0.985) }, transparent: true, depthWrite: false, side: fin ? THREE.DoubleSide : THREE.FrontSide, vertexShader,
    fragmentShader: GAS + /* glsl */`uniform vec2 uRes; uniform float uSkin; varying vec3 vN; varying vec3 vV; void main(){ float h; vec3 c=gas(gl_FragCoord.xy/uRes*2.-1.,h); c=mix(c,max(mix(vec3(lum(c)),c,1.45),0.),1.-uOpen); c/=1.+1.35*lum(c)*(1.-uOpen); // keep the heart of the gas from burning out to white
      float n=abs(dot(normalize(vN),normalize(vV)));
      gl_FragColor=vec4(c${fin ? '*.8, .5*uSkin' : ', smoothstep(.03,.6,n)*.97*uSkin'}); }` });
  return { mesh: m, U, skin };
}
