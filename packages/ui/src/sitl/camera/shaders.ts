/** The camera's shaders: the ones of the maintainer's ardupilot-sitl (sitl_video.py), in WebGL 2's language. */
import { EARTH_RADIUS } from '@tgcs/core/mission/geodesy.ts'
import { AIR_HEIGHT, airShader, DIMS } from '../../map/air.ts'
import { SIGHT } from '../../map/deck.ts'
import { lensFlare, madeClouds, madeSky } from '../../map/made-clouds.ts'
import { cloudMap } from '../../map/weather-shaders.ts'
import { HEIGHT, IMAGE } from './layers.ts'

export const head = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
`
/** Light is linear here: 1.0 is about a white wall in the sun. The camera pass exposes and tone-maps it. */
const scene = `${head}
#define IMG_ZMAX ${IMAGE.zoom}
#define IMG_LEVELS ${IMAGE.levels}
#define IMG_N ${IMAGE.n}.0
#define DEM_ZMAX ${HEIGHT.zoom}
#define DEM_LEVELS ${HEIGHT.levels}
#define DEM_N ${HEIGHT.n}.0
const float EARTH_R = ${EARTH_RADIUS}.0;
${madeSky}uniform float u_sun_flat; // how much of the sun's light level ground takes, of what it does in the afternoon
uniform vec3 u_cam;        // the camera: meters east and north of a fixed point, meters above sea level
uniform vec2 u_drift;      // how far the wind has taken the rain's clouds (m east, north)
${madeClouds}// The weather's clouds, where the map shows them: their height above the camera (m), how much of them is seen from there,
// how much of the ice high over them, and how much of 1 m a pixel is at 1 m.
uniform vec4 u_deck;
uniform float u_live;      // 1 while there are any: they take the place of the ones made up here
uniform sampler2D u_clouds;      // their picture, times its alpha
uniform vec2 u_scene_px;   // a pixel of the scene
uniform vec2 u_rain;       // how much of the sky is rain cloud, by the camera's own rain, and how much of the light the map's takes in a meter
uniform float u_air;       // the map's clear air: 1 / m through which sea level's dims by e
uniform vec4 u_fog;        // the weather's fog: that of its foot, 1 / m over which it thins by e, the foot's height above the sea, and how much of the air is fog

