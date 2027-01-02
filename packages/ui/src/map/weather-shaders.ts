import { POLAR } from '@tgcs/core/map3d/earth.ts'
import { OCTAVES, PUFFS, ROUND, STREAKS } from './cloud-pattern.ts'
import { WIND_COLORS, WIND_LIGHTER } from './wind.ts'

// Rain in steps from so many mm/h, in the order of colors of the Bureau of Meteorology's radar: white and blue, green, yellow, red, black.
export const rainSteps = [
  [.2,.88,.90,1], [.5,.70,.72,1], [1.5,.46,.50,1], [2.5,.12,.22,1], [4,0,.85,.76], [6,0,.60,.56], [10,0,.42,.40], [15,1,.96,0],
  [20,1,.78,0], [35,1,.58,0], [50,1,.38,0], [80,1,0,0], [120,.78,0,0], [200,.47,0,0], [360,.16,0,0],
] as const
// How hard it rains at a place: what a radar measured, and where none covers it the forecast.
const radarMap = `
uniform sampler2D echo0, echo1, echo2;
uniform vec3 echoes[3], heard;
vec2 echoOf(sampler2D map, vec2 at, float pixel, float there) {
  vec2 off = abs(at-.5);
  float w = there*(1.-smoothstep(.49,.5,max(off.x,off.y)));
  if (w <= 0.) return vec2(0.);
  vec2 s = textureLod(map,at,max(0.,log2(max(1e-9,pixel*float(textureSize(map,0).x))))).rg;
  return vec2(s.r*85.,s.g*w);
}
// mm/h, and how much of it was measured
vec2 measured(vec2 p, float pixel) {
  vec2 a = echoOf(echo2,p*echoes[2].z+echoes[2].xy,pixel*echoes[2].z,heard.z);
  vec2 b = echoOf(echo1,p*echoes[1].z+echoes[1].xy,pixel*echoes[1].z,heard.y);
  vec2 all = p*echoes[0].z+echoes[0].xy;
  vec2 c = echoOf(echo0,vec2(fract(all.x),all.y),pixel*echoes[0].z,heard.x);
  float dbz = a.x*a.y+(1.-a.y)*(b.x*b.y+(1.-b.y)*c.x*c.y);
  float known = 1.-(1.-a.y)*(1.-b.y)*(1.-c.y);
  return vec2(dbz > 0. ? pow(pow(10.,dbz*.1)/200.,.625) : 0.,known);
}
vec3 precipitation(float rate) {
  vec3 c = vec3(${rainSteps[0].slice(1).map((v) => v.toFixed(2)).join(',')});
  ${rainSteps.slice(1).map(([at, ...c]) => `if (rate >= ${at.toFixed(1)}) c = vec3(${c.map((v) => v.toFixed(2)).join(',')});`).join('\n  ')}
  return c;
}
float wetness(float rate) { return smoothstep(.12,.6,rate)*mix(.42,.85,smoothstep(.5,12.,rate)); }
`

/** Where a place of a sheet is on the screen (globe.ts layOver): on a globe each goes round it. `front`: less than 0 on its far side. */
const overEarth = `
uniform mat4 place, sphere;
uniform vec4 facing;
uniform vec3 spot;
uniform vec2 tall;
uniform float turned;
float front = 1.;
vec4 put(vec3 p) {
  vec4 plain = place*vec4(p,1.);
  if (turned <= 0.) return plain;
  vec2 m = spot.xy+p.xy*spot.z;
  float a = (m.x+.5)*6.28318531, t = exp(3.14159265*(1.-2.*clamp(m.y,-1.,2.))), d = t*t+1.;
  vec3 s = vec3(sin(a)*2.*t,t*t-1.,cos(a)*2.*t)/d;
  front = dot(s,facing.xyz)+facing.w;
  return mix(plain,sphere*vec4(s*(tall.x+p.z*tall.y),1.),turned);
}
// Further than once around a globe.
bool past(vec2 p) { return turned > 0. && abs(p.x*spot.z) > .5; }
// A sheet's own place on a globe: it ends where it meets itself on the other side. Mercator's map ends at 85 degrees, and in the
// little that the sheet goes on there it comes all the way to the pole, or there was a hole in it.
vec2 rounded(vec2 p) {
  if (turned <= 0.) return p;
  float y = spot.y+p.y*spot.z, over = max(-y,y-1.);
  if (over > 0.) {
    float lat = min(1.5706218,mix(1.48442223,1.57079633,over/${POLAR.toFixed(3)}));
    y = .5-sign(.5-y)*log(tan(.78539816+.5*lat))/6.28318531;
  }
  return vec2(clamp(p.x,-.5/spot.z,.5/spot.z),(y-spot.y)/spot.z);
}
// which way on the screen a way from a place goes: on a globe by a longer step, as the card's numbers are short
vec4 toward(vec3 p, vec3 way) { return turned <= 0. ? place*vec4(way,0.) : (put(p+way*50.)-put(p))/50.; }
`

const spread = 0.8 / Math.hypot(...OCTAVES.map((o) => o[2]))
const sum = OCTAVES.map(([, , w], i) => `${(w * spread).toFixed(4)}*octave(${i},p)`).join(' + ')

// Local coordinates in fractions of the moving patch, with east right and south down.
// Measurements are interpolated separately from the decorative cloud detail.
const common = `precision highp float;
uniform sampler2D flow, rainMap, ground;
uniform vec3 grid, groundAt;
uniform vec2 anchor, screen, rise; // rise: a meter, and how high the middle is
uniform float seconds, tilt, lift;
uniform vec3 enabled; // overview amount, cloud, rain
uniform vec2 around; // the world's width in the forecast's grid and in the picture, 0 where they are less than all of it
// Once around the world is the same place again.
vec2 turn(vec2 uv, float world) { return world > 0. ? vec2(mod(uv.x-.1,world)+.1,uv.y) : uv; }
vec2 uvAt(vec2 p) { return turn(p * grid.z + grid.xy, around.x); }
// Nothing is drawn outside what was fetched: the textures go on with their edges there, which nobody measured.
float within(vec2 uv, float world) {
  vec2 off = abs(uv-.5);
  return 1. - smoothstep(.46,.5,world > 0. ? 0. : max(off.x,off.y));
}
float edge(vec2 p) {
  vec2 d = abs(p);
  return 1.0 - smoothstep(0.35, 0.5, max(d.x,d.y));
}
float surface(vec2 p) { return texture(ground, p * groundAt.z + groundAt.xy).r * rise.x - rise.y; }
`

