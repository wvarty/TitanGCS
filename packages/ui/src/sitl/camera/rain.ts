/** Rain before a camera and on its lens: the shaders, and their part of a picture's drawing (renderer.ts). */
import type { Values } from './gl.ts'
import { DROP_FLOATS, LensWater, MOST_DROPS } from './lens.ts'
import { head } from './shaders.ts'

/** the largest drop's square is a thirtieth: times this the card's short numbers have all of the smallest one too */
const FINE = '64.'

/** The water on the glass: how high it stands, squared, and which way that goes. Drops that touch add up and flow together. */
export const waterVertex = `${head}
layout(location = 0) in vec4 in_drop;    // where, its radius, its height for that
layout(location = 1) in vec4 in_look;    // the way it runs, how far it is drawn out, a number of its own
uniform float u_wide;
out vec2 v_at;
flat out vec4 v_drop, v_look;
void main() {
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
    v_drop = in_drop;
    v_look = in_look;
    v_at = in_drop.xy + corner * in_drop.z * (1.5 + 1.7 * in_look.z);
    gl_Position = vec4(v_at / vec2(u_wide, 1.0), 0.0, 1.0);
}
`
export const waterFragment = `${head}
uniform sampler2D u_noise;
in vec2 v_at;
flat in vec4 v_drop, v_look;
out vec4 f_color;
float stands(vec2 p) {
    float r = v_drop.z;
    // no drop is round: its edge holds on to the glass where that is dirty, and that stays where it is as the drop runs over it
    vec2 dirt = vec2(textureLod(u_noise, p * 0.31, 0.0).r + 0.6 * textureLod(u_noise, p * 1.1, 0.0).g, textureLod(u_noise, p * 0.31 + 0.47, 0.0).r + 0.6 * textureLod(u_noise, p * 1.1 + 0.21, 0.0).g) - 0.8;
    vec2 d = p - v_drop.xy + dirt * r * 0.75 * smoothstep(0.008, 0.05, r);
    vec2 q = vec2(dot(d, v_look.xy), dot(d, vec2(-v_look.y, v_look.x))) / r;
    float behind = max(-q.x, 0.0), a = v_look.w * 6.2832, turn = atan(q.y, q.x);
    q *= 1.0 + 0.10 * cos(2.0 * turn + a) + 0.06 * cos(3.0 * turn + a * 3.0);
    q.y *= 1.0 + 0.55 * v_look.z * min(behind, 1.6);
    q.x = q.x < 0.0 ? q.x / (1.0 + 1.5 * v_look.z) : q.x;
    float in_ = 1.0 - dot(q, q);
    if (in_ <= 0.0) return 0.0;
    return r * r * v_drop.w * v_drop.w * (v_drop.w < 0.0 ? in_ * in_ * in_ : in_);
}
void main() {
    float h = stands(v_at), e = max(v_drop.z * 0.03, 0.0008);
    if (h <= 0.0) discard;
    vec2 goes = vec2(stands(v_at + vec2(e, 0.0)) - stands(v_at - vec2(e, 0.0)), stands(v_at + vec2(0.0, e)) - stands(v_at - vec2(0.0, e))) / (2.0 * e);
    f_color = vec4(h, goes, 0.0) * ${FINE};
}
`

/**
 * What the lens has through that water. A drop is a lens of its own, so short that the world stands on its head in it, and at its
 * steep edge no light comes through. It is millimeters from a camera that looks far away, so each point of the picture is
 * gathered over the whole opening of the lens: that is what makes them soft.
 */
