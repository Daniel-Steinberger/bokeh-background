use glow::HasContext;
use gtk4::prelude::*;
use gtk4::glib;
use std::cell::RefCell;
use std::rc::Rc;
use std::time::Instant;

const APP_ID: &str = "org.dst.BokehRender";

const VERTEX_SRC: &str = include_str!("../shaders/vertex.glsl");
const FRAGMENT_PRELUDE: &str = include_str!("../shaders/fragment_prelude.glsl");
const FRAGMENT_MAIN: &str = include_str!("../shaders/fragment_main.glsl");
const BLIT_FRAGMENT_SRC: &str = include_str!("../shaders/blit_fragment.glsl");
const BOKEH_BODY: &str = include_str!("../shaders/bokeh.frag");

// Faktor, mit dem die FBO kleiner gerendert wird als das Fenster.
// 2 → ein Viertel der Pixel-Arbeit; weiche Bokeh-Discs überleben das
// bilineare Upscaling ohne sichtbaren Qualitätsverlust.
const FBO_SCALE_DIV: i32 = 2;

fn build_fragment_source() -> String {
    format!("{FRAGMENT_PRELUDE}\n{BOKEH_BODY}\n{FRAGMENT_MAIN}")
}

struct RenderState {
    gl: glow::Context,
    program: glow::Program,
    blit_program: glow::Program,
    vao: glow::VertexArray,
    u_time: Option<glow::UniformLocation>,
    u_resolution: Option<glow::UniformLocation>,
    u_clouds: Option<glow::UniformLocation>,
    u_highlights: Option<glow::UniformLocation>,
    u_particles: Option<glow::UniformLocation>,
    u_sparkles: Option<glow::UniformLocation>,
    blit_u_tex: Option<glow::UniformLocation>,
    fbo: glow::Framebuffer,
    fbo_tex: glow::Texture,
    fbo_size: RefCell<(i32, i32)>,
    start: Instant,
    frames: RefCell<(u32, Instant)>,
}

fn main() -> glib::ExitCode {
    let app = gtk4::Application::builder().application_id(APP_ID).build();
    app.connect_activate(build_ui);
    app.run()
}