export const sheetVertex = common + overEarth + `
in vec3 position;
out vec2 local;
out float near;
void main() {
  local = rounded(position.xy);
  gl_Position = put(vec3(local, surface(local) + lift));
  near = front;
}`

// The ground under the eye as a plane, where the sheet is not (weather-layer.ts): behind all of the sheet, and as near to the eye as it is.
export const floorVertex = common + overEarth + `
in vec3 position;
uniform float under; // how high the ground under the eye is
out vec2 local;
out float near;
void main() {
  local = position.xy;
  near = 1.;
  gl_Position = place * vec4(local, under, 1.0);
  gl_Position.z = gl_Position.w*.999999;
  // a globe is seen from too high for it
  if (turned > 0.) gl_Position = vec4(2.,2.,2.,1.);
}`

// The sky of Decorative clouds. Shape and
// detail are generated from TP's noise texture.
const cloudVolume = `
uniform sampler2D noiseMap;
float threshold(float cover) {
  return .5 + .225 * (sqrt(1.-cover) - sqrt(cover));
}
float cloud(vec2 p) {
  return texture(noiseMap,p).r * .74 + texture(noiseMap,3.0*p).r * .19 + texture(noiseMap,9.0*p).r * .07;
}
vec4 volume(vec2 p, vec2 parallax, float limit) {
  // Integrate through a shallow cloud volume, from its dark base toward
  // the sunlit caps. Only a tilted camera sees the sides of each column.
  float body = 0., lightSum = 0.;
  for (int i=0; i<5; i++) {
    float h = float(i)*.25;
    vec2 q = p + parallax*(.6+h);
    float n = texture(noiseMap,q).r*.76 + texture(noiseMap,3.*q+.035*h).r*.24;
    float d = smoothstep(limit-.07,limit+.08,n-.14*h*h);
    float a = .53*d;
    lightSum = mix(lightSum,.25+.75*h,a);
    body += (1.-body)*a;
  }
  vec2 top = p + parallax*1.25;
  float sun = clamp(lightSum + (cloud(top)-cloud(top-vec2(.013,.017)))*2.4,0.,1.);
  vec3 light = mix(vec3(.29,.38,.55),vec3(1.,.995,.96),sun);
  return vec4(light,body);
}
`

export const skyCloudFragment = `precision highp float;
uniform vec2 scale, offset, fade, fog;
uniform float cover, opacity;
uniform vec3 fogColor;
in vec3 vPosition;
out vec4 color;
${cloudVolume}
void main() {
  vec2 p = vPosition.xy * scale + offset;
  vec2 slope = normalize(vPosition).xy * .055;
  vec4 puff = volume(p, slope, threshold(cover));
  float alpha = puff.a * opacity * (1.-smoothstep(fade.x,fade.y,length(vPosition.xy)));
  if (alpha < .004) discard;
  color = vec4(mix(puff.rgb, fogColor, smoothstep(fog.x,fog.y,length(vPosition))), alpha);
}`

