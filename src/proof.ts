import { lookUp, TABLE_SIZE } from './color.js';
import type { Surface } from './plates.js';
import type { Channels } from './scene.js';
import { laidOver } from './spots.js';

/** How finished plates are shown. Changing it never redraws the artwork. */
export interface ProofOptions {
  /** Which plates to show: C, M, Y, K, then each named ink. One that is not listed is shown. */
  plates: readonly boolean[];
  /** Highlight everything above this total ink, in percent. */
  inkLimit?: number;
}

const VERTEX = `#version 300 es
out vec2 at;
void main() {
  at = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * `canvases` is how many canvases of named inks there are. A named ink is shown as the
 * press-ink mix the file gives for it, laid over the other inks as `laidOver` says.
 */
const fragment = (canvases: number) => {
  const each = (line: (i: number) => string) => Array.from({ length: canvases }, (_, i) => line(i)).join('\n');
  return `#version 300 es
precision highp float;
uniform sampler2D cmyPlate;
uniform sampler2D kPlate;
uniform highp sampler3D table;
uniform vec4 shown;
uniform float limit;
uniform bool rgb;
${each((i) => `uniform sampler2D spotPlate${i};`)}
${canvases ? `uniform vec4 looks[${canvases * 3}];` : ''}
in vec2 at;
out vec4 color;
const float N = ${TABLE_SIZE}.0;
// The table stacks one cyan–magenta–yellow cube per black step along z.
vec3 onScreen(vec4 ink) {
  vec4 x = clamp(ink, 0.0, 1.0) * (N - 1.0);
  float k = min(floor(x.w), N - 2.0);
  vec3 at = vec3(x.xy + 0.5, x.z + 0.5 + k * N) / vec3(N, N, N * N);
  return mix(texture(table, at).rgb, texture(table, at + vec3(0.0, 0.0, 1.0 / N)).rgb, x.w - k);
}
// Plates are premultiplied: bare paper adds the light the art does not cover.
vec3 lightOf(vec4 plate) { return plate.rgb + (1.0 - plate.a); }
void main() {
  vec2 p = vec2(at.x, 1.0 - at.y);
  vec3 light = lightOf(texture(cmyPlate, p));
  if (rgb) { color = vec4(light, 1.0); return; }
  vec4 ink = vec4(1.0 - light, 1.0 - lightOf(texture(kPlate, p)).r);
  float total = dot(ink, vec4(100.0));
  ink *= shown;
${each(
  (i) => `  vec3 spot${i} = 1.0 - lightOf(texture(spotPlate${i}, p));
  total += dot(spot${i}, vec3(100.0));
  ink = 1.0 - (1.0 - ink) * (1.0 - spot${i}.r * looks[${i * 3}]) * (1.0 - spot${i}.g * looks[${i * 3 + 1}]) * (1.0 - spot${i}.b * looks[${i * 3 + 2}]);`,
)}
  vec3 proof = onScreen(ink);
  if (limit > 0.0) {
    float grey = dot(proof, vec3(0.3, 0.59, 0.11)) * 0.45 + 0.55;
    float over = smoothstep(limit, limit + 40.0, total);
    proof = total > limit ? mix(vec3(1.0, 0.62, 0.1), vec3(0.87, 0.07, 0.16), over) : vec3(grey);
  }
  color = vec4(proof, 1.0);
}`;
};

/** The table sits between the press plates and the canvases of named inks. */
const TABLE_UNIT = 2;
const unitOf = (plate: number) => (plate < TABLE_UNIT ? plate : plate + 1);

/** Turns ink plates into screen colour on the graphics card, with a plain fallback. */
export class Proofer {
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly gl: WebGL2RenderingContext | null;
  private readonly at: Record<'shown' | 'limit' | 'rgb' | 'looks', WebGLUniformLocation | null> = { shown: null, limit: null, rgb: null, looks: null };
  /** The program for a design without named inks, which most are. */
  private readonly early?: WebGLProgram;
  private table = new Uint8Array(0);
  private spots: readonly Channels[] = [];

  /** The graphics card is set to work at once, as it takes a while and the design is not read yet. */
  constructor(gpu = true) {
    this.gl = gpu ? this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false }) : null;
    if (this.gl) this.early = this.program(this.gl, 0);
  }

  /** Whether it worked is not asked here: that would wait for the graphics card. */
  private program(gl: WebGL2RenderingContext, canvases: number): WebGLProgram {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, fragment(canvases)],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    return program;
  }

  /** What the design needs. `spots`: for each named ink, the mix of press inks that shows it at full strength. */
  prepare(table: Uint8Array<ArrayBuffer>, spots: readonly Channels[] = []): this {
    this.table = table;
    this.spots = spots;
    const gl = this.gl;
    if (!gl) return this;
    const canvases = Math.ceil(spots.length / 3);
    const program = canvases ? this.program(gl, canvases) : this.early!;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Shader failed');
    gl.useProgram(program);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    ['cmyPlate', 'kPlate', ...Array.from({ length: canvases }, (_, i) => `spotPlate${i}`)].forEach((name, plate) => {
      const unit = unitOf(plate);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
      for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
    });
    gl.activeTexture(gl.TEXTURE0 + TABLE_UNIT);
    gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, key, gl.LINEAR);
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, key, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, TABLE_SIZE, TABLE_SIZE, TABLE_SIZE ** 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, table);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.uniform1i(gl.getUniformLocation(program, 'table'), TABLE_UNIT);
    for (const name of ['shown', 'limit', 'rgb', 'looks'] as const) this.at[name] = gl.getUniformLocation(program, name);
    return this;
  }

  proof(surface: Surface, options: ProofOptions): ImageBitmap {
    const { width, height } = surface.plates[0]!.ctx.canvas;
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return this.plain(surface, options, width, height);
    this.canvas.width = width;
    this.canvas.height = height;
    gl.viewport(0, 0, width, height);
    surface.plates.forEach(({ ctx }, plate) => {
      gl.activeTexture(gl.TEXTURE0 + unitOf(plate));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ctx.canvas);
    });
    const on = (plate: number) => options.plates[plate] !== false;
    gl.uniform4f(this.at.shown, Number(on(0)), Number(on(1)), Number(on(2)), Number(on(3)));
    // A hidden named ink keeps its place in the total but adds no colour.
    if (this.spots.length) {
      const looks = new Float32Array(Math.ceil(this.spots.length / 3) * 12);
      this.spots.forEach((look, i) => on(4 + i) && looks.set(look, i * 4));
      gl.uniform4fv(this.at.looks, looks);
    }
    gl.uniform1f(this.at.limit, options.inkLimit ?? 0);
    gl.uniform1i(this.at.rgb, surface.plates[0]!.kind === 'rgb' ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return this.canvas.transferToImageBitmap();
  }

  private plain(surface: Surface, options: ProofOptions, width: number, height: number): ImageBitmap {
    const out = new OffscreenCanvas(width, height);
    const ctx = out.getContext('2d')!;
    const image = surface.plates[0]!.ctx.getImageData(0, 0, width, height);
    const d = image.data;
    const [k, ...named] = surface.plates.slice(1).map((plate) => plate.ctx.getImageData(0, 0, width, height).data);
    const on = (plate: number) => options.plates[plate] !== false;
    for (let i = 0; i < d.length; i += 4) {
      const ink = inkAt(d, k, i);
      if (k) {
        let total = ink[0] + ink[1] + ink[2] + ink[3];
        const seen = ink.map((v, c) => (on(c) ? v : 0));
        this.spots.forEach((look, n) => {
          const amount = inkAt(named[Math.floor(n / 3)]!, undefined, i)[n % 3]!;
          total += amount;
          if (on(4 + n)) look.forEach((v, c) => (seen[c] = laidOver(seen[c]!, v * amount)));
        });
        const over = options.inkLimit !== undefined && total * 100 > options.inkLimit;
        const rgb = over ? [222, 18, 41] : lookUp(this.table, seen as unknown as Channels);
        [d[i], d[i + 1], d[i + 2]] = rgb as [number, number, number];
      } else for (let c = 0; c < 3; c++) d[i + c] = 255 - ink[c]! * 255;
      d[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return out.transferToImageBitmap();
  }
}

/**
 * Ink amounts of one pixel, 0–1, from unpremultiplied plate data: three from the first
 * plate and black from the second. A canvas of named inks is read as a first plate.
 */
export function inkAt(cmy: ArrayLike<number>, k: ArrayLike<number> | undefined, i = 0): [number, number, number, number] {
  const a = cmy[i + 3]! / 255;
  const ink = (v: number, alpha: number) => (1 - v / 255) * alpha;
  return [ink(cmy[i]!, a), ink(cmy[i + 1]!, a), ink(cmy[i + 2]!, a), k ? ink(k[i]!, k[i + 3]! / 255) : 0];
}
