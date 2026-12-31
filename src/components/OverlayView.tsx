import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AppSettings,
  AudioBeat,
  DEFAULT_MEDIA,
  DEFAULT_SETTINGS,
  MediaInfo,
} from "../types";

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinear(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 mixOklab(vec3 srgbA, vec3 srgbB, float t) {
  vec3 labA = linearToOklab(srgbToLinear(srgbA));
  vec3 labB = linearToOklab(srgbToLinear(srgbB));
  return clamp(linearToSrgb(oklabToLinear(mix(labA, labB, clamp(t, 0.0, 1.0)))), 0.0, 1.0);
}

// Jimenez 2-op Interleaved Gradient Noise for 8-bit OLED banding elimination
float interleavedGradientNoise(vec2 fragCoord) {
  return fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
}

void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_enabled;
uniform int u_mode; // 0 = ambient, 1 = breathe, 2 = static, 3 = musicSync, 4 = cyclic
uniform int u_gradientType; // 0 = twoColor, 1 = oneColor
uniform vec3 u_primary;
uniform vec3 u_secondary;
uniform float u_thickness;
uniform float u_glow;
uniform float u_opacity;
uniform float u_speed;
uniform float u_cornerRadius;
uniform float u_beat;
uniform float u_bass;
uniform float u_mid;
uniform float u_high;
uniform float u_midPhase;
uniform vec4 u_edges; // top, right, bottom, left
uniform float u_monGain;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float valueNoise(float x) {
  float i = floor(x);
  float f = fract(x);
  float u = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), u);
}

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinear(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 mixOklab(vec3 srgbA, vec3 srgbB, float t) {
  vec3 labA = linearToOklab(srgbToLinear(srgbA));
  vec3 labB = linearToOklab(srgbToLinear(srgbB));
  return clamp(linearToSrgb(oklabToLinear(mix(labA, labB, clamp(t, 0.0, 1.0)))), 0.0, 1.0);
}

// Jimenez 2-op Interleaved Gradient Noise for 8-bit OLED banding elimination
float interleavedGradientNoise(vec2 fragCoord) {
  return fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
}

void main() {
  if (u_enabled < 0.5) {
    outColor = vec4(0.0);
    return;
  }

  vec2 px = v_uv * u_resolution;
  vec2 halfSize = u_resolution * 0.5;
  vec2 centered = px - halfSize;

  float radius = min(u_cornerRadius, min(halfSize.x, halfSize.y));
  float distToEdge = max(-sdRoundedBox(centered, halfSize, radius), 0.0);

  // Per-edge mask: top (v_uv.y > 0.5), right (v_uv.x > 0.5), bottom (v_uv.y < 0.5), left (v_uv.x < 0.5)
  float dTop = u_resolution.y - px.y;
  float dBottom = px.y;
  float dLeft = px.x;
  float dRight = u_resolution.x - px.x;
  float minD = min(min(dTop, dBottom), min(dLeft, dRight));
  float edgeMask = 0.0;
  edgeMask = max(edgeMask, u_edges.x * smoothstep(dTop - 16.0, dTop + 2.0, minD + 8.0));
  edgeMask = max(edgeMask, u_edges.y * smoothstep(dRight - 16.0, dRight + 2.0, minD + 8.0));
  edgeMask = max(edgeMask, u_edges.z * smoothstep(dBottom - 16.0, dBottom + 2.0, minD + 8.0));
  edgeMask = max(edgeMask, u_edges.w * smoothstep(dLeft - 16.0, dLeft + 2.0, minD + 8.0));

  // Bass drives rim thickness & bloom punch
  float bassPunch = (u_mode == 3) ? u_bass : 0.0;
  float beatBoost = (u_mode == 3) ? u_beat : 0.0;
  float coreThickness = max(u_thickness * (1.0 + bassPunch * 0.85 + beatBoost * 0.25), 1.0);
  float bloomSpread = coreThickness * (1.2 + (u_glow + bassPunch * 0.35) * 4.2);

  float coreRim = exp(-pow(distToEdge / (coreThickness * 0.55), 2.0));
  float softBloom = exp(-distToEdge / max(bloomSpread * 0.42, 1.0));

  float angle = atan(centered.y, centered.x);
  float t = u_time * u_speed;

  float colorMix = 0.0;
  if (u_gradientType == 0) {
    if (u_mode == 0) {
      colorMix = 0.5 + 0.5 * sin(angle * 2.0 + t * 0.9 + sin(angle - t * 0.45) * 0.8);
    } else if (u_mode == 3) {
      colorMix = 0.5 + 0.5 * sin(angle * 2.0 - u_midPhase * 0.7 + sin(angle + t * 0.4) * 0.9);
    } else if (u_mode == 4) {
      colorMix = 0.5 + 0.5 * cos(angle - t * 2.0);
    } else if (u_mode == 1) {
      colorMix = 0.5 + 0.5 * sin(angle + t * 0.35);
    } else {
      colorMix = 0.5 + 0.5 * sin(angle + 0.785);
    }
  }

  vec3 col = mixOklab(u_primary, u_secondary, colorMix);

  float modePulse = 1.0;
  if (u_mode == 0) {
    modePulse = 0.86 + 0.14 * sin(angle * 3.0 - t * 1.35);
  } else if (u_mode == 1) {
    float breath = 0.5 - 0.5 * cos(t * 1.6);
    modePulse = 0.42 + 0.58 * breath;
  } else if (u_mode == 3) {
    // Asymmetric traveling lobes with low dark floor (~0.08) so unlit edges fade dark
    float lobe1 = pow(0.5 + 0.5 * cos(angle - u_midPhase * 1.15), 3.2);
    float lobe2 = pow(0.5 + 0.5 * cos(angle * 2.0 + u_midPhase * 0.82 + 2.1), 4.0) * 0.75;
    float lobe3 = pow(0.5 + 0.5 * cos(angle - u_midPhase * 0.55 + 4.2), 2.6) * 0.55;
    float lobes = clamp(max(lobe1, max(lobe2, lobe3)), 0.0, 1.0);

    // High-frequency organic perimeter shimmer via periodic angular hash noise
    float shimmer = (valueNoise(cos(angle) * 6.0 + sin(angle) * 6.0 + t * 6.5) - 0.5) * (0.28 * u_high);
    float energyGain = 0.35 + 0.65 * clamp(beatBoost * 0.7 + u_mid * 0.45, 0.0, 1.0);
    modePulse = clamp(0.08 + lobes * energyGain * 1.15 + shimmer, 0.06, 1.25);
  } else if (u_mode == 4) {
    float orbit = pow(0.5 + 0.5 * cos(angle - t * 2.2), 2.2);
    float secondaryOrbit = pow(0.5 + 0.5 * cos(angle - t * 2.2 + 3.14159), 3.0) * 0.45;
    modePulse = 0.25 + 0.75 * max(orbit, secondaryOrbit);
  }

  // Soft-knee tone-mapping prevents bright edge clipping when u_glow is high
  float raw = (coreRim * 0.88 + softBloom * (0.28 + u_glow * 0.36)) * modePulse * edgeMask;
  float toneMapped = 1.0 - exp(-raw * 1.35);
  float intensity = clamp(toneMapped * u_opacity * u_monGain, 0.0, 1.0);

  vec3 finalRgb = mix(col, min(col * 1.22 + 0.12, vec3(1.0)), coreRim * 0.32);
  float dither = (interleavedGradientNoise(gl_FragCoord.xy) - 0.5) / 255.0;
  vec3 dithered = clamp(finalRgb * intensity + dither * step(0.002, intensity), 0.0, 1.0);
  outColor = vec4(dithered, intensity);
}
`;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return [1, 1, 1];
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 1,
    Number.isFinite(g) ? g : 1,
    Number.isFinite(b) ? b : 1,
  ];
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to create shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
}

export function OverlayView() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const mediaRef = useRef<MediaInfo>(DEFAULT_MEDIA);
  const targetAudioRef = useRef<AudioBeat>({ energy: 0, bass: 0, mid: 0, high: 0, pulse: 0 });
  const smoothBeatRef = useRef(0);
  const smoothBassRef = useRef(0);
  const smoothMidRef = useRef(0);
  const smoothHighRef = useRef(0);
  const midPhaseRef = useRef(0);
  const fullscreenPausedRef = useRef(false);
  const smoothPrimaryRef = useRef<[number, number, number]>([0.96, 0.88, 0.72]);
  const smoothSecondaryRef = useRef<[number, number, number]>([0.85, 0.51, 0.33]);
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let unlistenSettings: (() => void) | undefined;
    let unlistenMedia: (() => void) | undefined;
    let unlistenBeat: (() => void) | undefined;
    let unlistenFs: (() => void) | undefined;

    invoke("overlay_ready").catch(() => {});

    invoke<AppSettings>("get_settings")
      .then((s) => {
        settingsRef.current = s;
        wakeRef.current?.();
      })
      .catch(() => {});

    invoke<MediaInfo>("get_media_info")
      .then((m) => {
        mediaRef.current = m;
        wakeRef.current?.();
      })
      .catch(() => {});

    listen<AppSettings>("settings-updated", (event) => {
      settingsRef.current = event.payload;
      wakeRef.current?.();
    }).then((fn) => {
      unlistenSettings = fn;
    });

    listen<MediaInfo>("media-updated", (event) => {
      mediaRef.current = event.payload;
      wakeRef.current?.();
    }).then((fn) => {
      unlistenMedia = fn;
    });

    listen<AudioBeat>("audio-beat", (event) => {
      targetAudioRef.current = event.payload;
      wakeRef.current?.();
    }).then((fn) => {
      unlistenBeat = fn;
    });

    listen<boolean>("fullscreen-paused", (event) => {
      fullscreenPausedRef.current = event.payload;
      wakeRef.current?.();
    }).then((fn) => {
      unlistenFs = fn;
    });

    return () => {
      unlistenSettings?.();
      unlistenMedia?.();
      unlistenBeat?.();
      unlistenFs?.();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: "low-power",
    });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) return;

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );

    const posLoc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uniforms = {
      resolution: gl.getUniformLocation(program, "u_resolution"),
      time: gl.getUniformLocation(program, "u_time"),
      enabled: gl.getUniformLocation(program, "u_enabled"),
      mode: gl.getUniformLocation(program, "u_mode"),
      gradientType: gl.getUniformLocation(program, "u_gradientType"),
      primary: gl.getUniformLocation(program, "u_primary"),
      secondary: gl.getUniformLocation(program, "u_secondary"),
      thickness: gl.getUniformLocation(program, "u_thickness"),
      glow: gl.getUniformLocation(program, "u_glow"),
      opacity: gl.getUniformLocation(program, "u_opacity"),
      speed: gl.getUniformLocation(program, "u_speed"),
      cornerRadius: gl.getUniformLocation(program, "u_cornerRadius"),
      beat: gl.getUniformLocation(program, "u_beat"),
      bass: gl.getUniformLocation(program, "u_bass"),
      mid: gl.getUniformLocation(program, "u_mid"),
      high: gl.getUniformLocation(program, "u_high"),
      midPhase: gl.getUniformLocation(program, "u_midPhase"),
      edges: gl.getUniformLocation(program, "u_edges"),
      monGain: gl.getUniformLocation(program, "u_monGain"),
    };
    const monId = new URLSearchParams(window.location.search).get("mon") ?? "";

    let rafId = 0;
    const start = performance.now();
    let lastTime = start;

    const scheduleFrame = () => {
      if (rafId === 0) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(render);
      }
    };

    wakeRef.current = scheduleFrame;

    const resize = () => {
      const scale = 0.5;
      const w = Math.max(1, Math.floor(window.innerWidth * scale));
      const h = Math.max(1, Math.floor(window.innerHeight * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      scheduleFrame();
    };

    const render = (now: number) => {
      rafId = 0;
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const s = settingsRef.current;
      const m = mediaRef.current;
      const scale = 0.5;
      // Multi-monitor phase lock using shared wall-clock epoch
      const elapsed = ((performance.timeOrigin + now) % 3600000) / 1000;

      const isActive = s.enabled && !fullscreenPausedRef.current;

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      if (!isActive) {
        return;
      }

      const useAlbum = s.autoAlbumColors && m.hasSession;
      const [tr1, tg1, tb1] = hexToRgb(useAlbum ? m.primaryColor : s.primaryColor);
      const [tr2, tg2, tb2] = hexToRgb(useAlbum ? m.secondaryColor : s.secondaryColor);

      const colorAlpha = 1 - Math.exp(-4.5 * dt);
      const cp = smoothPrimaryRef.current;
      const cs = smoothSecondaryRef.current;
      cp[0] += (tr1 - cp[0]) * colorAlpha;
      cp[1] += (tg1 - cp[1]) * colorAlpha;
      cp[2] += (tb1 - cp[2]) * colorAlpha;
      cs[0] += (tr2 - cs[0]) * colorAlpha;
      cs[1] += (tg2 - cs[1]) * colorAlpha;
      cs[2] += (tb2 - cs[2]) * colorAlpha;

      const colorSettled =
        Math.abs(tr1 - cp[0]) +
          Math.abs(tg1 - cp[1]) +
          Math.abs(tb1 - cp[2]) +
          Math.abs(tr2 - cs[0]) +
          Math.abs(tg2 - cs[1]) +
          Math.abs(tb2 - cs[2]) <
        0.004;

      const modeInt =
        s.mode === "musicSync"
          ? 3
          : s.mode === "cyclic"
          ? 4
          : s.mode === "ambient"
          ? 0
          : s.mode === "breathe"
          ? 1
          : 2;
      const gradInt = s.gradientType === "twoColor" ? 0 : 1;

      const audio = s.mode === "musicSync" ? targetAudioRef.current : { energy: 0, bass: 0, mid: 0, high: 0, pulse: 0 };
      const kBeat = audio.pulse > smoothBeatRef.current ? 28.0 : 8.5;
      const kBass = audio.bass > smoothBassRef.current ? 26.0 : 9.0;
      const kMid = audio.mid > smoothMidRef.current ? 20.0 : 7.0;
      const kHigh = audio.high > smoothHighRef.current ? 24.0 : 10.0;

      smoothBeatRef.current += (audio.pulse - smoothBeatRef.current) * (1 - Math.exp(-kBeat * dt));
      smoothBassRef.current += (audio.bass - smoothBassRef.current) * (1 - Math.exp(-kBass * dt));
      smoothMidRef.current += (audio.mid - smoothMidRef.current) * (1 - Math.exp(-kMid * dt));
      smoothHighRef.current += (audio.high - smoothHighRef.current) * (1 - Math.exp(-kHigh * dt));
      midPhaseRef.current += dt * s.speed * (0.85 + smoothMidRef.current * 2.2);

      gl.uniform2f(uniforms.resolution, canvas.width, canvas.height);
      gl.uniform1f(uniforms.time, elapsed);
      gl.uniform1f(uniforms.enabled, 1.0);
      gl.uniform1i(uniforms.mode, modeInt);
      gl.uniform1i(uniforms.gradientType, gradInt);
      gl.uniform3f(uniforms.primary, cp[0], cp[1], cp[2]);
      gl.uniform3f(uniforms.secondary, cs[0], cs[1], cs[2]);
      gl.uniform1f(uniforms.thickness, s.thickness * scale);
      gl.uniform1f(uniforms.glow, s.glow);
      gl.uniform1f(uniforms.opacity, s.opacity);
      gl.uniform1f(uniforms.speed, s.speed);
      gl.uniform1f(uniforms.cornerRadius, s.cornerRadius * scale);
      gl.uniform1f(uniforms.beat, smoothBeatRef.current);
      gl.uniform1f(uniforms.bass, smoothBassRef.current);
      gl.uniform1f(uniforms.mid, smoothMidRef.current);
      gl.uniform1f(uniforms.high, smoothHighRef.current);
      gl.uniform1f(uniforms.midPhase, midPhaseRef.current);
      const ed = s.edges ?? { top: true, right: true, bottom: true, left: true };
      gl.uniform4f(
        uniforms.edges,
        ed.top ? 1.0 : 0.0,
        ed.right ? 1.0 : 0.0,
        ed.bottom ? 1.0 : 0.0,
        ed.left ? 1.0 : 0.0
      );
      const gain = monId && s.monitorMultipliers?.[monId] !== undefined ? s.monitorMultipliers[monId] : 1.0;
      gl.uniform1f(uniforms.monGain, gain);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      const shouldKeepAnimating = s.mode !== "static" || !colorSettled;
      if (shouldKeepAnimating) {
        rafId = requestAnimationFrame(render);
      }
    };

    resize();
    window.addEventListener("resize", resize);
    scheduleFrame();

    return () => {
      wakeRef.current = null;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, []);

  return <canvas ref={canvasRef} className="overlay-canvas" />;
}