// The clouds of the weather as they lie over the world (cloud-map.ts). `p` is
// a place in the plane that is drawn, `pixel` how much of it a pixel is.
export const cloudMap = `
uniform sampler2D noiseMap, cloudField, modelCloud, seen0, seen1, seen2, seen3; // cloud, and whether the satellite saw the place
uniform vec4 octaves[${OCTAVES.length}], streaks[${STREAKS.length}], puffs[${PUFFS.length}], amounts;
uniform vec3 places[4], fieldAt;
uniform vec2 worlds; // the world's width in the widest picture and in the forecast, 0 where they are less than all of it
uniform float alone;
uniform vec4 modelAt; // where the plane is in Mercator's world, and how far round the model's first column is
uniform vec2 modelled; // whether the model's cloud is there, and whether the plane is a globe's and goes on to the poles
vec2 wrapped(vec2 uv, float world) { return world > 0. ? vec2(mod(uv.x-.05,world)+.05,uv.y) : uv; }
float inside(vec2 uv, float world) {
  vec2 off = abs(uv-.5);
  return 1. - smoothstep(.45,.5,world > 0. ? off.y*.9 : max(off.x,off.y));
}
// The picture by a cubic spline in four samples, so that its pixels don't show;
// where they are smaller than the screen's, from its smaller copies.
vec3 spline(sampler2D map, vec2 uv, int level) {
  float l = float(level);
  vec2 size = vec2(textureSize(map,level));
  vec2 q = uv*size-.5, f = fract(q);
  q -= f;
  vec2 g = 1.-f;
  vec2 w0 = g*g*g/6., w1 = (4.-6.*f*f+3.*f*f*f)/6., w3 = f*f*f/6., w2 = 1.-w0-w1-w3;
  vec2 a = (q-.5+w1/(w0+w1))/size, b = (q+1.5+w3/(w2+w3))/size, k = w0+w1;
  return mix(mix(textureLod(map,b,l).rgb,textureLod(map,vec2(a.x,b.y),l).rgb,k.x),mix(textureLod(map,vec2(b.x,a.y),l).rgb,textureLod(map,a,l).rgb,k.x),k.y);
}
// cloud, whether it was seen, how much is thick, and how much this picture has to say here
vec4 look(sampler2D map, vec2 p, vec3 place, float world, float amount, int level, float pixel) {
  if (amount <= 0.) return vec4(0.);
  vec2 at = wrapped(p*place.z + place.xy, world);
  float w = inside(at,world)*amount;
  if (w <= 0.) return vec4(0.);
  float l = log2(max(1e-9,pixel*place.z*float(textureSize(map,0).x))) - float(level);
  vec3 seen = l < 1. ? spline(map,at,level) : vec3(0.);
  if (l > 0.) seen = mix(seen,textureLod(map,at,l+float(level)).rgb,min(l,1.));
  return vec4(seen,w);
}
// The forecast's cloud: the model's of all the world, from its own latitudes and longitudes, and until that is there the few places' of the view.
float forecast(vec2 p) {
  vec2 f = wrapped(p*fieldAt.z + fieldAt.xy, worlds.y), at = modelAt.xy+p*modelAt.z;
  float n = 3.14159265*(1.-2.*clamp(at.y,-1.,2.)), rows = float(textureSize(modelCloud,0).y);
  return modelled.x < .5 ? textureLod(cloudField,f,0.).r*inside(f,worlds.y)
    : textureLod(modelCloud,vec2(at.x-modelAt.w,((.5-atan(.5*(exp(n)-exp(-n)))/3.14159265)*(rows-1.)+.5)/rows),0.).r;
}
// How much cloud there is, and how much of it is thick: the finest picture of the place, and under it, and where it sees nothing, the wider ones.
vec2 coverAt(vec2 p, float pixel) {
  vec3 sum = vec3(0.);
  float left = 1., open = 1., beyond = abs(modelAt.y+p.y*modelAt.z-.5)-.5;
  vec4 s = look(seen3,p,places[3],0.,amounts.w,3,pixel);
  sum += left*s.w*vec3(s.x*s.y,s.y,s.z*s.y); left *= 1.-s.w*s.y; open *= 1.-s.w;
  if (left > .001) { s = look(seen2,p,places[2],0.,amounts.z,3,pixel); sum += left*s.w*vec3(s.x*s.y,s.y,s.z*s.y); left *= 1.-s.w*s.y; open *= 1.-s.w; }
  if (left > .001) { s = look(seen1,p,places[1],0.,amounts.y,1,pixel); sum += left*s.w*vec3(s.x*s.y,s.y,s.z*s.y); left *= 1.-s.w*s.y; open *= 1.-s.w; }
  if (left > .001) { s = look(seen0,p,places[0],worlds.x,amounts.x,0,pixel); sum += left*s.w*vec3(s.x*s.y,s.y,s.z*s.y); left *= 1.-s.w*s.y; open *= 1.-s.w; }
  // the forecast stands in where the satellites were asked and don't see, not where they are still to be asked; and past Mercator's ends on a globe alone
  float asked = modelled.x > .5 && beyond > 0. ? modelled.y*max(amounts.x,alone) : max(1.-open,alone), some = max(0.,asked-sum.y);
  return clamp(vec2(sum.x,sum.z)+(some > 0. ? some*forecast(p) : 0.),0.,1.);
}
// Where all is cloud there are no gaps, and where it ends the last are small, not cut off.
float threshold(float cover) { return .5 + .225*(sqrt(1.-cover)-sqrt(cover)) - .3*smoothstep(.6,1.,cover) + .18*(1.-smoothstep(0.,.22,cover)); }
vec2 laid(vec4 o, vec2 p) { return vec2(p.x*o.z-p.y*o.w,p.x*o.w+p.y*o.z) + o.xy; }
float fine; // how much of the plane a pixel is
// Where in the texture a corner has its part. In whole numbers: a sine makes blocks of the least difference within a cell.
vec2 other(vec2 cell) {
  uvec2 q = uvec2(ivec2(floor(cell+.5)) & ${ROUND - 1});
  uint h = (q.x*1597334677u) ^ (q.y*3812015801u);
  h = (h ^ (h >> 15))*2246822519u; h ^= h >> 13;
  return vec2(h & 1023u,(h >> 10) & 1023u)/1024.;
}
// The texture without its repeats (after Heitz and Neyret 2018, and Mikkelsen 2022): the plane is cut into triangles, each corner
// has a part of the texture of its own, and between them they go over into each other, with as much contrast as each has.
// It is read from within one repeat of it: from many times that the graphics card finds a pixel's place too roughly, in blocks.
float levelOf(vec4 o, float blur) { return max(0.,log2(fine*length(o.zw)*float(textureSize(noiseMap,0).x))+blur); }
float tiled(vec4 o, vec2 p, float blur) {
  vec2 uv = laid(o,p), c = floor(uv), f = uv-c;
  float level = levelOf(o,blur);
  bool upper = f.x+f.y > 1.;
  vec3 w = upper ? vec3(f.x+f.y-1.,1.-f.y,1.-f.x) : vec3(1.-f.x-f.y,f.x,f.y);
  // what hardly counts isn't read: that is a third of it and more
  w = max(vec3(0.),w*w*w-.012); w /= w.x+w.y+w.z;
  vec3 v = vec3(0.);
  if (w.x > 0.) v.x = textureLod(noiseMap,f+other(c+(upper ? 1. : 0.)),level).r-.5;
  if (w.y > 0.) v.y = textureLod(noiseMap,f+other(c+vec2(1.,0.)),level).r-.5;
  if (w.z > 0.) v.z = textureLod(noiseMap,f+other(c+vec2(0.,1.)),level).r-.5;
  return dot(w,v)/length(w);
}
// From smaller copies than it need be: what is but a few pixels large is grain, not cloud.
float octave(int i, vec2 p) { return tiled(octaves[i],p,2.); }
// How much of the sky is cloud about a place: what the satellite saw, gathered into fields and gaps.
float gathered(float cover, vec2 p) {
  float c = pow(clamp((cover-.03)/.97,0.,1.),.65);
  return clamp(c + 3.2*c*(1.-c)*(${sum}),0.,1.);
}
// Of what is thin only some is drawn as cloud: the rest is ice high up.
float solid(vec2 cover) { return mix(cover.y,cover.x,.45); }
float puff(int i, vec2 p) { return i < 2 ? tiled(puffs[i],p,.3) : textureLod(noiseMap,fract(laid(puffs[i],p)),levelOf(puffs[i],1.)).r - .5; }
float field(int i, vec2 p) { return tiled(octaves[i],p,1.2); }
// Clouds of a few pixels are grain: from further off they go over into those of the next size, that lie in the same fields, and
// from very far there is only what the satellite saw. x to z: how much there is of the small, the larger and the largest.
vec3 sizes;
void sizesFor(float pixel) {
  fine = pixel;
  sizes = vec3(smoothstep(80.,300.,1./(pixel*length(puffs[0].zw))),smoothstep(25.,95.,1./(pixel*length(octaves[3].zw))),smoothstep(25.,95.,1./(pixel*length(octaves[1].zw))));
}
// The pattern about .5; the parts are how much its three finenesses count.
float coarse(vec2 p, vec3 parts) {
  float n = 0.;
  if (sizes.y < 1.) n = sizes.z*(parts.x*(field(1,p)+.9*field(2,p)) + parts.y*field(0,p) + 2.*parts.z*field(3,p));
  if (sizes.x < 1. && sizes.y > 0.) n = mix(n,parts.x*(.75*field(2,p)+.8*field(3,p)+.7*puff(0,p)) + parts.y*puff(1,p) + parts.z*puff(2,p),sizes.y);
  if (sizes.x > 0.) n = mix(n,parts.x*(puff(0,p)+puff(1,p)),sizes.x);
  return .5+n;
}
// and their edges
float finest(vec2 p, vec3 parts) {
  if (sizes.x <= 0.) return 0.;
  float n = parts.y*puff(2,p);
  if (parts.z > 0.) n += parts.z*puff(3,p);
  n *= sizes.x;
  // close by they have wisps of their own, 400 m and less
  float close = smoothstep(150.,600.,1./(fine*length(puffs[3].zw)));
  if (close > 0.) n += close*.09*(textureLod(noiseMap,fract(laid(puffs[3],p)*5.),max(0.,levelOf(puffs[3],1.)+2.3)).r-.5);
  return n;
}
float pattern(vec2 p, vec3 parts) { return coarse(p,parts)+finest(p,parts); }
float cloud(vec2 p) { return pattern(p,vec3(.58,.16,.05)); }
// Integrate through a shallow cloud volume, from its dark base toward the
// sunlit caps. slope is how far the look goes sideways on the way through it.
vec4 volume(vec2 p, vec2 slope, float limit) {
  float body = 0., lightSum = 0.;
  // From far a cloud is many together: thin where they end and thick in the middle, or it looks cut out of paper.
  float far = 1.-sizes.x, low = mix(.07,.17,far), high = mix(.06,.3,far), much = mix(.53,.36,far);
  // the large of it changes little on the way through: it is read where that begins and ends
  vec3 parts = vec3(.6,.16,0.);
  float first = coarse(p+slope*.6,parts), last = coarse(p+slope*1.6,parts);
  // sure to be clear sky
  if (max(first,last) < limit-low-.12) return vec4(0.);
  for (int i=0; i<5; i++) {
    float h = float(i)*.25;
    vec2 q = p + slope*(.6+h);
    float n = mix(first,last,h)+finest(q,parts);
    float d = smoothstep(limit-low,limit+high,n-.14*h*h);
    float a = much*d;
    lightSum = mix(lightSum,.25+.75*h,a);
    body += (1.-body)*a;
  }
  vec2 top = p + slope*1.25;
  float n = cloud(top), rise = n-cloud(top-vec2(.013,.017)*mix(3.,1.,sizes.x)/length(puffs[0].zw));
  float sun = clamp(lightSum + rise*2.4,0.,1.);
  // the thin of it is gray, and where it is thick it stands up into the light
  sun = mix(sun,clamp(.36+.62*smoothstep(-.05,.46,n-max(limit,.34))+rise*1.2,0.,1.),far);
  return vec4(vec3(sun),body);
}
// A cloud's light, from volume(), as a simulated vehicle's camera and the map's tilted views have it: linear, 1 is a white wall in
// the sun. mu: how nearly the look is towards the sun, against which thin cloud glows.
vec3 cloudLight(vec4 seen, bool under, float mu) {
  vec3 light = under ? mix(vec3(.50,.56,.66),vec3(1.45,1.42,1.36),seen.r) : mix(vec3(.72,.80,.94),vec3(1.75,1.72,1.66),seen.r);
  return light + vec3(1.,.9,.72)*pow(max(mu,0.),10.)*(1.-seen.a)*2.2;
}
// How much of a cloud is right at a place, for an eye that is in it; and what it sees there, as cloudLight's. meter: one of the plane's units.
float inCloud(vec2 p, float meter) {
  sizesFor(meter);
  float c = gathered(solid(coverAt(p,meter*60.)),p);
  return c > .01 ? smoothstep(.01,.08,c)*smoothstep(.1,.6,volume(p,vec2(0.),threshold(c)).a) : 0.;
}
vec3 inside() { return cloudLight(vec4(.6,.6,.6,1.),true,0.); }
const vec3 ICE = vec3(1.2,1.22,1.26);
// how much of the air's color is before what is so many meters off
float airTo(float far) { return 1.-exp(-far/50000.); }
// Ice high up, combed into streaks that bend a little.
float veil(vec2 p) {
  vec2 bend = vec2(0.,octave(1,p)*.5);
  float n = 0.;
  ${STREAKS.map(([, , times], i) => `{ vec4 o = streaks[${i}]; n += ${i ? '.4' : '.6'}*texture(noiseMap,vec2(p.x*o.z-p.y*o.w,(p.x*o.w+p.y*o.z)*${times}.)+o.xy+bend,2.2).r; }`).join('\n  ')}
  return n;
}
`

