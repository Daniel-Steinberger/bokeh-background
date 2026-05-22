#version 300 es
// Fullscreen-Triangle ohne VBO: deckt das gesamte Clip-Space ab.
precision highp float;
out vec2 v_uv;
void main() {
    vec2 p = vec2((gl_VertexID & 1) * 4 - 1, (gl_VertexID & 2) * 2 - 1);
    v_uv = (p + 1.0) * 0.5;
    gl_Position = vec4(p, 0.0, 1.0);
}