// The sky it rains from: one gray, brightest overhead.
vec3 dullSky(vec3 d) {
    return u_sky_top * vec3(0.56, 0.61, 0.67) * mix(0.72, 1.0, sqrt(clamp(d.z, 0.0, 1.0)));
}
${airShader}// What far things go into: the sky over them, and in fog a brighter one with less of its color.
vec3 airColor(vec3 d) {
    vec3 level = normalize(vec3(d.xy + vec2(1e-5, 0.0), 0.0)), c = skyColor(level);
    return mix(foggy(c, u_fog.w), dullSky(level), u_rain.x);
}
vec3 rainCloud(vec3 c, vec3 d) {      // over all that is there, with some of its shape
    if (u_rain.x <= 0.0) return c;
    vec2 at = (u_cam.xy + d.xy * 1100.0 / max(d.z, 0.04) - u_drift) / 9000.0;
    float shape = texture(u_noise, at).r * 0.6 + texture(u_noise, at * 2.7 + 0.4).r * 0.4 - 0.5;
    return mix(c, dullSky(d) * (1.0 + 0.55 * shape * smoothstep(0.02, 0.35, d.z)), u_rain.x);
}
float skyKept(vec3 d) {       // through the fog and the rain between here and the sky, as far as they are deep
    float fog = u_fog.x * exp(-max(u_cam.z - u_fog.z, 0.0) * u_fog.y) / u_fog.y + u_rain.y * 1000.0 * (1.0 - u_rain.x);
    return exp(-fog / max(d.z, 0.01));
}
`
// What an eye sees that is in the weather's clouds: what is near, and of the sky and the ground alike then only them.
const murk = `vec3 murky(vec3 c, float dist) {
    if (u_live < 0.5 || u_deck.y <= 0.0) return c;
    return mix(c, mix(u_cloudlight * inside(), dullSky(vec3(0.0, 0.0, 1.0)), u_rain.x), u_deck.y * inCloud(vec2(0.0), 1.0) * (1.0 - exp(-dist / ${SIGHT.toFixed(1)})));
}
`

export const skyVertex = `${head}
in vec2 in_pos;
out vec2 v_ndc;
void main() {
    v_ndc = in_pos;
    gl_Position = vec4(in_pos, 0.0, 1.0);
}
`

export const skyFragment = `${scene}
${cloudMap}${murk}uniform vec3 u_right, u_up, u_fwd;      // the picture's axes; right and up reach to its edges
in vec2 v_ndc;
out vec4 f_color;
vec4 weathered(vec3 c, float sun, vec3 d) {
    float keep = skyKept(d);
    return vec4(murky(mix(airColor(d), rainCloud(c, d), keep), 1e5), sun * (1.0 - u_rain.x) * keep);
}
void main() {
    vec3 d = normalize(u_fwd + v_ndc.x * u_right + v_ndc.y * u_up);
    float mu = dot(d, u_sun);
    vec3 c = skyColor(d);
    if (u_live > 0.5) {
        vec4 cloud = texture(u_clouds, gl_FragCoord.xy * u_scene_px);
        float open = 1.0 - cloud.a * 0.97;
        c = c * (1.0 - cloud.a) + cloud.rgb + u_disc * u_sunlight * vec3(1.0, 0.94, 0.82) * 300.0 * smoothstep(0.999976, 0.999990, mu) * open;
        f_color = weathered(c, open, d);
        return;
    }
    float t = cloudAway(d.z, u_cam.z);
    vec2 at = u_cam.xy + d.xy * t;
    float cover = cloudCover(at), far = cloudHaze(t);
    vec3 cloud = cloudShine(at, cover, mu, u_sun, u_cloudlight, u_disc * u_sunlight);
    cloud = mix(cloud, skyColor(normalize(vec3(d.xy, 0.0))), far);
    c = mix(c, cloud, cover * (1.0 - 0.6 * far));
    float through = 1.0 - cover * 0.97;
    // the sun's disc, far brighter than anything else: the lens and the sensor make the rest of it
    c += u_disc * u_sunlight * vec3(1.0, 0.94, 0.82) * 300.0 * smoothstep(0.999976, 0.999990, mu) * through;
    f_color = weathered(c, through, d);       // alpha: how much of the sun shows here (the ground writes 0)
}
`

/**
 * The weather's clouds as the map has them (map/weather-shaders.ts), a deck in the camera's light, from under and from over it. In
 * a picture of its own, smaller than the scene: they are soft, and the sky and the ground each take from it what is before them.
 * Places are in meters east and south of the camera.
 */
export const cloudsFragment = `${scene}
${cloudMap}
uniform vec3 u_right, u_up, u_fwd;
in vec2 v_ndc;
out vec4 f_color;
// how far it is to a shell so many meters over the camera, or under it; below 0 where the look misses it
float meets(float z, float over) {
    float b = EARTH_R * z, c = 2.0 * EARTH_R * over + over * over, root = b * b + c;
    if (root < 0.0 || (over < 0.0 && z >= 0.0)) return -1.0;
    root = sqrt(root);
    return over < 0.0 ? -c / (root - b) : b > 0.0 ? c / (b + root) : root - b;
}
void main() {
    vec3 d = normalize(u_fwd + v_ndc.x * u_right + v_ndc.y * u_up);
    float mu = max(dot(d, u_sun), 0.0), flat_ = 1.0 / sqrt(max(abs(d.z), 0.02));
    bool under = u_deck.x > 0.0;
    vec3 haze = skyColor(normalize(vec3(d.xy, 0.0)));
    vec4 sum = vec4(0.0);
    vec2 to = vec2(d.x, -d.y);
    float t = meets(d.z, u_deck.x);
    if (t > 0.0 && t < 160000.0) {
        vec2 p = to * t;
        float pixel = t * u_deck.w * flat_;
        sizesFor(pixel);
        float c = gathered(solid(coverAt(p, pixel)), p);
        if (c > 0.01) {
            vec4 seen = volume(p, to * (under ? 0.055 : -0.055) / length(puffs[0].zw), threshold(c));
            vec3 light = u_cloudlight * cloudLight(seen, under, mu);
            float far = airTo(t);
            float a = seen.a * smoothstep(0.01, 0.08, c) * (1.0 - 0.6 * far) * (1.0 - smoothstep(90000.0, 160000.0, t));
            sum = vec4(mix(light, haze, far) * a, a);
        }
    }
    t = under ? meets(d.z, 8000.0) : -1.0;
    if (t > 0.0 && t < 120000.0 && u_deck.z > 0.004 && sum.a < 0.98) {
        vec2 p = to * t;
        float pixel = t * u_deck.w * flat_;
        sizesFor(pixel);
        vec2 cover = coverAt(p, pixel);
        float some = clamp(cover.x - cover.y * 0.5, 0.0, 1.0), far = airTo(t);
        float a = 0.5 * smoothstep(0.6 - 0.25 * some, 1.0 - 0.3 * some, veil(p)) * smoothstep(0.05, 0.4, some) * u_deck.z * (1.0 - smoothstep(60000.0, 120000.0, t));
        sum += (1.0 - sum.a) * vec4(mix(ICE * u_cloudlight, haze, far) * a, a);
    }
    f_color = sum;
}
`

export const groundVertex = `${scene}
uniform mat4 u_view_proj;        // of places relative to the camera
uniform float u_inv_s;           // Mercator units to a meter, here
uniform float u_dem_texel;       // meters between height samples at the finest level
uniform float u_ground;          // the height where none is loaded
uniform sampler2DArray u_dem;
uniform vec4 u_dem_lv[DEM_LEVELS];
in vec2 in_en;                   // meters east and north of the camera
out vec2 v_en;
out vec3 v_rel;
out vec3 v_normal;