export const sheetFragment = common + `
in vec2 local;
in float near;
uniform vec2 sun; // from a place to its shadow
uniform float colored; // how much of the rain's colors there is
uniform float turned; // a globe's sheet goes to its horizon, and has no edge
out vec4 color;
${radarMap}
${cloudMap}
void main() {
  vec2 uv = uvAt(local);
  float pixel = length(fwidth(local));
  if (near < 0.) discard;
  float known = within(uv,around.x);
  vec2 heard = enabled.z > 0. ? measured(local,pixel) : vec2(0.);
  float rain = mix(texture(rainMap,uv).r*known,heard.x,heard.y)*enabled.z;
  float alpha = 0.;
  vec3 rgb = vec3(0.);
  if (enabled.y > .5) {
    vec2 over = local-sun;
    sizesFor(pixel);
    float c = gathered(solid(coverAt(over,pixel)),over), limit = threshold(c);
    float shade = c > .01 ? .17*smoothstep(limit,limit+.1,coarse(over,vec3(.6,.16,.05)))*smoothstep(.01,.08,c) : 0.;
    rgb = mix(rgb,vec3(.035,.08,.16),shade);
    alpha += shade*(1.-alpha);
  }
  if (rain > .0 && colored > 0.) {
    vec3 wet = precipitation(rain);
    // near the ground the view is of the place and not of the radar
    float a = wetness(rain)*mix(.2,1.,enabled.x)*colored;
    rgb = mix(rgb,wet,a);
    alpha += a*(1.-alpha);
  }
  color = vec4(rgb,alpha)*max(edge(local),turned);
}`