export const wetFragment = `${head}
uniform sampler2D u_tex, u_softer, u_water;     // the scene, soft and softer
uniform vec2 u_tan, u_src_tan;
uniform vec3 u_lens;
uniform float u_wide, u_open, u_mist;
uniform vec3 u_high;         // how far up each of the camera's axes goes: right, up, back
uniform vec3 u_dull;         // the sky over the picture
in vec2 v_uv;
out vec4 f_color;
vec3 seen(vec2 p, float blur) {
    float r2 = dot(p, p);
    vec2 uv = p * (1.0 + u_lens.x * r2 + u_lens.y * r2 * r2) / u_src_tan * 0.5 + 0.5;
    vec2 off = max(abs(uv - 0.5) - 0.47, 0.0);
    // past what the scene has it is folded back in, but the sky is the sky
    vec2 folded = clamp(1.0 - abs(1.0 - mod(abs(uv), 2.0)), 0.004, 0.996);
    vec3 c = mix(texture(u_tex, folded).rgb, texture(u_softer, folded).rgb, blur);
    float high = dot(normalize(vec3(p, -1.0)), u_high), out_ = clamp((off.x + off.y) * 5.0, 0.0, 1.0);
    return min(mix(c, high > 0.0 ? u_dull : mix(c, u_dull * 0.35, 0.4), out_ * smoothstep(0.0, 0.05, abs(high))), vec3(6.0));
}
void main() {
    vec2 q = v_uv * 2.0 - 1.0, glass = q * vec2(u_wide, 1.0), p = q * u_tan;
    float turn = 6.2832 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec3 sum = vec3(0.0);
    float wet = 0.0;
    vec3 in_ = normalize(vec3(p, -1.0));
    const int N = 28;
    for (int i = 0; i < N; i++) {
        float a = turn + float(i) * 2.399963, r = sqrt((float(i) + 0.5) / float(N)) * u_open;
        vec4 w = texture(u_water, (glass + vec2(cos(a), sin(a)) * r) / vec2(u_wide, 1.0) * 0.5 + 0.5) / ${FINE};
        if (w.x < 1e-7) {
            // eight that find nothing: there is nothing
            if (i == 9 && wet == 0.0) break;
            continue;
        }
        float h = sqrt(w.x), here = smoothstep(0.0004, 0.0025, h);
        vec3 n = normalize(vec3(w.yz / (2.0 * h), 1.0));
        vec3 through = refract(in_, n, 1.33);
        vec3 c;
        if (through.z > -0.12) c = u_dull * 0.16 + texture(u_softer, v_uv).rgb * 0.10;
        else {
            float cosine = -dot(through, n), lost = pow(1.0 - clamp(cosine, 0.0, 1.0), 5.0);
            c = seen(through.xy / -through.z, smoothstep(0.35, 0.8, 1.0 - n.z)) * (0.97 - 0.9 * lost);
        }
        sum += c * here;
        wet += here;
    }
    sum /= float(N);
    wet /= float(N);
    // and a breath of the finest of it all over
    f_color = vec4(sum + (1.0 - wet) * u_mist * texture(u_softer, v_uv).rgb, wet + (1.0 - wet) * u_mist);
}
`

/** The drops that fall before the camera: each a line as long as it goes while the shutter is open. Meters from the camera: east, north, up. */
export const streakVertex = `${head}
uniform vec3 u_right, u_up, u_back;
uniform vec3 u_gone;         // how far they have gone past the camera
uniform vec3 u_go;           // and go while the shutter is open
uniform vec2 u_src_tan, u_size;
uniform vec3 u_dull;
out vec3 v_across;           // across it and along it, and how much is seen of it
vec4 hash(float n) {
    vec4 p = fract(vec4(n) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
    p += dot(p, p.wzxy + 33.33);
    return fract((p.xxyz + p.yzzw) * p.zywx);
}
vec3 seen(vec3 at) { return vec3(dot(at, u_right), dot(at, u_up), dot(at, u_back)); }
void main() {
    vec4 own = hash(float(gl_InstanceID) + 1.0);
    // half of them close by, where they are large, and half in the space behind that
    float box = (gl_InstanceID & 1) == 0 ? 3.5 : 13.0;
    vec3 cell = fract(own.xyz + u_gone / box) - 0.5, at = cell * box;
    vec3 a = seen(at - 0.5 * u_go), b = seen(at + 0.5 * u_go);
    v_across = vec3(0.0);
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    if (a.z > -0.3 || b.z > -0.3) return;
    vec2 half_ = u_size * 0.5, pa = a.xy / -a.z / u_src_tan * half_, pb = b.xy / -b.z / u_src_tan * half_;
    float far = -0.5 * (a.z + b.z), wide = 0.0006 + 0.0022 * own.w * own.w * own.w, px = half_.y / u_src_tan.y / far;
    // out of focus close by: the lens is a millimeter open
    float real = wide * px, drawn = max(length(vec2(wide, 0.0011)) * px, 1.3);
    vec2 along = pb - pa;
    float long_ = length(along);
    along = long_ > 1e-3 ? along / long_ : vec2(0.0, 1.0);
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
    vec2 to = mix(pa, pb, corner.y * 0.5 + 0.5) + along * corner.y * drawn * 0.5 + vec2(-along.y, along.x) * corner.x * drawn * 0.5;
    float edge = 1.0 - smoothstep(0.36, 0.5, max(max(abs(cell.x), abs(cell.y)), abs(cell.z)));
    v_across = vec3(corner, min(0.5, real / drawn * wide / (length(u_go) + wide) * 14.0) * edge * smoothstep(0.3, 0.7, far));
    gl_Position = vec4(to / half_, 0.0, 1.0);
}
`
export const streakFragment = `${head}
uniform vec3 u_dull;
in vec3 v_across;
out vec4 f_color;
void main() {
    // a drop has most of the sky in it: before the ground it is bright
    float a = v_across.z * (1.0 - v_across.x * v_across.x) * (1.0 - pow(abs(v_across.y), 6.0));
    f_color = vec4(u_dull * 0.95 * a, a);
}
`