float demLevel(int first, vec2 dm) {        // from this level, or the next coarser one that is loaded there
    for (int i = first; i < DEM_LEVELS; i++) {
        float s = exp2(float(DEM_ZMAX - i));
        vec2 w = u_dem_lv[i].zw + dm * s;
        if (min(w.x, w.y) > 0.01 && max(w.x, w.y) < DEM_N - 0.01) {
            float h = textureLod(u_dem, vec3((u_dem_lv[i].xy + dm * s) / DEM_N, float(i)), 0.0).r;
            if (h > -2000.0) return h;
        }
    }
    return u_ground;
}
float height(vec2 en, float lod) {
    vec2 dm = en * vec2(u_inv_s, -u_inv_s);
    int i = int(lod);
    return mix(demLevel(i, dm), demLevel(min(i + 1, DEM_LEVELS - 1), dm), lod - float(i));
}
void main() {
    // Heights as coarse as the mesh is here, blended between two levels so the ground doesn't step.
    float r = length(in_en);
    float lod = clamp(log2(max(r * 0.006 / u_dem_texel, 1.0)), 0.0, float(DEM_LEVELS - 1));
    float h = height(in_en, lod);
    float e = u_dem_texel * exp2(lod);
    v_normal = vec3(h - height(in_en + vec2(e, 0.0), lod), h - height(in_en + vec2(0.0, e), lod), e);
    v_en = in_en;
    v_rel = vec3(in_en, h - r * r / (2.0 * EARTH_R) - u_cam.z);      // the Earth curves away
    gl_Position = u_view_proj * vec4(v_rel, 1.0);
}
`

export const groundFragment = `${scene}
${cloudMap}${murk}uniform float u_inv_s;
uniform float u_sharp;
uniform float u_edge;            // how far the ground is drawn, m
uniform sampler2DArray u_luma, u_chroma, u_have;
uniform vec4 u_img_lv[IMG_LEVELS];
uniform vec3 u_reach;            // the circle each level is drawn in: its center from the camera, its radius (tiles)
in vec2 v_en;
in vec3 v_rel;
in vec3 v_normal;
out vec4 f_color;