// The ground's depth, as MapLibre keeps it: 1 and more where there is none.
const groundHere = `
uniform sampler2D groundDepth;
uniform vec2 pixels; // this picture's
uniform vec4 depths; // the depth of a point w into the view is x+y/w; how far before the ground they are all there; how much hills count
float depthHere() {
  // Each of its parts is so many 256ths, kept as the nearest 255th: from 128 on that is one less, and 128 itself is either. Read as
  // MapLibre reads it, a hill 10 km off was a kilometer or two from its place.
  vec4 kept = round(texture(groundDepth,gl_FragCoord.xy/pixels)*255.);
  kept += .5*(step(127.5,kept)+step(128.5,kept));
  return dot(kept/256.,vec4(1./16777216.,1./65536.,1./256.,1.));
}
`
/** how bright the light is that the map's clouds are taken in: what the simulated cameras come to by day */
const EXPOSURE = '1.'
export const deckVertex = `precision highp float;
in vec3 position;
${overEarth}
uniform float reach, height, bend; // bend: how far down the Earth's round takes it, a unit off
uniform vec3 eye;
out vec2 local;
out float level, deep, near; // its height, how far it is into the view, and whether it is on the globe's near side
void main() {
  local = rounded(position.xy*reach);
  vec2 off = local-eye.xy;
  // from under them they come down to the horizon, and no lower
  level = bend > 0. ? max(height-bend*dot(off,off),mix(eye.z,height,.01)) : height;
  gl_Position = put(vec3(local,level));
  near = front;
  deep = gl_Position.w;
  gl_Position.z = 0.;
}`

// The clouds are soft: they are drawn in a picture of half the size, a quarter of the work, and that is laid over the map.
export const overVertex = `precision highp float;
in vec3 position;
uniform float depth;
out vec2 at;
void main() {
  at = position.xy*.5+.5;
  gl_Position = vec4(position.xy,depth,1.);
}`
export const overFragment = `precision highp float;
uniform sampler2D picture;
in vec2 at;
out vec4 color;
void main() {
  color = texture(picture,at);
  if (color.a < .003) discard;
}`

