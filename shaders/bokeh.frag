// Bokeh-Hintergrund: vollständig prozeduraler Fragment-Shader.

uniform float u_time;
uniform float u_cloud_count;
uniform float u_highlight_count;
uniform float u_particle_count;
uniform float u_sparkle_count;

// ---------- Hash ----------
float hash11(float n) { return fract(sin(n * 127.1) * 43758.5453123); }
vec2  hash21(float n) { return fract(sin(vec2(n * 127.1, n * 311.7)) * 43758.5453); }
vec3  hash31(float n) { return fract(sin(vec3(n * 127.1, n * 311.7, n * 74.7)) * 43758.5453); }
vec4  hash41(float n) {
    return fract(sin(vec4(n * 127.1, n * 311.7, n * 74.7, n * 269.5)) * 43758.5453);
}

vec3 screenBlend(vec3 base, vec3 add) {
    return 1.0 - (1.0 - base) * (1.0 - clamp(add, 0.0, 1.0));
}

// ---------- Hintergrund: diagonaler Lichtgradient (hell oben-rechts → dunkel unten-links)
vec3 backgroundColor(vec2 uv) {
    // Diagonale: top-right ist hell, bottom-left dunkel.
    float lightDir = (uv.x + (1.0 - uv.y)) * 0.5; // 0 unten-links, 1 oben-rechts
    vec3 dark   = vec3(0.005, 0.015, 0.045);
    vec3 mid    = vec3(0.02, 0.06, 0.16);
    vec3 bright = vec3(0.10, 0.22, 0.42);
    return mix(dark, mix(mid, bright, smoothstep(0.55, 1.0, lightDir)),
               smoothstep(0.0, 0.7, lightDir));
}

// ---------- Wolken
void applyCloud(inout vec3 col, float idx, vec2 uv, float t) {
    vec4 a = hash41(idx * 1.731 + 17.0);
    vec4 b = hash41(idx * 3.997 + 91.0);

    vec2 center = a.xy;
    vec2 amp    = mix(vec2(0.08), vec2(0.22), a.zw);
    vec2 freq   = mix(vec2(0.015), vec2(0.05), b.xy);
    vec2 phase  = b.zw * 6.2831853;
    vec2 pos = center + vec2(sin(t * freq.x + phase.x),
                             cos(t * freq.y + phase.y)) * amp;

    float radius = mix(0.20, 0.55, hash11(idx * 5.13 + 3.0));

    float d = distance(uv, pos) / radius;
    float falloff = 1.0 - smoothstep(0.0, 1.0, d);
    if (falloff <= 0.0) return;

    float tint  = hash11(idx * 7.21 + 11.0) * 2.4 - 1.0;
    float alpha = mix(0.06, 0.18, hash11(idx * 9.07 + 23.0));

    if (tint < 0.0) {
        col *= 1.0 - falloff * alpha * -tint * 0.8;
    } else {
        float tn = min(1.0, tint);
        vec3 c = vec3(0.15 + 0.20 * tn, 0.30 + 0.35 * tn, 0.55 + 0.45 * tn);
        col = screenBlend(col, c * falloff * alpha);
    }
}

// ---------- Highlight (Lichteinfall oben rechts + zusätzliche)
void applyHighlight(inout vec3 col, float idx, vec2 uv, float t) {
    vec4 a = hash41(idx * 11.13 + 41.0);
    vec4 b = hash41(idx * 13.07 + 73.0);

    // Erstes Highlight ist FEST oben rechts (Referenzbild) — stabile Beleuchtung.
    vec2 base;
    float radius, intensity;
    if (idx < 0.5) {
        base = vec2(0.85, 0.10);
        radius = 0.65;
        intensity = 0.55;
    } else {
        base = vec2(a.z, mix(-0.1, 0.6, a.w));
        radius = mix(0.35, 0.75, b.z);
        intensity = mix(0.18, 0.40, b.w);
    }

    float lifetime = mix(25.0, 55.0, a.x);
    float age = mod(t + lifetime * a.y, lifetime);
    float lifeAlpha = sin(3.14159265 * age / lifetime);
    if (idx < 0.5) lifeAlpha = 1.0; // konstant
    if (lifeAlpha <= 0.001) return;

    vec2 vel = (b.xy - 0.5) * 0.002;
    vec2 pos = base + vel * age;

    float d = distance(uv, pos) / radius;
    float falloff = 1.0 - smoothstep(0.0, 1.0, d);
    if (falloff <= 0.0) return;

    vec3 tint = vec3(mix(0.45, 0.65, hash11(idx + 1.7)),
                     mix(0.65, 0.85, hash11(idx + 2.3)),
                     mix(0.95, 1.00, hash11(idx + 3.1)));

    col = screenBlend(col, tint * intensity * lifeAlpha * falloff);
}

