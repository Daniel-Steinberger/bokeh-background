# bokeh-background

> **Experiment.** Nicht für produktive Nutzung gedacht. Entstanden als Versuch,
> ein animiertes Bokeh-Hintergrundbild als GPU-Shader zu rendern. Es gibt keine
> Garantie auf Stabilität, Performance oder Korrektheit.

Ein procedural animierter Bokeh-Partikel-Effekt, vollständig in einem
Fragment-Shader berechnet. Öffnet ein GTK4-Fenster mit einer `GLArea`, in der
der Effekt läuft. Es gibt (noch) keine Integration als echter Desktop-Hintergrund.

## Voraussetzungen

- Rust (stable, Edition 2021)
- GTK 4
- libepoxy
- GL-fähiger Treiber

Auf Ubuntu/Debian:

```sh
sudo apt install libgtk-4-dev libepoxy-dev
```

## Bauen und Starten

```sh
cargo run --release
```

FPS-Log einschalten:

```sh
BOKEH_FPS=1 cargo run --release
```

## Wie es funktioniert

- Ein einziger Fullscreen-Fragment-Shader (`shaders/bokeh.frag`) erzeugt alle
  Wolken, Highlights, Partikel und Sparkles deterministisch per Hash-Funktion
  aus ihrem Index. Pro Frame wird nur `u_time` aktualisiert — kein
  CPU-Geometrie-Management.
- Gerendert wird in eine Half-Resolution-FBO (`FBO_SCALE_DIV = 2` in
  `src/main.rs`), die anschließend bilinear hochskaliert ins Fenster geblittet
  wird. Spart ~75 % GPU-Arbeit ohne sichtbaren Qualitätsverlust für die weichen
  Bokeh-Discs.
- Wenn dir das immer noch zu langsam ist, kannst du `FBO_SCALE_DIV` höher
  setzen (3 oder 4) — der Effekt wird minimal weicher, aber spürbar billiger.

## Stell-Schrauben

In `shaders/bokeh.frag`:

- Partikel-/Wolken-/Sparkle-Dichten werden in `src/main.rs` aus der
  Fenster-Fläche berechnet.
- Größenverteilung, Farben, Lebenszeiten, Lichtgradient — alles im Shader
  direkt.

## Lizenz

MIT (siehe LICENSE).