// By the time of day (daylight.ts) the clouds are in its light, and what is far of them goes into the sky that is behind them: that
// is of another color to each side. Without DAYLIGHT these are the shaders of the plain sky, line for line.
const daylight = `
#ifdef DAYLIGHT
uniform vec3 tint;
uniform float lit; // how much of that sky there is, 0..1
#endif`
// The clouds from over and from under them, and in the sky a veil of ice high over them.
export const deckFragment = `precision highp float;
in vec2 local;
in float level, deep, near;
uniform vec3 eye;
${groundHere}
uniform float reach, strength, high, veiled; // the veil's height, and how much of it there is to see
uniform float grain; // a pixel of the screen in those of this picture
uniform float turned; // a globe's sheet goes to its horizon, and has no edge
uniform float raining; // whether rain is shown
uniform vec4 flash; // lightning: where, how far it lights the cloud, and how bright it is
uniform vec3 fog; // from where to where the haze is, and how much
uniform vec3 fogColor;
uniform vec4 sun; // towards it, and how many meters a unit is
${daylight}
out vec4 color;
${radarMap}
${cloudMap}
// The light as a camera takes it: what is bright goes over into white softly.
vec3 taken(vec3 c) { return pow(1.-exp(-c*${EXPOSURE}),vec3(1./2.2)); }
// mm/h: what a radar measured, and the forecast where none covers the place
float rainAt(vec2 p, float pixel) {
  vec2 heard = measured(p,pixel);
  if (heard.y >= 1.) return heard.x;
  vec2 f = wrapped(p*fieldAt.z + fieldAt.xy, worlds.y);
  return mix(texture(cloudField,f).g*inside(f,worlds.y),heard.x,heard.y);
}
// How far past the clouds the ground is that is seen here, up or down, in the plane's units; below 0 it is before them.
float past() {
  if (depths.w <= 0.) return 1e9;
  float z = depthHere();
  return z >= 1. ? 1e9 : abs(level-eye.z)*(depths.y/(z-depths.x)/deep-1.);
}
void main() {
  float far = length(local)/reach*(1.-turned);
  float pixel = sqrt(length(dFdx(local))*length(dFdy(local)))*grain;
  // left out and not drawn as nothing: the globe's far side is drawn after the near one in places, and would take its clouds away
  if (near < 0.) discard;
  if (far >= 1.) { color = vec4(0.); return; }
  float up = level-eye.z;
  bool under = up > 0.;
  up = abs(up) < 1e-9 ? 1e-9 : up;
  float edge = 1.-smoothstep(.6,1.,far);
  vec3 look = vec3(local,level)-eye;
  float mu = dot(normalize(look),sun.xyz);
  vec4 sum = vec4(0.); // what is seen, times its alpha
  vec2 cover = coverAt(local,pixel);
  sizesFor(pixel);
  // where it rains there is cloud
  float rain = raining > 0. ? rainAt(local,pixel) : 0.;
  float some = solid(cover);
  // a cloud is larger than its rain and has none of the radar's corners: some 5 km of it count together
  if (raining > 0. && some < .9) some = max(some,.9*smoothstep(.05,2.5,rainAt(local,max(pixel,.2/length(octaves[3].zw)))));
  float c = gathered(some,local);
  if (c > .01 && strength > .004) {
    vec2 slope = normalize(vec3(local-eye.xy,up)).xy*(under ? .055 : -.055)/length(puffs[0].zw);
    vec4 seen = volume(local,slope,threshold(c));
    // from far there are no single clouds: the fields themselves are lit from the same side
    vec2 off = vec2(.6,.8)*pixel*16.;
    float relief = sizes.y >= 1. ? 0. : (c-gathered(solid(coverAt(local-off,pixel)),local-off))*(1.-sizes.y);
    float lit = clamp(seen.r+.6*relief,0.,1.), air = under ? airTo(length(look)*sun.w) : 0.;
    // straight from above they are as the satellites' pictures have them, and tilted as a camera there does
    vec3 rgb = mix(mix(vec3(.29,.38,.55),vec3(1.,.995,.96),lit),taken(cloudLight(vec4(lit,seen.gba),under,mu)),fog.z);
    float a = seen.a*(under ? 1.-.6*air : mix(min(1.,.34+.58*lit+.3*smoothstep(.6,1.,c)),.54+.32*lit,sizes.x))*smoothstep(.01,.08,c)*strength*edge;
    #ifdef DAYLIGHT
    rgb *= tint;
    #endif
    // from under them they are dark where it rains
    if (under) rgb *= mix(1.,.45,smoothstep(.2,12.,rain));
    float before = under ? air : fog.z*smoothstep(fog.x,fog.y,length(look));
    #ifdef DAYLIGHT
    a *= 1.-before*lit; before *= 1.-lit;
    #endif
    rgb = mix(rgb,fogColor,before);
    sum = vec4(rgb*a,a);
  }
  // what of the ground is before them covers them, and a hill goes into them softly
  float behind = past();
  sum *= 1.-depths.w*(1.-smoothstep(0.,depths.z,behind));
  if (under && veiled > .004 && behind > 1e8) {
    // what is cold and not thick
    vec2 over = eye.xy + (local-eye.xy)*(high-eye.z)/up; // where the same look goes through the veil
    float some = clamp(coverAt(over,pixel).x-cover.y*.5,0.,1.);
    float a = .5*smoothstep(.6-.25*some,1.-.3*some,veil(over))*smoothstep(.05,.4,some)*veiled*edge;
    vec3 ice = taken(ICE);
    float before = airTo(length(look)*(high-eye.z)/up*sun.w);
    #ifdef DAYLIGHT
    ice *= tint; a *= 1.-before*lit; before *= 1.-lit;
    #endif
    sum += (1.-sum.a)*vec4(mix(ice,fogColor,before)*a,a);
  }
  if (flash.w > 0.) {
    vec2 d = (local-flash.xy)/flash.z;
    float lit = flash.w*mix(.3,1.,sum.a)*edge*min(1.,1.3*exp(-dot(d,d)*9.)+.75*exp(-dot(d,d)*1.8));
    sum = mix(sum,vec4(.93,.95,1.,1.),lit);
  }
  color = sum;
}`

// What an eye sees that is in the clouds: what is near, and then only them. It lies over all of the picture, the clouds' own too.
export const murkVertex = `precision highp float;
in vec3 position;
void main() { gl_Position = vec4(position.xy,0.,1.); }`
export const murkFragment = `precision highp float;
uniform vec3 eye;
${groundHere}
uniform float murk, dims; // how much it is in them, and how much of what is w into the view they take: 1-e^(-w*dims)
uniform float raining;
uniform vec4 sun; // how many meters a unit is
${daylight}
out vec4 color;
${radarMap}
${cloudMap}
void main() {
  float meter = 1./sun.w, z = depthHere(), there = murk*inCloud(eye.xy,meter);
  if (z < 1.) there *= 1.-exp(-depths.y/(z-depths.x)*dims);
  vec3 rgb = pow(1.-exp(-inside()*${EXPOSURE}),vec3(1./2.2));
  #ifdef DAYLIGHT
  rgb *= tint;
  #endif
  if (raining > 0.) rgb *= mix(1.,.6,smoothstep(.2,12.,measured(eye.xy,meter*2000.).x));
  color = vec4(rgb*there,there);
}`

