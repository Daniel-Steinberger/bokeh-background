void main() {
    // bokeh.frag erwartet uv mit (0,0) oben-links — GL liefert (0,0) unten-links.
    vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
    vec2 fc = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
    mainImage(fragColor, fc, u_resolution, uv);
}