fn build_ui(app: &gtk4::Application) {
    let window = gtk4::ApplicationWindow::builder()
        .application(app)
        .title("Bokeh Preview (Rust GL)")
        .default_width(1280)
        .default_height(720)
        .build();

    let gl_area = gtk4::GLArea::builder()
        .has_depth_buffer(false)
        .has_stencil_buffer(false)
        .build();

    let state: Rc<RefCell<Option<RenderState>>> = Rc::new(RefCell::new(None));

    let state_realize = state.clone();
    gl_area.connect_realize(move |area| {
        area.make_current();
        if let Some(err) = area.error() {
            eprintln!("GLArea error: {err}");
            return;
        }

        let lib = unsafe {
            libloading::os::unix::Library::new("libepoxy.so.0")
                .or_else(|_| libloading::os::unix::Library::new("libepoxy.so"))
                .expect("failed to load libepoxy")
        };
        epoxy::load_with(|name| {
            let cname = std::ffi::CString::new(name).unwrap();
            unsafe {
                lib.get::<unsafe extern "C" fn()>(cname.as_bytes())
                    .map(|sym| *sym as *const std::ffi::c_void)
                    .unwrap_or(std::ptr::null())
            }
        });

        let gl = unsafe { glow::Context::from_loader_function(|s| epoxy::get_proc_addr(s)) };

        match unsafe { setup_gl(gl) } {
            Ok(s) => *state_realize.borrow_mut() = Some(s),
            Err(e) => eprintln!("GL setup failed: {e}"),
        }
    });

    let state_render = state.clone();
    gl_area.connect_render(move |area, _ctx| {
        let s = state_render.borrow();
        let Some(s) = s.as_ref() else { return glib::Propagation::Stop };
        let scale = area.scale_factor();
        let w = area.width() * scale;
        let h = area.height() * scale;

        // Logische "Pixel-Auflösung", die der Shader für seine Berechnungen
        // verwendet. Wir rendern intern auf 1/FBO_SCALE_DIV.
        let fw = (w / FBO_SCALE_DIV).max(2);
        let fh = (h / FBO_SCALE_DIV).max(2);

        unsafe {
            // GTKs gebundenes Default-FBO merken — wir kehren am Ende zurück.
            let default_fbo = s.gl.get_parameter_i32(glow::DRAW_FRAMEBUFFER_BINDING) as u32;

            // Bei Größenänderung Textur neu allokieren.
            {
                let mut cur = s.fbo_size.borrow_mut();
                if cur.0 != fw || cur.1 != fh {
                    s.gl.bind_texture(glow::TEXTURE_2D, Some(s.fbo_tex));
                    s.gl.tex_image_2d(
                        glow::TEXTURE_2D, 0, glow::RGBA8 as i32,
                        fw, fh, 0, glow::RGBA, glow::UNSIGNED_BYTE, None);
                    *cur = (fw, fh);
                }
            }

            // ---- Pass 1: Bokeh-Shader in die Low-Res-FBO ----
            s.gl.bind_framebuffer(glow::FRAMEBUFFER, Some(s.fbo));
            s.gl.viewport(0, 0, fw, fh);
            s.gl.clear_color(0.0, 0.0, 0.0, 1.0);
            s.gl.clear(glow::COLOR_BUFFER_BIT);
            s.gl.use_program(Some(s.program));
            s.gl.bind_vertex_array(Some(s.vao));

            let t = s.start.elapsed().as_secs_f32() % 3600.0;
            s.gl.uniform_1_f32(s.u_time.as_ref(), t);
            s.gl.uniform_2_f32(s.u_resolution.as_ref(), fw as f32, fh as f32);

            // Dichten skalieren immer mit der Fenster-Fläche (nicht FBO-Fläche),
            // damit Partikelgröße in Bildschirmpixeln stabil bleibt.
            let area_px = (w * h) as f32;
            let clouds = (area_px * 0.00006).round().clamp(12.0, 64.0);
            let highlights = (area_px * 0.0000010).round().clamp(2.0, 16.0);
            let particles = (area_px * 0.00055).round().clamp(300.0, 1200.0);
            let sparkles = (area_px * 0.00035).round().clamp(200.0, 800.0);
            s.gl.uniform_1_f32(s.u_clouds.as_ref(), clouds);
            s.gl.uniform_1_f32(s.u_highlights.as_ref(), highlights);
            s.gl.uniform_1_f32(s.u_particles.as_ref(), particles);
            s.gl.uniform_1_f32(s.u_sparkles.as_ref(), sparkles);

            s.gl.draw_arrays(glow::TRIANGLES, 0, 3);

            // ---- Pass 2: FBO-Textur ins Default-FBO (von GTK) blitten ----
            let prev = std::num::NonZeroU32::new(default_fbo).map(glow::NativeFramebuffer);
            s.gl.bind_framebuffer(glow::FRAMEBUFFER, prev);
            s.gl.viewport(0, 0, w, h);
            s.gl.use_program(Some(s.blit_program));
            s.gl.active_texture(glow::TEXTURE0);
            s.gl.bind_texture(glow::TEXTURE_2D, Some(s.fbo_tex));
            s.gl.uniform_1_i32(s.blit_u_tex.as_ref(), 0);
            s.gl.draw_arrays(glow::TRIANGLES, 0, 3);
        }

        // Optional: FPS-Log via Env-Var aktivierbar.
        if std::env::var_os("BOKEH_FPS").is_some() {
            let mut f = s.frames.borrow_mut();
            f.0 += 1;
            let now = Instant::now();
            if now.duration_since(f.1).as_secs() >= 2 {
                let secs = now.duration_since(f.1).as_secs_f32();
                eprintln!("fps={:.1}", f.0 as f32 / secs);
                f.0 = 0;
                f.1 = now;
            }
        }

        glib::Propagation::Stop
    });

    let area_weak = gl_area.downgrade();
    gl_area.add_tick_callback(move |_, _| {
        if let Some(a) = area_weak.upgrade() {
            a.queue_render();
            glib::ControlFlow::Continue
        } else {
            glib::ControlFlow::Break
        }
    });

    window.set_child(Some(&gl_area));
    window.present();
}