/** how many sizes of the wind's lines there are at once */
export const WIND_LEVELS = 7
/** a line's parts, at the most */
export const WIND_PARTS = 30
const windColor = WIND_COLORS.map(([at, ...c], i) => {
  const color = `vec3(${c.map((v) => v.toFixed(2)).join(',')})`
  return i ? `c = mix(c,${color},smoothstep(${WIND_COLORS[i-1]![0]}.,${at}.,speed));` : `vec3 c = ${color};`
}).join(' ')
// The wind's lines (wind-layer.ts), as air is drawn: long, thin and soft, fading at both ends, with a little sway. Each begins at a
// place over the ground, grows along the wind's way from there, glides on along it and fades: the ribbon's points are that way, followed
// through the wind step by step. They are of several sizes, each twice the one before it, in a square of its own around what is seen
// at the distance where they look as large as they are meant to.
// All is from the eye, in sides of the smallest square.
export const windVertex = `precision highp float;
${overEarth}
uniform sampler2D before, now, ground;
uniform vec3 boxes[${WIND_LEVELS}], anchors[${WIND_LEVELS}]; // the middle of each square, and where that is on its own pattern, which stands still over the world
uniform vec3 cells, groundAt, rise; // cells: how many places the wind is of, across and down, and the first one's longitude; rise: a meter, and how high the eye and the highest wind are, in meters
uniform vec4 over; // how high it is, before and now, in meters, and whether that is over the sea
uniform vec2 eye, screen;
uniform float unit, first, blend, seconds, reach, whole, wide, close, round, strength, least; // round: all around the eye, and not in a layer over the ground; least: how high that is where the wind's height is under it, in meters
uniform float parts, thick, swing, coarse; // how many parts a line has, and how thick it is and how much it sways, of what is usual; coarse: which of the wind's smaller pictures it goes by
uniform int levels;
in vec3 position;
out float seen, across;
out vec3 tint;
vec3 colorOf(float speed) { ${windColor} return c; }
// four random numbers of a line (PCG)
vec4 random(uint n) {
  uvec4 v = uvec4(n,n+7u,n*3u,n^91u)*1664525u+1013904223u;
  v += v.yzxy*v.wxyz; v ^= v>>16u; v += v.yzxy*v.wxyz;
  return vec4(v>>8u)/16777216.;
}
// how much of a line's length is seen that goes a way from a place, which is a on the screen and looks so large there: 0 straight at the eye
float seenOf(vec3 p, vec2 way, float size, vec4 a, float large) {
  vec4 b = toward(p,vec3(way*size*.001,0.));
  return length((b.xy*a.w-a.xy*b.w)*screen)/(2.*a.w*a.w)/(large*wide*.001);
}
vec2 windAt(vec2 p) {
  // from Mercator's plane to the model's own latitudes and longitudes
  vec2 at = eye+p*unit;
  at.y = clamp(at.y,-1.,2.);
  float n = 3.14159265*(1.-2.*at.y), south = .5-atan(.5*(exp(n)-exp(-n)))/3.14159265;
  vec2 uv = vec2(at.x-.5-cells.z/360.+.5/cells.x,(south*(cells.y-1.)+.5)/cells.y);
  vec2 v = textureLod(now,uv,coarse).xy;
  return blend < 1. ? mix(textureLod(before,uv,coarse).xy,v,blend) : v;
}
// how far it sways to the side and up after so much of its way, in the screen's pixels, and how steeply
vec4 sway(float way, vec4 r) {
  vec2 k = vec2(.021,.013)*(.8+.4*r.yz), w = way*k+r.xw*6.2832;
  return vec4(6.*sin(w.x)+4.*sin(w.y),3.*cos(w.y),6.*k.x*cos(w.x)+4.*k.y*cos(w.y),-3.*k.y*sin(w.y));
}
// how far a line goes in all of its time in a wind so fast: so much of the screen, in fast wind further, though calm air is still
// seen to move, and as far as it does where that is more
float farIn(float speed, float rate, float size) { return max(reach/sqrt(max(speed,.2)),rise.x/(rate*size)); }
// the same in the layer, where none leaves its square
float paceIn(float speed, float rate, float size) { return min(farIn(speed,rate,size),.3/max(speed,.2)); }
float layer(float height, float sea, float ground, float some) {
  return ground+min(rise.z,sea > .5 ? max(height-ground,least) : height)*(.55+.9*some);
}
void main() {
  gl_Position = vec4(2.,2.,2.,1.);
  int level = gl_InstanceID%levels;
  float size = float(1<<level), tip = min(1.,(position.x+.5)*${WIND_PARTS}./parts);
  across = position.y*2.;
  // the same lines for a size, whichever of the squares it is now
  vec4 r = fract(random(uint(gl_InstanceID/levels))+(first+float(level))*vec4(.7549,.5698,.3247,.4142));
  float rate = .1+.04*fract(r.w*7.3), life = seconds*rate+r.z, phase = fract(life);
  // each time somewhere else
  vec3 at = vec3(r.xy+floor(life)*vec2(.7549,.5698),fract(r.w*13.7)), middle = boxes[level];
  vec2 p = middle.xy+(fract(at.xy-anchors[level].xy)-.5)*size, v = windAt(p);
  float world = eye.y+p.y*unit, speed = length(v);
  // on a globe nearly to the poles, where Mercator's places grow ever smaller: from 75 degrees on fewer of them go as far over the ground as there
  float n = 3.14159265*(1.-2.*clamp(world,-1.,2.)), grows = turned > 0. ? max(1.,.5*(exp(n)+exp(-n))/3.864) : 1.;
  if (speed < .2 || past(p) || (turned > 0. ? grows > 30. : world < .004 || world > .996) || fract(r.x*53.7+r.y*91.3) > 1./(grows*grows)) return;
  float far = farIn(speed,rate,size), high;
  vec3 off = vec3(0.);
  if (round > .5) {
    vec3 q = fract(at+vec3(v*far*phase,0.)-anchors[level])-.5;
    off = abs(q);
    p = middle.xy+q.xy*size;
    high = middle.z+q.z*size;
    if (high < (texture(ground,p*groundAt.z+groundAt.xy).r+1.-rise.y)*rise.x) return;
  } else {
    far = paceIn(speed,rate,size);
    off.xy = abs(fract(at.xy-anchors[level].xy)-.5);
    float under = texture(ground,p*groundAt.z+groundAt.xy).r;
    high = (mix(layer(over.x,over.z,under,at.z),layer(over.y,over.w,under,at.z),blend)-rise.y)*rise.x;
  }
  // the ones out of view are most of them
  vec4 a = put(vec3(p,high));
  if (front < 0. || a.w <= 0. || max(abs(a.x),abs(a.y)) > a.w*2.2) return;
  // how large it looks, of what is meant: from half to twice that it is there, the most of them in the middle
  float large = size*whole/a.w, some = 1.-abs(log2(large));
  // in light wind there are fewer, and along the layer, where it is seen from the side, no more of them than from above
  some *= mix(.65,1.,smoothstep(3.,20.,speed))*(round > .5 ? 1. : min(1.,1.8*abs(high)/length(vec3(p,high))));
  some = smoothstep(0.,.1,some*1.1-fract(r.w*29.17+r.x));
  if (some <= 0.) return;
  float gone = 0.; // of its way, in the screen's pixels where it is as large as it is meant to be
  if (round > .5) {
    float back = reach/sqrt(speed)*min(.5,phase)*(1.-tip);
    p -= v*back*size;
    gone = (far*phase-back)*speed*wide;
  }
  else {
    // One that goes away from the eye is drawn longer, back past its beginning: far off nothing would be left of it, and with the
    // wind along the view the upper half of a tilted map had none.
    float longer = clamp(.5/max(.01,seenOf(vec3(p,high),v/speed,size*grows,a,large)),1.,4.);
    // The same steps for all of its points, or each would be on a way of its own where the wind turns. And each as fast as the wind is
    // there: one that came out of calm air into a storm at the pace it began with was thrown back and forth over half an ocean.
    float way = max(.5-.5*longer,phase-(1.-tip)*.5*longer), steps = size*unit > 2e-4 ? 12. : 1.;
    p += min(0.,way)*far*size*grows*v;
    for (float i = 0.; i < steps; i++) {
      float hop = min(1./steps,way-i/steps)*size*grows;
      if (hop <= 0.) break;
      vec2 halfway = windAt(p+.5*hop*v*paceIn(length(v),rate,size));
      p += hop*halfway*paceIn(length(halfway),rate,size);
      v = windAt(p);
    }
    gone = way*far*speed*wide;
    speed = length(v);
  }
  vec2 along = v/max(speed,.01), aside = vec2(-along.y,along.x);
  // how much of its length is seen: one that comes at the eye would curl if it swayed
  a = put(vec3(p,high));
  if (front < 0. || a.w <= 0.) return;
  float seenLong = seenOf(vec3(p,high),along,size*grows,a,large);
  vec4 s = sway(gone,r)*smoothstep(.25,.9,seenLong)*swing;
  p += aside*s.x*size/wide;
  vec3 to = vec3(p,high+s.y*size/wide);
  a = put(to);
  vec4 b = toward(to,vec3(along+aside*s.z,s.w)*size*.001);
  vec2 tangent = (b.xy*a.w-a.xy*b.w)*screen;
  float run = length(tangent);
  if (a.w <= 0. || run <= 0.) return;
  // lighter than the scale: green alone is lost over a forest
  tint = mix(colorOf(speed),vec3(1.),${WIND_LIGHTER});
  float half_ = 2.4*thick*large, ends = smoothstep(0.,.55,tip)*(1.-smoothstep(.7,1.,tip));
  seen = .5*strength*some*ends*smoothstep(0.,.25,phase)*(1.-smoothstep(.7,1.,phase))*smoothstep(.2,1.5,speed);
  // thinner than a pixel it is fainter, and fainter where it comes right at the eye; around the vehicle also far off
  seen *= min(1.,half_)*(round > .5 ? smoothstep(.05,.3,seenLong)/(1.+.04*a.w/close) : smoothstep(0.,.03,seenLong));
  seen *= 1.-smoothstep(.42,.5,max(off.x,max(off.y,off.z)));
  a.xy += vec2(-tangent.y,tangent.x)/run*2.*max(1.,half_)*across*a.w/screen;
  gl_Position = a;
}`

