import { describe, expect, it } from 'vitest';
import { glRendererName, prefersTerminalWebgl, type GlRendererProbe } from './xterm-renderer';

function probe(renderer: unknown, extension = true): GlRendererProbe {
  return {
    getExtension: () => (extension ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : null),
    getParameter: () => renderer,
  };
}

describe('terminal renderer choice', () => {
  it('skips WebGL when there is no context', () => {
    expect(prefersTerminalWebgl(null)).toBe(false);
    expect(glRendererName(null)).toBeNull();
  });

  it('uses the canvas renderer for software GL', () => {
    for (const name of [
      'llvmpipe (LLVM 15, 256 bits)',
      'softpipe',
      'swrast',
      'Google SwiftShader',
      'Apple Software Renderer',
    ]) {
      expect(prefersTerminalWebgl(name)).toBe(false);
    }
  });

  it('uses WebGL for a hardware renderer and when the name is hidden', () => {
    expect(prefersTerminalWebgl('ANGLE (Apple, Apple M2, OpenGL 4.1)')).toBe(true);
    expect(prefersTerminalWebgl('')).toBe(true);
    expect(glRendererName(probe('NVIDIA GeForce'))).toBe('NVIDIA GeForce');
    expect(glRendererName(probe(undefined, false))).toBe('');
    expect(glRendererName(probe(12))).toBe('');
  });

  it('keeps the DOM renderer on Linux even when WebKitGTK hides the GPU name', () => {
    expect(prefersTerminalWebgl(null, true)).toBe(false);
    expect(prefersTerminalWebgl('', true)).toBe(false);
    expect(prefersTerminalWebgl('Apple GPU', true)).toBe(false);
    expect(prefersTerminalWebgl('NVIDIA GeForce', true)).toBe(false);
    expect(prefersTerminalWebgl('llvmpipe (LLVM 15, 256 bits)', true)).toBe(false);
  });
});