vec4 imagery(int first, vec2 dm, vec2 gx, vec2 gy) {
    for (int i = first; i < IMG_LEVELS; i++) {
        float s = exp2(float(IMG_ZMAX - i));
        vec2 w = u_img_lv[i].zw + dm * s;
        if (length(dm * s - u_reach.xy) < u_reach.z && min(w.x, w.y) > 0.02 && max(w.x, w.y) < IMG_N - 0.02) {
            // u_have is 1 over a slot that holds its tile; read smoothly it falls off towards a neighbour that
            // doesn't, and the level is left a few texels before that edge, where the filter would reach across.
            vec3 at = vec3((u_img_lv[i].xy + dm * s) / IMG_N, float(i));
            if (textureLod(u_have, at, 0.0).r > 0.53) {
                float y = textureGrad(u_luma, at, gx * (s / IMG_N), gy * (s / IMG_N)).r;
                vec2 c = textureGrad(u_chroma, at, gx * (s / IMG_N), gy * (s / IMG_N)).rg - 0.50196;
                return vec4(y + 1.402 * c.y, y - 0.344136 * c.x - 0.714136 * c.y, y + 1.772 * c.x, 1.0);
            }
        }
    }
    return vec4(0.0);
}
void main() {
    // The level whose texels are about a pixel wide across the view; along it the card's anisotropic filter takes over.
    vec2 dm = v_en * vec2(u_inv_s, -u_inv_s);
    vec2 gx = dFdx(dm), gy = dFdy(dm);
    float texels = exp2(float(IMG_ZMAX)) * 256.0;
    float major = max(length(gx), length(gy)) * texels;
    float minor = abs(gx.x * gy.y - gx.y * gy.x) * texels * texels / max(major, 1e-9);
    float texel = log2(max(max(minor, major / 16.0), 1e-5)) + u_sharp;      // below 0: closer than the finest picture
    // ... but no finer than the first level whose circle reaches here; towards its edge that one fades into the next.
    float reach = float(IMG_LEVELS - 1);
    for (int k = 0; k < IMG_LEVELS; k++) {
        float edge = length(dm * exp2(float(IMG_ZMAX - k)) - u_reach.xy) / u_reach.z;
        if (edge < 1.0) {
            reach = float(k) + smoothstep(0.7, 1.0, edge);
            break;
        }
    }
    float lod = clamp(max(texel, reach), 0.0, float(IMG_LEVELS - 1));
    int i = int(lod);
    vec4 img = imagery(i, dm, gx, gy);
    if (lod - float(i) > 0.02) img = mix(img, imagery(min(i + 1, IMG_LEVELS - 1), dm, gx, gy), lod - float(i));

    vec2 wp = u_cam.xy + v_en;
    vec3 albedo;
    if (img.a > 0.5) {
        albedo = pow(max(img.rgb / img.a, 0.0), vec3(2.2));
    } else {                      // no picture (yet): bare ground with a 100 m and 1 km grid
        vec2 a = abs(fract(wp / 100.0 - 0.5) - 0.5) / max(fwidth(wp / 100.0), 1e-6);
        vec2 b = abs(fract(wp / 1000.0 - 0.5) - 0.5) / max(fwidth(wp / 1000.0), 1e-6);
        float line = max(0.5 * clamp(1.0 - min(a.x, a.y), 0.0, 1.0) * (1.0 - smoothstep(0.1, 0.4, fwidth(wp.x / 100.0))),
                         clamp(1.5 - min(b.x, b.y), 0.0, 1.0));
        albedo = mix(vec3(0.045, 0.055, 0.050), vec3(0.11, 0.13, 0.12), line);
    }
    // Close to the ground a texel of the picture covers many pixels: give it grain, so it reads as ground and not blur.
    float close = clamp(-texel * 0.4, 0.0, 1.0);
    float grain = texture(u_noise, wp * 0.021).g * 0.22 + texture(u_noise, wp * 0.13).g * 0.30
                  + texture(u_noise, wp * 0.9).g * 0.30 + texture(u_noise, wp * 5.3).g * 0.18;
    albedo *= 1.0 + close * (grain - 0.5) * 1.8;

    // The pictures were taken in sunshine, so slopes are only nudged towards or away from the sun. Clouds shade them.
    vec3 n = normalize(v_normal);
    // A low sun's light is not told by its height alone, or each slope would be black or white.
    float high = max(u_sun.z, 0.3), relief = mix(1.0, clamp((dot(n, u_sun) + high - u_sun.z) / high, 0.3, 1.6), 0.6);
    float z = u_cam.z + v_rel.z;
    float dist = length(v_rel), shade;
    if (u_live > 0.5) {
        shade = 0.0;
        float over = u_cam.z + u_deck.x - z;
        if (over > 0.0) {
            vec2 p = (v_en + u_sun.xy * (over / high)) * vec2(1.0, -1.0);
            float pixel = dist * u_deck.w / sqrt(max(abs(v_rel.z) / dist, 0.02));
            sizesFor(pixel);
            float c = gathered(solid(coverAt(p, pixel)), p), limit = threshold(c);
            if (c > 0.01) shade = smoothstep(limit, limit + 0.1, coarse(p, vec3(0.6, 0.16, 0.05))) * smoothstep(0.01, 0.08, c);
        }
    } else shade = cloudCover(wp + u_sun.xy * ((u_cloud.x - z) / high));
    float shadow = 1.0 - 0.62 * shade;
    vec3 light = u_sunlight * vec3(1.0, 0.95, 0.87) * relief * shadow * 0.80 * u_sun_flat + u_sky_top * vec3(0.50, 0.62, 0.80) * 0.24;
    // in the rain more of it comes from all of the sky, and wet ground is darker
    light = mix(light, u_sky_top * vec3(0.92, 0.97, 1.02) * 0.27 * mix(1.0, n.z, 0.5), u_rain.x * 0.6);
    vec3 c = mix(albedo, pow(albedo, vec3(1.12)) * 0.82, u_rain.x) * 3.4 * light;

    // Air between here and there: it dims what is far, blue first, and adds its own light.
    float tall = z + dot(v_en, v_en) / (2.0 * EARTH_R);
    vec3 keep = exp(-dist * (${DIMS} * u_air * thick(u_cam.z, tall, ${1 / AIR_HEIGHT}) + u_fog.x * thick(u_cam.z - u_fog.z, tall - u_fog.z, u_fog.y) + u_rain.y));
    // it ends within the air, not at a line
    keep *= 1.0 - smoothstep(0.6, 0.97, length(v_en) / u_edge);
    c = c * keep + airColor(v_rel) * (1.0 - keep);
    if (u_live > 0.5) {
        // clouds are before what is on their other side; a hill goes up into them softly
        float beyond = (u_deck.x > 0.0 ? 1.0 : -1.0) * (v_rel.z + dot(v_en, v_en) / (2.0 * EARTH_R) - u_deck.x);
        vec4 cloud = texture(u_clouds, gl_FragCoord.xy * u_scene_px) * smoothstep(0.0, 120.0, beyond);
        // the rain and the fog are before them here as they are beside the hill: it was white against a gray sky
        if (cloud.a > 0.0) {
            vec3 d = v_rel / dist, over = cloud.rgb / cloud.a;
            over = u_deck.x > 0.0 ? mix(airColor(d), rainCloud(over, d), skyKept(d)) : over;
            c = mix(c, over, cloud.a);
        }
        c = murky(c, dist);
    }
    f_color = vec4(c, 0.0);
}
`

export const quadVertex = `${head}
in vec2 in_pos;
out vec2 v_uv;
void main() {
    v_uv = in_pos * 0.5 + 0.5;
    gl_Position = vec4(in_pos, 0.0, 1.0);
}
`

/** What is brighter than the sensor can hold, at a quarter of the size: the start of the glow round bright things. */
export const brightFragment = `${head}
uniform sampler2D u_tex;
uniform vec2 u_px;           // a pixel of u_tex
uniform float u_exposure;
uniform float u_knee;
in vec2 v_uv;
out vec4 f_color;
void main() {
    vec3 c = vec3(0.0);
    for (int i = 0; i < 4; i++) {
        vec2 o = vec2(float(i % 2) * 2.0 - 1.0, float(i / 2) * 2.0 - 1.0);
        c += texture(u_tex, v_uv + o * u_px).rgb;
    }
    c = max(c * 0.25 * u_exposure - u_knee, 0.0);
    f_color = vec4(min(c, vec3(40.0)), 1.0);
}
`

export const shrinkFragment = `${head}
uniform sampler2D u_tex;
uniform vec2 u_px;
in vec2 v_uv;
out vec4 f_color;
void main() {
    vec3 c = vec3(0.0);
    for (int i = 0; i < 4; i++) {
        vec2 o = vec2(float(i % 2) * 2.0 - 1.0, float(i / 2) * 2.0 - 1.0);
        c += texture(u_tex, v_uv + o * u_px).rgb;
    }
    f_color = vec4(c * 0.25, 1.0);
}
`

export const blurFragment = `${head}
uniform sampler2D u_tex;
uniform vec2 u_step;         // a pixel along the blur
in vec2 v_uv;
out vec4 f_color;
void main() {
    vec3 c = texture(u_tex, v_uv).rgb * 0.2270270;
    c += (texture(u_tex, v_uv + u_step * 1.3846154).rgb + texture(u_tex, v_uv - u_step * 1.3846154).rgb) * 0.3162162;
    c += (texture(u_tex, v_uv + u_step * 3.2307692).rgb + texture(u_tex, v_uv - u_step * 3.2307692).rgb) * 0.0702703;
    f_color = vec4(c, 1.0);
}
`

/** The camera: lens, shutter and sensor. Turns the scene's light into the picture a camera would give. */
export const cameraVertex = `${head}
uniform sampler2D u_scene;
uniform vec3 u_sun_uv;       // the sun in the scene picture (0..1, may be outside it); z: 1 if it is in front of the lens
in vec2 in_pos;
out vec2 v_q;
flat out float v_sun;        // how much of the sun reaches the lens: 0 behind a hill, less behind cloud
void main() {
    float seen = 0.0;
    for (int i = 0; i < 12; i++) {
        float a = float(i) * 2.399963, r = sqrt((float(i) + 0.5) / 12.0) * 0.006;
        seen += textureLod(u_scene, clamp(u_sun_uv.xy + vec2(cos(a), sin(a) * 1.6) * r, 0.002, 0.998), 0.0).a;
    }
    vec2 outside = max(abs(u_sun_uv.xy - 0.5) - 0.5, 0.0);
    v_sun = seen / 12.0 * exp(-dot(outside, outside) * 14.0) * u_sun_uv.z;
    v_q = in_pos;
    gl_Position = vec4(in_pos, 0.0, 1.0);
}
`

export const cameraFragment = `${head}
uniform sampler2D u_scene, u_glow1, u_glow2, u_noise;
uniform vec2 u_tan;          // the picture's half width and height, as tangents of angles at the middle of the lens
uniform vec2 u_src_tan;      // ... of the scene picture, which reaches further out
uniform vec3 u_lens;         // barrel distortion k1, k2; color fringing
uniform vec3 u_turn;         // how far the camera turns while the sensor is read out: about its right, up and back (rad)
uniform vec3 u_shake;        // airframe vibration: amplitude (tan units), cycles down the picture, phase
uniform float u_exposure;
uniform vec3 u_flare;        // the sun's light in the lens, by the time of day
uniform vec2 u_sun_q;        // the sun in the picture (same units as v_q * u_tan)
uniform vec4 u_look;         // saturation, sensor noise, vertical smear (CCD), vignette
uniform vec2 u_seed;
uniform sampler2D u_wet;     // what is seen through the water on the glass, times how much of it there is
uniform float u_drops;       // 1 while there is any
in vec2 v_q;
flat in float v_sun;
out vec4 f_color;