// Periode in Sekunden, über die die Zeitvariable im Shader effektiv läuft.
// Pro Partikel verschoben, damit Wraps nicht synchron sichtbar werden.
// Bei 600 s bleibt Float32-Präzision << 1 px für alle Geschwindigkeiten.
const float TIME_PERIOD = 600.0;

// Wrap-Margin in Pixeln. Partikel-Positionen werden auf einer um diese
// Spanne nach außen erweiterten Box gewrappt, sodass Zentrum auch jenseits
// des Bildschirms liegen kann → Discs gleiten sanft ins Bild rein/raus,
// statt am Rand abzubrechen. Größer als der maximale Partikelradius (~160 px).
const float WRAP_MARGIN = 220.0;

// ---------- Bokeh-Partikel
// Größere, kantigere Discs mit ausgeprägtem Rand-Highlight.
// Helligkeit eines Partikels skaliert mit lokalem Lichtgradient.
void applyParticle(inout vec3 col, float idx, vec2 px, vec2 resolution, float t) {
    vec4 a = hash41(idx * 17.71 + 5.0);
    vec4 b = hash41(idx * 19.13 + 53.0);
    vec4 c = hash41(idx * 23.71 + 211.0);

    // Verschobene Größenverteilung: mehr große Bokeh-Discs.
    float sizeBias = a.x;
    float radius, sharpness;
    if (sizeBias < 0.30) {
        // Kleine scharfe Punkte
        radius    = mix(2.0, 6.0, hash11(idx * 23.0 + 1.0));
        sharpness = mix(0.85, 1.0, hash11(idx * 29.0 + 2.0));
    } else if (sizeBias < 0.70) {
        // Mittlere Bokeh
        radius    = mix(10.0, 35.0, hash11(idx * 31.0 + 3.0));
        sharpness = mix(0.55, 0.85, hash11(idx * 37.0 + 4.0));
    } else if (sizeBias < 0.93) {
        // Große Bokeh-Discs
        radius    = mix(35.0, 80.0, hash11(idx * 41.0 + 5.0));
        sharpness = mix(0.35, 0.65, hash11(idx * 43.0 + 6.0));
    } else {
        // Riesige verschwommene
        radius    = mix(80.0, 160.0, hash11(idx * 47.0 + 7.0));
        sharpness = mix(0.15, 0.40, hash11(idx * 53.0 + 8.0));
    }

    // Drift: per-particle Phasenverschiebung, sodass Wraps nicht synchron.
    // Wrap-Box ist Resolution + 2*WRAP_MARGIN → Zentren können off-screen sein.
    vec2 boxSize = resolution + 2.0 * WRAP_MARGIN;
    vec2 startPos = a.zw * boxSize - WRAP_MARGIN;
    vec2 vel      = (b.xy - 0.5) * vec2(14.0, 18.0);
    float effT = mod(t + idx * 73.123, TIME_PERIOD);
    vec2 pos = mod(startPos + WRAP_MARGIN + vel * effT, boxSize) - WRAP_MARGIN;

    float d = distance(px, pos);
    if (d > radius) return;

    // Fade-in/out um die Wrap-Grenze: 6 s am Anfang/Ende der Periode →
    // Partikel verschwindet sanft vor dem Teleport und kommt sanft zurück.
    float wrapFadeIn  = smoothstep(0.0, 6.0, effT);
    float wrapFadeOut = 1.0 - smoothstep(TIME_PERIOD - 6.0, TIME_PERIOD, effT);
    float wrapFade = wrapFadeIn * wrapFadeOut;

    // Lichtgradient: Partikel oben-rechts sind heller.
    vec2 uv = pos / resolution;
    float lightFactor = clamp((uv.x + (1.0 - uv.y)) * 0.5, 0.0, 1.0);
    lightFactor = mix(0.35, 1.4, lightFactor);

    float tint  = mix(0.7, 1.0, b.z);
    float baseAlpha = mix(0.30, 0.85, b.w) * lightFactor * wrapFade;
    baseAlpha *= (1.0 - 0.4 * (1.0 - sharpness));

    // Disc-Falloff: voll deckend bis ~plateau, dann weicher Übergang zur Kante.
    float plateau = 0.4 + 0.4 * sharpness; // 0.4 .. 0.8
    float norm = d / radius;
    float disc = 1.0 - smoothstep(plateau, 1.0, norm);

    // Subtiler Rim — nur bei scharfen Partikeln, deutlich dezenter als zuvor.
    float rim = 0.0;
    if (sharpness > 0.5) {
        float rimCenter = mix(0.78, 0.95, sharpness);
        float rimWidth = mix(0.06, 0.025, sharpness);
        rim = smoothstep(rimCenter - rimWidth, rimCenter, norm)
            * (1.0 - smoothstep(rimCenter, rimCenter + rimWidth, norm))
            * 0.45 * sharpness;
    }

    float intensity = disc * baseAlpha + rim * baseAlpha;
    if (intensity <= 0.001) return;

    // Leichte Farbvariation pro Partikel — manche kühler, manche wärmer-bläulich.
    vec3 partCol = mix(vec3(0.55, 0.75, 1.0),
                        vec3(0.70, 0.85, 1.0),
                        c.x) * tint;

    col = screenBlend(col, partCol * intensity);
}