export const windFragment = `precision highp float;
in float seen, across;
in vec3 tint;
out vec4 color;
void main() {
  // soft at its sides, which are darker: that keeps it apart from cloud and snow
  float d = across*across;
  color = vec4(tint*(1.-.65*d),seen*(1.-d));
}`

// One instanced ribbon for each streak of rain. The width stays in screen pixels even as the map tilts.
export const trailVertex = common + overEarth + `
in vec3 position;
in vec4 seed;
${radarMap}
out vec4 tint;
out float across;
void main() {
  float tip = position.x + .5;
  across = position.y*2.;
  vec2 start = fract(seed.xy-anchor+.5)-.5;
  vec2 wind = texture(flow,uvAt(start)).xy;
  float height;
  float opacity;
  float wide;
  vec3 dir;
  vec2 p;
  vec2 heard = measured(start,0.);
  float rate = mix(texture(rainMap,uvAt(start)).r*within(uvAt(start),around.x),heard.x,heard.y);
  float fall = fract(seed.z + seconds*(1.5+seed.w));
  float f = fall + (tip-1.)*.052;
  dir = vec3(wind*.48,-9.);
  p = start + dir.xy*.008*(f-.5);
  height = (1.-f)*.072 + lift;
  wide = 2.;
  opacity = smoothstep(0.,.12,fall)*(1.-smoothstep(.88,1.,fall)) * smoothstep(.0,.35,rate) * step(seed.w,.28+.1*rate);
  // from right above it is only specks over the radar's colors
  tint = vec4(.62,.76,.9,opacity*.7*smoothstep(.1,.6,tilt)*(1.-turned));
  tint.a *= tip*edge(p)*edge(start);
  vec3 to = vec3(p, surface(p)+height);
  vec4 a = put(to);
  if (front < 0.) tint.a = 0.;
  vec4 b = a + toward(to,dir*.0001);
  vec2 tangent = (b.xy*a.w-a.xy*b.w)*screen;
  vec2 normal = vec2(-tangent.y,tangent.x)/max(1.e-10,length(tangent));
  tint.a *= smoothstep(.2,1.6,length(tangent)/max(.01,a.w*a.w)*10.);
  a.xy += normal*wide*across*a.w/screen;
  gl_Position = a;
}`

export const trailFragment = `precision highp float;
in vec4 tint;
in float across;
out vec4 color;
void main() {
  float d = abs(across);
  color = vec4(mix(tint.rgb,vec3(.035,.12,.18),smoothstep(.42,.86,d)),tint.a*(1.-smoothstep(.45,1.,d)));
}`
