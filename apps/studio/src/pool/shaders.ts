/** GLSL for the pool. World units: the viewport is 10 units tall at the deck; y is up, z points at the viewer. */

/** Ambient swell that never stops, added to the simulated ripples everywhere they are read. */
const SWELL = /* glsl */ `
uniform float uTime;
vec2 swell(vec2 p) {
  p += 0.35 * vec2(sin(p.y * 0.9 + uTime * 0.31), cos(p.x * 0.8 - uTime * 0.27));
  vec2 g = vec2(0.0);
  g += 0.036 * vec2( 0.86,  0.50) * cos(dot(p, vec2( 0.86,  0.50)) * 2.1 + uTime * 0.90);
  g += 0.046 * vec2(-0.42,  0.91) * cos(dot(p, vec2(-0.42,  0.91)) * 3.0 - uTime * 1.05);
  g += 0.050 * vec2( 0.97, -0.24) * cos(dot(p, vec2( 0.97, -0.24)) * 4.3 + uTime * 1.30);
  g += 0.044 * vec2( 0.31,  0.95) * cos(dot(p, vec2( 0.31,  0.95)) * 5.9 - uTime * 1.55);
  g += 0.026 * vec2(-0.78, -0.62) * cos(dot(p, vec2(-0.78, -0.62)) * 8.3 + uTime * 1.90);
  return g;
}
uniform sampler2D uSim;
uniform vec4 uDomain;   // min.xz, size.xz of the simulated water
uniform vec2 uTexel;
vec2 slope(vec2 p) {
  vec2 uv = (p - uDomain.xy) / uDomain.zw, e = uTexel * 1.6;
  float l = texture(uSim, uv - vec2(e.x, 0.0)).r, r = texture(uSim, uv + vec2(e.x, 0.0)).r;
  float d = texture(uSim, uv - vec2(0.0, e.y)).r, u = texture(uSim, uv + vec2(0.0, e.y)).r;
  return vec2(r - l, u - d) / (2.0 * e * uDomain.zw) + swell(p);
}
`;

const HEAD = /* glsl */ `precision highp float;
precision highp sampler2D;
`;

export const FULLSCREEN_VERT = /* glsl */ `${HEAD}
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** Height-field wave equation: r = height, g = velocity. One capsule-shaped push per step. */
export const SIM_FRAG = /* glsl */ `${HEAD}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSim;
uniform vec2 uTexel;
uniform vec2 uSize;
uniform vec4 uPush;     // segment a.xz, b.xz relative to the domain
uniform vec2 uPushAmt;  // radius, strength
void main() {
  vec2 s = texture(uSim, vUv).rg;
  float avg = 0.25 * (
    texture(uSim, vUv + vec2(uTexel.x, 0.0)).r + texture(uSim, vUv - vec2(uTexel.x, 0.0)).r +
    texture(uSim, vUv + vec2(0.0, uTexel.y)).r + texture(uSim, vUv - vec2(0.0, uTexel.y)).r);
  s.g = (s.g + (avg - s.r) * 1.1) * 0.986;
  s.r = (s.r + s.g) * 0.9985;
  if (uPushAmt.y != 0.0) {
    vec2 p = vUv * uSize, ab = uPush.zw - uPush.xy;
    float t = clamp(dot(p - uPush.xy, ab) / max(dot(ab, ab), 1e-5), 0.0, 1.0);
    float d = length(p - uPush.xy - ab * t) / uPushAmt.x;
    s.r -= uPushAmt.y * exp(-d * d * 2.0);
  }
  o = vec4(s, 0.0, 1.0);
}
`;

/** Each surface cell is carried along its refracted sun ray to the floor; light = old area / new area. */
export const CAUSTIC_VERT = /* glsl */ `${HEAD}
in vec3 position;
${SWELL}
uniform vec4 uLit;      // min.xz, size.xz of the water the sun reaches
uniform vec3 uSun;
uniform float uDepth;
out vec2 vOld;
out vec2 vNew;
void main() {
  vec2 p = uLit.xy + position.xy * uLit.zw;
  vec2 g = slope(p);
  vec3 r0 = refract(-uSun, vec3(0.0, 1.0, 0.0), 0.75);
  vec3 r1 = refract(-uSun, normalize(vec3(-g.x, 1.0, -g.y)), 0.75);
  vOld = p + r0.xz / -r0.y * uDepth;
  vNew = p + r1.xz / -r1.y * uDepth;
  gl_Position = vec4((vNew - uDomain.xy) / uDomain.zw * 2.0 - 1.0, 0.0, 1.0);
}
`;
export const CAUSTIC_FRAG = /* glsl */ `${HEAD}
in vec2 vOld;
in vec2 vNew;
out vec4 o;
void main() {
  vec2 ox = dFdx(vOld), oy = dFdy(vOld), nx = dFdx(vNew), ny = dFdy(vNew);
  float a = abs(ox.x * oy.y - ox.y * oy.x) / max(abs(nx.x * ny.y - nx.y * ny.x), 1e-7);
  o = vec4(vec3(min(a, 7.0) * 0.14), 1.0);
}
`;

/** The whole set in one pass: limestone deck, pool walls and floor through the surface, sky in the reflection. */
export const VIEW_FRAG = /* glsl */ `${HEAD}
in vec2 vUv;
out vec4 o;
${SWELL}
uniform mat4 uUnproject;
uniform vec3 uEye;
uniform vec3 uSun;
uniform vec4 uPool;     // min.xz, max.xz
uniform float uLevel;   // water surface, below the deck at y = 0
uniform float uDepth;   // water depth
uniform sampler2D uCaustic;
uniform sampler2D uStone;
uniform sampler2D uSky;
uniform vec3 uBox;      // type block: x, z, turn
uniform vec3 uBoxHalf;