// ---------- Sparkles (winzige, sehr helle Punkte)
void applySparkle(inout vec3 col, float idx, vec2 px, vec2 resolution, float t) {
    vec4 a = hash41(idx * 29.31 + 401.0);
    vec4 b = hash41(idx * 31.13 + 503.0);

    // Auch Sparkles bekommen den erweiterten Wrap-Bereich.
    vec2 sBoxSize = resolution + 20.0;
    vec2 startPos = a.xy * sBoxSize - 10.0;
    vec2 vel      = (b.xy - 0.5) * vec2(6.0, 10.0);
    float effT = mod(t + idx * 41.317, TIME_PERIOD);
    vec2 pos = mod(startPos + 10.0 + vel * effT, sBoxSize) - 10.0;

    float d = distance(px, pos);
    float radius = mix(0.8, 2.5, a.z);
    if (d > radius * 2.0) return;

    // Wrap-Fade analog zu Partikeln.
    float wrapFade = smoothstep(0.0, 6.0, effT)
                   * (1.0 - smoothstep(TIME_PERIOD - 6.0, TIME_PERIOD, effT));

    // Twinkling: pulst über Zeit
    float twinkle = 0.5 + 0.5 * sin(t * (1.5 + 4.0 * a.w) + b.z * 6.28);
    float falloff = exp(-(d * d) / (radius * radius * 0.5));
    float intensity = falloff * (0.7 + 0.6 * twinkle) * wrapFade;

    // Lichtgradient
    vec2 uv = pos / resolution;
    float lightFactor = clamp((uv.x + (1.0 - uv.y)) * 0.5, 0.0, 1.0);
    intensity *= mix(0.3, 1.5, lightFactor);

    col = screenBlend(col, vec3(0.85, 0.95, 1.0) * intensity);
}

// ---------- Entry Point (GSK)
void mainImage(out vec4 fragColor,
               in vec2 fragCoord,
               in vec2 resolution,
               in vec2 uv) {
    float t = u_time;

    vec3 col = backgroundColor(uv);

    int nC = int(u_cloud_count);
    for (int i = 0; i < 64; i++) {
        if (i >= nC) break;
        applyCloud(col, float(i), uv, t);
    }

    int nH = int(u_highlight_count);
    for (int i = 0; i < 16; i++) {
        if (i >= nH) break;
        applyHighlight(col, float(i), uv, t);
    }

    int nP = int(u_particle_count);
    for (int i = 0; i < 1200; i++) {
        if (i >= nP) break;
        applyParticle(col, float(i), fragCoord, resolution, t);
    }

    int nS = int(u_sparkle_count);
    for (int i = 0; i < 800; i++) {
        if (i >= nS) break;
        applySparkle(col, float(i), fragCoord, resolution, t);
    }

    fragColor = vec4(col, 1.0);
}