unsafe fn setup_gl(gl: glow::Context) -> Result<RenderState, String> {
    let program = compile_program(&gl, VERTEX_SRC, &build_fragment_source())?;
    let blit_program = compile_program(&gl, VERTEX_SRC, BLIT_FRAGMENT_SRC)?;
    let vao = gl.create_vertex_array().map_err(|e| e.to_string())?;

    // FBO + Color-Texture für Low-Res-Pass.
    let fbo_tex = gl.create_texture().map_err(|e| e.to_string())?;
    gl.bind_texture(glow::TEXTURE_2D, Some(fbo_tex));
    gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MIN_FILTER, glow::LINEAR as i32);
    gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_MAG_FILTER, glow::LINEAR as i32);
    gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_WRAP_S, glow::CLAMP_TO_EDGE as i32);
    gl.tex_parameter_i32(glow::TEXTURE_2D, glow::TEXTURE_WRAP_T, glow::CLAMP_TO_EDGE as i32);
    // Initialallokation (winzig, wird in render auf reale Größe gebracht).
    gl.tex_image_2d(
        glow::TEXTURE_2D, 0, glow::RGBA8 as i32,
        2, 2, 0, glow::RGBA, glow::UNSIGNED_BYTE, None);

    let fbo = gl.create_framebuffer().map_err(|e| e.to_string())?;
    gl.bind_framebuffer(glow::FRAMEBUFFER, Some(fbo));
    gl.framebuffer_texture_2d(
        glow::FRAMEBUFFER, glow::COLOR_ATTACHMENT0, glow::TEXTURE_2D, Some(fbo_tex), 0);
    gl.bind_framebuffer(glow::FRAMEBUFFER, None);

    let u_time = gl.get_uniform_location(program, "u_time");
    let u_resolution = gl.get_uniform_location(program, "u_resolution");
    let u_clouds = gl.get_uniform_location(program, "u_cloud_count");
    let u_highlights = gl.get_uniform_location(program, "u_highlight_count");
    let u_particles = gl.get_uniform_location(program, "u_particle_count");
    let u_sparkles = gl.get_uniform_location(program, "u_sparkle_count");
    let blit_u_tex = gl.get_uniform_location(blit_program, "u_tex");

    Ok(RenderState {
        gl,
        program,
        blit_program,
        vao,
        u_time,
        u_resolution,
        u_clouds,
        u_highlights,
        u_particles,
        u_sparkles,
        blit_u_tex,
        fbo,
        fbo_tex,
        fbo_size: RefCell::new((0, 0)),
        start: Instant::now(),
        frames: RefCell::new((0, Instant::now())),
    })
}

unsafe fn compile_program(
    gl: &glow::Context,
    vs_src: &str,
    fs_src: &str,
) -> Result<glow::Program, String> {
    let vs = compile_shader(gl, glow::VERTEX_SHADER, vs_src)?;
    let fs = compile_shader(gl, glow::FRAGMENT_SHADER, fs_src)?;
    let program = gl.create_program().map_err(|e| e.to_string())?;
    gl.attach_shader(program, vs);
    gl.attach_shader(program, fs);
    gl.link_program(program);
    if !gl.get_program_link_status(program) {
        return Err(format!("link: {}", gl.get_program_info_log(program)));
    }
    gl.delete_shader(vs);
    gl.delete_shader(fs);
    Ok(program)
}

unsafe fn compile_shader(
    gl: &glow::Context,
    kind: u32,
    src: &str,
) -> Result<glow::Shader, String> {
    let shader = gl.create_shader(kind).map_err(|e| e.to_string())?;
    gl.shader_source(shader, src);
    gl.compile_shader(shader);
    if !gl.get_shader_compile_status(shader) {
        let log = gl.get_shader_info_log(shader);
        let label = if kind == glow::VERTEX_SHADER { "vs" } else { "fs" };
        return Err(format!("{label}: {log}"));
    }
    Ok(shader)
}