vec2 sceneUV(vec2 p, float scale) {      // where the lens takes a point of the picture from
    float r2 = dot(p, p);
    return p * (1.0 + u_lens.x * r2 + u_lens.y * r2 * r2) * scale / u_src_tan * 0.5 + 0.5;
}
float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
${lensFlare}
// what only a real camera has
vec3 smeared(vec2 p, vec2 s) {
    vec2 d = p - s;
    // smears and dust on the glass light up near the sun
    float dirt = pow(texture(u_noise, p * 0.23 + 0.4).a, 3.0) * 0.5 + pow(texture(u_noise, p * 2.3).g, 9.0) * 1.2;
    return vec3(1.0, 0.92, 0.80) * dirt * 0.07 * exp(-length(d) * 2.6)
        + vec3(1.0) * u_look.z * exp(-pow(d.x / 0.014, 2.0));      // a CCD smears a bright light down its column
}
void main() {
    vec2 p = v_q * u_tan;
    float r2 = dot(p, p);
    // Rolling shutter: rows are read one after the other, so each sees the world a little later.
    float row = 0.5 - 0.5 * v_q.y - 0.5;                       // -0.5 at the top, 0.5 at the bottom
    vec3 turn = u_turn * row;
    turn.x += u_shake.x * sin(6.2832 * (u_shake.y * row + u_shake.z));
    turn.z += u_shake.x * 2.0 * sin(6.2832 * (u_shake.y * row * 1.31 + u_shake.z * 1.7));
    vec2 moved = vec2(-turn.y - turn.z * p.y + p.x * (turn.x * p.y - turn.y * p.x),
                      turn.z * p.x + turn.x + p.y * (turn.x * p.y - turn.y * p.x));
    p -= moved;

    vec3 c;
    c.r = texture(u_scene, sceneUV(p, 1.0 + u_lens.z)).r;
    c.g = texture(u_scene, sceneUV(p, 1.0)).g;
    c.b = texture(u_scene, sceneUV(p, 1.0 - u_lens.z)).b;
    if (u_drops > 0.5) {
        vec4 wet = texture(u_wet, v_q * 0.5 + 0.5);
        c = c * (1.0 - wet.a) + wet.rgb;
    }
    c *= u_exposure;
    vec2 uv = sceneUV(p, 1.0);
    c += texture(u_glow1, uv).rgb * 0.30 + texture(u_glow2, uv).rgb * 0.55;      // light spilling round bright things
    c += u_flare * (veil(p, u_sun_q) + flare(p, u_sun_q) + smeared(p, u_sun_q)) * v_sun * u_exposure * 7.0;
    c *= 1.0 - u_look.w * smoothstep(0.0, 1.0, r2 / dot(u_tan, u_tan));          // the corners of a wide lens are darker

    // The sensor's response: highlights roll off into white, then gamma.
    c = 1.0 - exp(-c * 1.35);
    c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
    float gray = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(vec3(gray), c, u_look.x);
    // sensor noise, stronger in the shadows
    vec2 px = gl_FragCoord.xy + u_seed;
    c += (vec3(hash(px), hash(px + 17.3), hash(px + 41.7)) - 0.5) * u_look.y * (1.5 - gray);
    f_color = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`

/** The link: what composite video over a radio does to the picture, worse as the signal weakens. */
export const analogFragment = `${head}
uniform sampler2D u_tex;
uniform vec2 u_size;         // the picture, pixels
uniform float u_weak;        // 0 a clean signal .. 1 and over: lost in the noise
uniform float u_roll;        // how far the picture has rolled (vertical hold), 0..1
uniform float u_time;
uniform vec4 u_rand;         // fresh every frame
in vec2 v_uv;
out vec4 f_color;

float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
float wander(float x) {      // smooth noise, 0..1
    float i = floor(x), f = fract(x);
    return mix(hash(vec2(i, 3.7)), hash(vec2(i + 1.0, 3.7)), f * f * (3.0 - 2.0 * f));
}
float luma(vec2 at) { return dot(texture(u_tex, at).rgb, vec3(0.299, 0.587, 0.114)); }
vec2 chroma(vec2 at) {
    vec3 c = texture(u_tex, at).rgb;
    return vec2(dot(c, vec3(0.596, -0.274, -0.322)), dot(c, vec3(0.211, -0.523, 0.312)));
}
void main() {
    float weak = u_weak, bad = weak * weak;
    vec2 px = vec2(1.0 / u_size.x, 0.0);
    // Vertical hold: a weak signal lets the picture roll, with the black bar between frames crossing it.
    float v = fract(1.0 - v_uv.y + u_roll + (u_rand.x - 0.5) * 0.012 * bad);
    float line = floor(v * u_size.y);
    float blank = u_roll > 0.0 ? 1.0 - smoothstep(0.018, 0.028, min(v, 1.0 - v)) : 0.0;
    // Horizontal hold: every line starts a little early or late; bands tear sideways when sync goes.
    float x = v_uv.x + (hash(vec2(line, u_rand.y * 91.0)) - 0.5) * 0.0045 * bad
              + sin(v * 9.0 + u_time * 2.3) * 0.003 * weak;
    float band = floor(v * 12.0 + u_rand.z * 12.0);
    float torn = step(1.0 - 0.55 * smoothstep(0.55, 1.15, weak), hash(vec2(band, floor(u_time * 8.0) + 0.5)));
    x += torn * (hash(vec2(band, u_rand.w * 13.0)) - 0.35) * 0.14;
    vec2 at = vec2(x, 1.0 - v);

    // Luma has about 4 MHz to itself: soft, with a little ringing at edges. Color has far less, and lags.
    float y0 = luma(at), ya = luma(at + px * 1.3), yb = luma(at - px * 1.3);
    float y = y0 * 0.56 + (ya + yb) * 0.30 - (luma(at + px * 3.3) + luma(at - px * 3.3)) * 0.08;
    vec2 c = (chroma(at - px * 1.0) * 0.30 + chroma(at - px * 4.0) * 0.26 + chroma(at + px * 2.0) * 0.22
              + chroma(at - px * 7.5) * 0.14 + chroma(at + px * 5.5) * 0.08);
    // fine detail leaks into the color signal as a crawling rainbow
    float fine = abs(y0 - 0.5 * (ya + yb));
    float sub = x * u_size.x * 2.1 + line * 3.14159 + u_rand.x * 6.28;
    c += fine * 1.1 * vec2(sin(sub), cos(sub));
    // an echo off the ground or a building, a little late
    float echo = 0.24 * smoothstep(0.12, 0.7, weak) * (0.55 + 0.45 * sin(u_time * 0.9));
    y += echo * (luma(at - vec2(0.031 + 0.004 * sin(u_time * 0.6), 0.0)) - 0.35);

    // The receiver turns its gain up as the signal fades: the picture washes out and the noise comes up.
    float fade = smoothstep(0.55, 1.25, weak);
    y = mix(y, 0.5, fade * 0.78);
    float bar = fract(v * 0.9 - u_time * 0.21);                      // a band of worse noise drifting down the picture
    bar = smoothstep(0.0, 0.07, bar) * (1.0 - smoothstep(0.07, 0.22, bar));
    float amount = (0.035 + 0.85 * bad) * (1.0 + 2.2 * bar * weak);
    vec2 cell = vec2(floor(x * u_size.x / 1.6), line);
    y += (hash(cell + u_rand.xy * 517.0) - 0.5) * amount * 1.5 - bar * weak * 0.05;
    // interference from another transmitter: a fine diagonal weave that comes and goes
    y += sin(x * u_size.x * 0.83 + line * 0.61 + u_time * 37.0) * 0.045 * smoothstep(0.2, 0.8, weak)
         * wander(u_time * 0.7 + 3.0);
    // sparkles: impulse noise, each a white streak that trails off to the right; and whole lines dropping out
    float along = x * u_size.x / 14.0 + hash(vec2(line, 1.0)) * 14.0;
    float spark = step(1.0 - 0.02 * bad, hash(vec2(floor(along), line) + u_rand.zw * 211.0));
    y = mix(y, 0.97, spark * 0.9 * pow(1.0 - fract(along), 1.5 + 4.0 * hash(vec2(line, floor(along)))));
    float drop = step(1.0 - 0.03 * bad * weak, hash(vec2(line, u_rand.w * 77.0)));
    y = mix(y, hash(vec2(line, u_rand.x)) > 0.5 ? 0.92 : 0.06, drop * 0.85);

    // Color needs a clean reference burst: its hue swings, then the set gives up and shows black and white.
    float hue = ((wander(line * 0.11 + u_time * 6.0) - 0.5) * 3.0 + (hash(vec2(line, u_rand.z * 37.0)) - 0.5) * 0.8) * bad;
    c = mat2(cos(hue), -sin(hue), sin(hue), cos(hue)) * c;
    c *= 0.92 * (1.0 - smoothstep(0.6, 1.0, weak));
    vec2 wide = vec2(floor(x * u_size.x / 5.0), line);
    c += (vec2(hash(wide + u_rand.yz * 131.0), hash(wide + u_rand.wx * 173.0)) - 0.5) * amount * 0.55 * (1.0 - fade);

    vec3 rgb = vec3(y + 0.956 * c.x + 0.621 * c.y, y - 0.272 * c.x - 0.647 * c.y, y - 1.106 * c.x + 1.703 * c.y);
    rgb = mix(rgb, vec3(0.02 + 0.05 * hash(cell + 7.0)), blank);
    f_color = vec4(clamp(rgb * 0.94 + 0.03, 0.0, 1.0), 1.0);
}
`

/**
 * The picture as the planes of an I420 frame, four bytes to a texel: H rows of Y, then H / 4 rows that each hold two rows of U
 * side by side, then the same of V. The top row first.
 */
export const packFragment = `${head}
uniform sampler2D u_tex;
uniform vec2 u_size;
uniform vec3 u_k;            // the luma weights of the color matrix (BT.601 or BT.709)
out vec4 f_color;
float value(vec2 f) {
    if (f.y < u_size.y)
        return 16.0 + 219.0 * dot(texelFetch(u_tex, ivec2(f.x, u_size.y - 1.0 - f.y), 0).rgb, u_k);
    float k = f.y - u_size.y, half_w = u_size.x * 0.5;
    bool is_v = k >= u_size.y * 0.25;
    if (is_v) k -= u_size.y * 0.25;
    bool second = f.x >= half_w;
    vec2 at = vec2(second ? f.x - half_w : f.x, 2.0 * k + (second ? 1.0 : 0.0));
    vec3 c = texture(u_tex, vec2((2.0 * at.x + 1.0) / u_size.x, 1.0 - (2.0 * at.y + 1.0) / u_size.y)).rgb;
    float y = dot(c, u_k);
    return 128.0 + 112.0 * (is_v ? (c.r - y) / (1.0 - u_k.r) : (c.b - y) / (1.0 - u_k.b));
}
void main() {
    vec2 f = gl_FragCoord.xy - 0.5;
    f.x *= 4.0;
    f_color = vec4(value(f), value(f + vec2(1.0, 0.0)), value(f + vec2(2.0, 0.0)), value(f + vec2(3.0, 0.0))) / 255.0;
}
`