/** The rain a camera is in. */
export interface Rain {
  /** mm/h */
  rate: number
  /** how gray a sky it brings, as rain of so many mm/h does: that of the camera's own slider, and in the clouds any. Under them the map's rain has the map's sky and light */
  own: number
  /** where the air goes, m/s to the east and north */
  wind: readonly [number, number]
}
/** how far up from their foot the clouds go that it rains from, m, and how gray it is in them, in the lightest rain too (gray) */
const THICK = 2000, MURK = 6
/**
 * The rain at a height, in meters, with the clouds' foot at `base`. Rain clouds are thick: it rains in them too, out of a gray sky,
 * and over them it is dry. They are drawn as a sheet, and a hill that stood out of it was in the sun. `clear`: there are no clouds to be in.
 */
export const rainIn = (rain: Rain, alt: number, base: number, clear: boolean): Rain =>
  alt >= base + THICK ? { ...rain, rate: 0, own: 0 } : alt < base || clear ? rain : { ...rain, own: Math.max(rain.own, Math.min(MURK, 20 * rain.rate)) }

type Vec3 = [number, number, number]
/** how fast drops fall, m/s, and how long the shutter is open in such light, s */
const FALLS = 6.5, SHUTTER = 1 / 110
/** The most of the lines there are of drops in the air, and the size of the space they come round in, m: both of its boxes (streakVertex). */
const STREAKS = 8000, ROUND = 3.5 * 13

/** One camera's: how hard it rains there now, and its lens. */
export class RainOnLens {
  readonly water = new LensWater()
  readonly instances = new Float32Array(MOST_DROPS * DROP_FLOATS)
  /** eased towards what it is to be, as showers begin and end */
  rate = 0
  #own = 0
  count = 0
  #last: { x: number; y: number; alt: number } | undefined
  #moves: Vec3 = [0, 0, 0]
  /** how far the drops in the air have gone past the camera, m */
  #gone: Vec3 = [0, 0, 0]
  #by: Vec3 = [0, 0, 0]

  /**
   * On by `dt` seconds. `here`: meters east and north of a fixed place, and up; `axes`: the camera's right, up and back, as east,
   * north and up; `wide`: half the picture's width, in halves of its height.
   */
  step(dt: number, rain: Rain, here: { x: number; y: number; alt: number }, axes: readonly [Vec3, Vec3, Vec3], shake: boolean, wide: number): void {
    this.rate += (rain.rate - this.rate) * (1 - Math.exp(-dt / 1.5))
    if (Math.abs(this.rate - rain.rate) < 0.02) this.rate = rain.rate
    this.#own += (rain.own - this.#own) * (1 - Math.exp(-dt / 1.5))
    if (Math.abs(this.#own - rain.own) < 0.02) this.#own = rain.own
    const last = this.#last
    this.#last = here
    if (last && dt > 0) {
      const v = [(here.x - last.x) / dt, (here.y - last.y) / dt, (here.alt - last.alt) / dt] as const, eases = 1 - Math.exp(-dt / 0.2)
      // one that was put somewhere else did not fly there
      this.#moves = Math.hypot(...v) > 150 ? [0, 0, 0] : (this.#moves.map((m, i) => m + (v[i]! - m) * eases) as Vec3)
    }
    if (!this.rate && !this.water.drops.length) return void (this.count = 0)
    const air: Vec3 = [rain.wind[0] - this.#moves[0], rain.wind[1] - this.#moves[1], -this.#moves[2]]
    this.#by = [air[0], air[1], air[2] - FALLS]
    this.#gone = this.#gone.map((g, i) => (g + this.#by[i]! * dt) % ROUND) as Vec3
    const seen = (v: Vec3) => axes.map((a) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2]) as Vec3
    this.water.step(dt, { rate: this.rate, drops: seen(this.#by), air: seen(air), down: [-axes[0][2], -axes[1][2]], shake, wide })
    this.count = this.water.write(this.instances)
  }
  /** How much of the sky is rain cloud. It takes no light on the way: how far one sees is Fog / haze's alone (map/air.ts), or from high up nothing was seen in it. */
  get gray(): number { return 1 - Math.exp(-this.#own / 1.2) }
  get streaks(): number { return this.rate > 0.05 ? Math.min(STREAKS, Math.round(1200 + 900 * Math.sqrt(this.rate))) : 0 }
  get falling(): Values { return { u_gone: this.#gone, u_go: this.#by.map((v) => v * SHUTTER) } }
}
