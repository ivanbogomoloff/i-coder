/**
 * Software GL draws every glyph on the CPU twice (WebGL on top of llvmpipe).
 * The canvas renderer is cheaper there. An empty string means the debug
 * extension is hidden but a context exists, so WebGL is still worth trying.
 */
const SOFTWARE_GL_RENDERER = /llvmpipe|softpipe|swrast|swiftshader|software/i;

export type GlRendererProbe = {
  getExtension(name: string): { UNMASKED_RENDERER_WEBGL: number } | null;
  getParameter(pname: number): unknown;
};

/** `null` when there is no GL context. `''` when the renderer name is hidden. */
export function glRendererName(gl: GlRendererProbe | null): string | null {
  if (!gl) return null;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  if (!ext) return '';
  const value = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
  return typeof value === 'string' ? value : '';
}

/** WebGL only when a real GPU is behind the context. */
export function prefersTerminalWebgl(renderer: string | null): boolean {
  if (renderer == null) return false;
  return !SOFTWARE_GL_RENDERER.test(renderer);
}
