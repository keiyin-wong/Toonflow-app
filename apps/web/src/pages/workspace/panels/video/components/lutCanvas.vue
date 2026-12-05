<template>
  <canvas ref="canvas" class="boxMedia lutCanvas" />
</template>

<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Media } from "../media";
import { loadLut, mixLut, type Lut } from "../lut";

// 盖在片段画面上的 WebGL2 画布：每帧把视频（或图片）经三维 LUT 重画一次，下面的 <video> 仍负责播放与声音。
const props = defineProps<{ source: HTMLVideoElement | HTMLImageElement | undefined; src: string; amount: number }>();
const media = inject<Media>("videoMedia")!;
const canvas = ref<HTMLCanvasElement>();
let gl: WebGL2RenderingContext | null = null;
let frame = 0;
let lastTime = -1;
let dirty = true;

const vertex = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
const fragment = `#version 300 es
precision highp float; precision highp sampler3D;
uniform sampler2D image; uniform sampler3D lut; uniform float size;
in vec2 uv; out vec4 color;
void main() {
  vec4 c = texture(image, uv);
  color = vec4(texture(lut, c.rgb * ((size - 1.0) / size) + 0.5 / size).rgb, c.a);
}`;

function setup(context: WebGL2RenderingContext) {
  const compile = (type: number, code: string) => {
    const shader = context.createShader(type)!;
    context.shaderSource(shader, code);
    context.compileShader(shader);
    return shader;
  };
  const program = context.createProgram()!;
  context.attachShader(program, compile(context.VERTEX_SHADER, vertex));
  context.attachShader(program, compile(context.FRAGMENT_SHADER, fragment));
  context.linkProgram(program);
  context.useProgram(program);
  const buffer = context.createBuffer();
  context.bindBuffer(context.ARRAY_BUFFER, buffer);
  context.bufferData(context.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), context.STATIC_DRAW);
  const location = context.getAttribLocation(program, "p");
  context.enableVertexAttribArray(location);
  context.vertexAttribPointer(location, 2, context.FLOAT, false, 0, 0);
  context.uniform1i(context.getUniformLocation(program, "image"), 0);
  context.uniform1i(context.getUniformLocation(program, "lut"), 1);
  for (const [unit, target] of [[0, context.TEXTURE_2D], [1, context.TEXTURE_3D]] as const) {
    context.activeTexture(context.TEXTURE0 + unit);
    context.bindTexture(target, context.createTexture());
    context.texParameteri(target, context.TEXTURE_MIN_FILTER, context.LINEAR);
    context.texParameteri(target, context.TEXTURE_MAG_FILTER, context.LINEAR);
    context.texParameteri(target, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE);
    context.texParameteri(target, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE);
    if (target === context.TEXTURE_3D) context.texParameteri(target, context.TEXTURE_WRAP_R, context.CLAMP_TO_EDGE);
  }
  context.pixelStorei(context.UNPACK_ALIGNMENT, 1);
  return program;
}

function uploadLut(lut: Lut) {
  if (!gl) return;
  const bytes = Uint8Array.from(lut.data, value => Math.round(value * 255));
  gl.activeTexture(gl.TEXTURE1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, lut.size, lut.size, lut.size, 0, gl.RGB, gl.UNSIGNED_BYTE, bytes);
  gl.uniform1f(gl.getUniformLocation(gl.getParameter(gl.CURRENT_PROGRAM), "size"), lut.size);
  dirty = true;
}

function draw() {
  frame = requestAnimationFrame(draw);
  const source = props.source;
  const element = canvas.value;
  if (!gl || !source || !element) return;
  const video = source instanceof HTMLVideoElement ? source : null;
  const width = video ? video.videoWidth : (source as HTMLImageElement).naturalWidth;
  const height = video ? video.videoHeight : (source as HTMLImageElement).naturalHeight;
  if (!width || !height || (video && video.readyState < 2)) return;
  const time = video ? video.currentTime : 0;
  if (!dirty && time === lastTime && (!video || video.paused)) return;
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
  if (element.width !== w || element.height !== h) {
    element.width = w;
    element.height = h;
    gl.viewport(0, 0, w, h);
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  lastTime = time;
  dirty = false;
}

onMounted(() => {
  gl = canvas.value?.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: false }) ?? null;
  if (!gl) return;
  setup(gl);
  void refreshLut();
  frame = requestAnimationFrame(draw);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  gl = null;
});

async function refreshLut() {
  const { src, amount } = props;
  const lut = await loadLut(src, path => media.files.readText(path)).catch(() => null);
  if (lut && src === props.src && amount === props.amount) uploadLut(mixLut(lut, amount));
}
watch(() => [props.src, props.amount], () => void refreshLut());
watch(() => props.source, () => { dirty = true; });
</script>