const vec3 SUNLIGHT = vec3(1.00, 0.95, 0.85);
const vec3 SKYLIGHT = vec3(0.36, 0.41, 0.46);

vec3 stone(vec2 p, vec2 dx, vec2 dy) {
  vec3 c = textureGrad(uStone, p, dx, dy).rgb;
  c *= c;
  float l = dot(c, vec3(0.3, 0.6, 0.1));
  return mix(vec3(l), c, 0.20) / 0.36;
}
vec3 sky(vec3 d) {
  vec2 uv = vec2(atan(d.z, d.x) / 6.28318 + 0.62, 0.5 + asin(clamp(d.y, -1.0, 1.0)) / 3.14159);
  vec3 c = textureLod(uSky, uv, 0.0).rgb;
  c *= c;
  return c / max(1.0 - c, 0.06);
}
// soft shadow of the block, after iq's boxSoftShadow
float blockLight(vec3 p) {
  if (uBoxHalf.x <= 0.0) return 1.0;
  float c = cos(uBox.z), s = sin(uBox.z);
  vec3 q = p - vec3(uBox.x, uBoxHalf.y, uBox.y);
  vec3 ro = vec3(c * q.x - s * q.z, q.y, s * q.x + c * q.z);
  vec3 rd = vec3(c * uSun.x - s * uSun.z, uSun.y, s * uSun.x + c * uSun.z);
  vec3 m = 1.0 / rd, n = m * ro, k = abs(m) * uBoxHalf;
  vec3 t1 = -n - k, t2 = -n + k;
  float tN = max(max(t1.x, t1.y), t1.z), tF = min(min(t2.x, t2.y), t2.z);
  float sun = smoothstep(-0.05, 0.05, tN - tF);
  vec3 e = max(abs(ro) - uBoxHalf, 0.0);
  return sun * mix(1.0, smoothstep(-0.1, 0.8, length(e)), 0.45);
}
void main() {
  vec4 far = uUnproject * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize(far.xyz / far.w - uEye);
  vec3 p = uEye + rd * (-uEye.y / rd.y);
  vec2 dx = dFdx(p.xz), dy = dFdy(p.xz);
  vec2 q = max(uPool.xy - p.xz, p.xz - uPool.zw);
  float rim = max(q.x, q.y);           // > 0 on the deck
  vec3 col;
  if (rim > 0.0) {
    const float S = 1.0 / 8.5;
    bool coping = rim < 0.62;
    vec2 st = coping ? vec2(q.x > q.y ? p.z : p.x, rim * 0.7 + 3.1) * S * 1.3 : p.xz * S;
    vec3 a = stone(st, dx * S, dy * S);
    float joint = smoothstep(0.0, 0.022, abs(rim - 0.62));
    float run = q.x > q.y ? p.z : p.x;
    if (coping) joint *= smoothstep(0.0, 0.020, abs(fract(run / 2.35 + 0.3) - 0.5) * 2.35);
    a *= mix(0.62, 1.0, joint);
    if (coping) a *= vec3(1.03, 1.03, 1.02);
    a *= mix(vec3(0.60, 0.61, 0.60), vec3(1.0), smoothstep(0.015, 0.085, rim)); // damp lip
    float lit = blockLight(p);
    col = a * vec3(0.640, 0.645, 0.622) * (SKYLIGHT * mix(0.72, 1.0, lit) + SUNLIGHT * 0.72 * lit);
  } else {
    float toWall = (uPool.y - uEye.z) / rd.z;
    vec3 w = uEye + rd * ((uLevel - uEye.y) / rd.y);
    if (w.z < uPool.y) {               // dry strip of the far wall
      vec3 h = uEye + rd * toWall;
      col = stone(h.xy * vec2(0.12, 0.3), dx * 0.12, dy * 0.12) * vec3(0.30, 0.32, 0.30) * mix(0.5, 1.0, smoothstep(uLevel, uLevel + 0.1, h.y));
    } else {
      vec2 g = slope(w.xz);
      vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
      vec3 rr = refract(rd, n, 0.75);
      float tf = uDepth / -rr.y;
      float tw = rr.z < 0.0 ? (uPool.y - w.z) / rr.z : 1e3;
      float t = min(tf, tw);
      vec3 h = w + rr * t;
      vec3 bed;
      if (tw < tf) {
        bed = stone(vec2(h.x, h.y * 1.4) * 0.12, dx * 0.12, dy * 0.12) * vec3(0.13, 0.155, 0.15);
        bed *= 1.0 - 0.35 * smoothstep(0.03, 0.0, abs(fract((h.y - uLevel) / 0.85) - 0.02));
      } else {
        float c = texture(uCaustic, (h.xz - uDomain.xy) / uDomain.zw).r / 0.14;
        bed = stone(h.xz * 0.135 + 0.37, dx * 0.135, dy * 0.135) * vec3(0.66, 0.67, 0.60);
        float corner = smoothstep(0.0, 1.1, h.z - uPool.y) * smoothstep(-0.1, 0.9, h.x - uPool.x);
        bed *= vec3(0.13, 0.16, 0.17) * mix(0.55, 1.0, corner) + SUNLIGHT * (0.16 * c + 0.13 * c * c);
      }
      float path = t + 0.55 * uDepth;  // sun and eye both travel through the water
      vec3 T = exp(-path * vec3(0.46, 0.125, 0.170));
      vec3 under = bed * T + vec3(0.004, 0.066, 0.062) * (1.0 - T);
      vec3 rl = reflect(rd, n);
      rl.y = abs(rl.y);
      float f = 0.02 + 0.98 * pow(1.0 - max(dot(-rd, n), 0.0), 5.0);
      vec3 refl = sky(rl) * 1.5;
      float sp = max(dot(rl, uSun), 0.0);
      col = under * (1.0 - f) + refl * f + SUNLIGHT * (pow(sp, 900.0) * 1.6 + pow(sp, 60.0) * 0.035);
      vec2 in2 = p.xz - uPool.xy;
      col *= mix(0.42, 1.0, smoothstep(0.0, 0.16, min(in2.x + 0.06, in2.y + 0.06)));
    }
  }
  col = clamp(col, 0.0, 1.0);
  col = mix(col * 12.92, 1.055 * pow(col, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, col));
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  o = vec4(col + (grain - 0.5) / 255.0, 1.0);
}
`;
