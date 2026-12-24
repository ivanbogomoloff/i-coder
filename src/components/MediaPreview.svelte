<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { t } from '../lib/i18n';
  import {
    ArrowUpRight,
    Check,
    Crop,
    Droplet,
    Eraser,
    Minus,
    Pipette,
    Plus,
    Square,
    SquareDashed,
    Trash2,
    Type,
    Undo,
  } from 'lucide-svelte';
  import { getWorkspace } from '../lib/fs/store';
  import { getPasteMedia, isPasteTab, setPasteMedia } from '../lib/fs/paste-tab';
  import { mimeForPath, type MediaViewerKind } from '../lib/fs/preview';
  import { mediaPlaybackSrc, mediaPlaybackUrl } from '../lib/fs/media-url';
  import {
    applyColorToAlpha,
    applyGrayscale,
    canvasToBytes,
    fillSolidRect,
    getImageEdit,
    normalizeRect,
    parseHexColor,
    rgbToHex,
    setImageEdit,
    strokeArrow,
    strokeRectOutline,
    type Rgb,
  } from '../lib/fs/image-edit';

  type Tool = 'pan' | 'arrow' | 'rect' | 'solid' | 'select' | 'text' | 'eraser' | 'eyedropper';

  type TextBox = {
    x: number;
    y: number;
    text: string;
  };

  type Selection = { x0: number; y0: number; x1: number; y1: number };

  let {
    path,
    epoch,
    kind,
  }: {
    path: string;
    epoch: number;
    kind: MediaViewerKind;
  } = $props();

  let url = $state<string | null>(null);
  let error = $state<string | null>(null);
  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let textInputEl = $state<HTMLTextAreaElement | null>(null);
  let tool = $state<Tool>('pan');
  let color = $state('#e11d48');
  let zoom = $state(1);
  let fontSize = $state(28);
  let strokeWidth = $state(3);
  let dragging = $state(false);
  let dragStart = $state<{ x: number; y: number } | null>(null);
  let overlay = $state<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  let selection = $state<Selection | null>(null);
  let textBox = $state<TextBox | null>(null);
  let textDragging = $state(false);
  let textDragOffset = $state<{ x: number; y: number } | null>(null);
  let canvasW = $state(0);
  let canvasH = $state(0);

  const name = $derived(path.split('/').pop() ?? path);
  const isImage = $derived(kind === 'image');
  const zoomLabel = $derived(`${Math.round(zoom * 100)}%`);
  const ZOOM_MIN = 0.25;
  const ZOOM_MAX = 8;
  const MAX_UNDO = 20;

  let undoStack: ImageData[] = [];
  let undoLen = $state(0);
  let naturalMime = 'image/png';
  /** Last path+epoch+kind that finished painting. Same key must not reload the bitmap. */
  let loadedKey = '';
  let inflightKey = '';
  let loadGen = 0;
  let liveBlobUrl: string | null = null;

  function adoptBlobUrl(next: string | null) {
    if (liveBlobUrl && liveBlobUrl !== next) URL.revokeObjectURL(liveBlobUrl);
    liveBlobUrl = next;
  }

  onDestroy(() => {
    adoptBlobUrl(null);
  });

  $effect(() => {
    const currentPath = path;
    const currentEpoch = epoch;
    const currentKind = kind;
    const key = `${currentPath}\0${currentEpoch}\0${currentKind}`;
    if (key === loadedKey || key === inflightKey) return;
    const pathChanged = loadedKey.split('\0')[0] !== currentPath;
    inflightKey = key;
    const gen = ++loadGen;
    if (pathChanged) {
      untrack(() => {
        zoom = 1;
        tool = 'pan';
        textBox = null;
        overlay = null;
        selection = null;
        dragging = false;
        dragStart = null;
        undoStack = [];
        undoLen = 0;
        error = null;
      });
    } else {
      untrack(() => {
        error = null;
      });
    }

    let pendingBlob: string | null = null;
    void (async () => {
      try {
        if (currentKind === 'image') {
          let bytes: Uint8Array;
          let mime = mimeForPath(currentPath);
          const edited = getImageEdit(currentPath);
          if (edited) {
            bytes = edited.bytes;
            mime = edited.mime || mime;
          } else if (isPasteTab(currentPath)) {
            const media = getPasteMedia(currentPath);
            if (!media) throw new Error($t('editor.media.pasteMissing'));
            bytes = media.bytes;
            mime = media.mime || mime;
          } else {
            const fs = getWorkspace();
            if (!fs?.readBytes) {
              throw new Error($t('editor.preview.unsupportedFs'));
            }
            bytes = await fs.readBytes(currentPath);
          }
          if (gen !== loadGen) return;
          naturalMime = mime;
          await drawImageBytes(bytes, mime);
          if (gen !== loadGen) return;
          loadedKey = key;
          inflightKey = '';
          return;
        }
        const playback = await mediaPlaybackUrl(getWorkspace(), currentPath);
        if (gen !== loadGen) {
          if (playback.revoke) URL.revokeObjectURL(playback.url);
          return;
        }
        if (playback.revoke) pendingBlob = playback.url;
        url = mediaPlaybackSrc(playback, currentEpoch);
        adoptBlobUrl(pendingBlob);
        pendingBlob = null;
        loadedKey = key;
        inflightKey = '';
      } catch (e) {
        if (gen !== loadGen) return;
        inflightKey = '';
        error = e instanceof Error ? e.message : $t('editor.media.openFailed');
      }
    })();

    return () => {
      if (pendingBlob) URL.revokeObjectURL(pendingBlob);
    };
  });

  let textFocusGen = 0;

  $effect(() => {
    const gen = textFocusGen;
    const el = textInputEl;
    if (!gen || !el) return;
    el.focus();
  });

  async function drawImageBytes(bytes: Uint8Array, mime: string) {
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    const blobUrl = URL.createObjectURL(new Blob([copy], { type: mime }));
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error($t('editor.media.decodeFailed')));
        img.src = blobUrl;
      });
      await tick();
      const canvas = untrack(() => canvasEl);
      if (!canvas) throw new Error($t('editor.media.canvas'));
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error($t('editor.media.canvas'));
      ctx.drawImage(img, 0, 0);
      canvasW = canvas.width;
      canvasH = canvas.height;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  function ctx2d(): CanvasRenderingContext2D | null {
    return canvasEl?.getContext('2d') ?? null;
  }

  function pushUndo() {
    const ctx = ctx2d();
    const canvas = canvasEl;
    if (!ctx || !canvas) return;
    const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
    undoStack.push(snap);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    undoLen = undoStack.length;
  }

  async function markDirty() {
    const canvas = canvasEl;
    if (!canvas) return;
    const mime = naturalMime.startsWith('image/') ? naturalMime : 'image/png';
    const bytes = await canvasToBytes(canvas, mime);
    if (isPasteTab(path)) {
      setPasteMedia(path, { bytes, mime });
    } else {
      setImageEdit(path, { bytes, mime });
    }
  }

  function undo() {
    const canvas = canvasEl;
    const snap = undoStack.pop();
    undoLen = undoStack.length;
    if (!canvas || !snap) return;
    if (canvas.width !== snap.width || canvas.height !== snap.height) {
      canvas.width = snap.width;
      canvas.height = snap.height;
      canvasW = snap.width;
      canvasH = snap.height;
    }
    const ctx = ctx2d();
    if (!ctx) return;
    ctx.putImageData(snap, 0, 0);
    selection = null;
    void markDirty();
  }

  function nudgeZoom(dir: 1 | -1) {
    const pct = Math.round(zoom * 100) + dir * 10;
    zoom = Math.min(ZOOM_MAX * 100, Math.max(ZOOM_MIN * 100, pct)) / 100;
  }

  function canvasPoint(event: PointerEvent): { x: number; y: number } | null {
    const canvas = canvasEl;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function onPointerDown(event: PointerEvent) {
    if (!isImage || !canvasEl) return;
    if (textBox) return;
    const pt = canvasPoint(event);
    if (!pt) return;

    if (tool === 'eyedropper') {
      const ctx = ctx2d();
      if (!ctx) return;
      const sample = ctx.getImageData(Math.floor(pt.x), Math.floor(pt.y), 1, 1).data;
      color = rgbToHex({ r: sample[0]!, g: sample[1]!, b: sample[2]! });
      return;
    }

    if (tool === 'text') {
      const size = Math.max(12, Math.min(200, fontSize));
      fontSize = size;
      textBox = { x: pt.x, y: pt.y, text: '' };
      textFocusGen += 1;
      return;
    }

    if (tool === 'arrow' || tool === 'rect' || tool === 'solid' || tool === 'select' || tool === 'eraser') {
      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      try {
        canvasEl.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events and some browsers reject capture; bubbling still delivers moves.
      }
      dragStart = pt;
      if (tool === 'select') selection = null;
      overlay = tool === 'eraser' ? null : { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      if (tool === 'eraser') {
        pushUndo();
        eraseAt(pt.x, pt.y);
      }
    }
  }

  function clampedStroke(): number {
    return Math.max(1, Math.min(64, Math.round(Number(strokeWidth)) || 3));
  }

  /** Ghost geometry for the arrow tool (shaft + head), matching strokeArrow. */
  function arrowGhost(o: { x0: number; y0: number; x1: number; y1: number }, lw: number) {
    const dx = o.x1 - o.x0;
    const dy = o.y1 - o.y0;
    const len = Math.hypot(dx, dy) || 1;
    const headLen = Math.min(len * 0.4, Math.max(lw * 3.2, 12));
    const headHalf = Math.max(lw * 1.7, headLen * 0.4);
    const ux = dx / len;
    const uy = dy / len;
    const bx = o.x1 - ux * headLen;
    const by = o.y1 - uy * headLen;
    const px = -uy;
    const py = ux;
    return {
      x0: o.x0,
      y0: o.y0,
      x1: bx + ux * lw * 0.35,
      y1: by + uy * lw * 0.35,
      tip: `${o.x1},${o.y1}`,
      left: `${bx + px * headHalf},${by + py * headHalf}`,
      right: `${bx - px * headHalf},${by - py * headHalf}`,
    };
  }

  function eraseAt(x: number, y: number) {
    const ctx = ctx2d();
    if (!ctx) return;
    const radius = clampedStroke();
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function onPointerMove(event: PointerEvent) {
    if (textDragging && textBox && textDragOffset) {
      const pt = canvasPoint(event);
      if (!pt) return;
      textBox = {
        ...textBox,
        x: pt.x - textDragOffset.x,
        y: pt.y - textDragOffset.y,
      };
      return;
    }
    if (!dragging || !dragStart) return;
    const pt = canvasPoint(event);
    if (!pt) return;
    if (tool === 'eraser') {
      eraseAt(pt.x, pt.y);
      return;
    }
    overlay = { x0: dragStart.x, y0: dragStart.y, x1: pt.x, y1: pt.y };
  }

  function onPointerUp(event: PointerEvent) {
    if (textDragging) {
      textDragging = false;
      textDragOffset = null;
      return;
    }
    if (!dragging || !dragStart) return;
    const pt = canvasPoint(event) ?? dragStart;
    dragging = false;
    const start = dragStart;
    dragStart = null;
    overlay = null;

    if (tool === 'eraser') {
      void markDirty();
      return;
    }

    if (tool === 'select') {
      selection = { x0: start.x, y0: start.y, x1: pt.x, y1: pt.y };
      return;
    }

    if (tool === 'arrow' || tool === 'rect' || tool === 'solid') {
      pushUndo();
      const ctx = ctx2d();
      if (!ctx) return;
      const lw = clampedStroke();
      strokeWidth = lw;
      if (tool === 'arrow') strokeArrow(ctx, start.x, start.y, pt.x, pt.y, color, lw);
      else if (tool === 'rect') strokeRectOutline(ctx, start.x, start.y, pt.x, pt.y, color, lw);
      else fillSolidRect(ctx, start.x, start.y, pt.x, pt.y, color);
      void markDirty();
    }
  }

  function selectionBounds(): { x: number; y: number; w: number; h: number } | null {
    const sel = selection;
    const canvas = canvasEl;
    if (!sel || !canvas) return null;
    return normalizeRect(sel.x0, sel.y0, sel.x1, sel.y1, canvas.width, canvas.height);
  }

  function onCropSelection() {
    const bounds = selectionBounds();
    const canvas = canvasEl;
    const ctx = ctx2d();
    if (!bounds || !canvas || !ctx) return;
    pushUndo();
    const cropped = ctx.getImageData(bounds.x, bounds.y, bounds.w, bounds.h);
    canvas.width = bounds.w;
    canvas.height = bounds.h;
    canvasW = bounds.w;
    canvasH = bounds.h;
    const next = ctx2d();
    if (!next) return;
    next.putImageData(cropped, 0, 0);
    selection = null;
    overlay = null;
    void markDirty();
  }

  function onDeleteSelection() {
    const bounds = selectionBounds();
    const ctx = ctx2d();
    if (!bounds || !ctx) return;
    pushUndo();
    ctx.clearRect(bounds.x, bounds.y, bounds.w, bounds.h);
    selection = null;
    overlay = null;
    void markDirty();
  }

  function setTool(next: Tool) {
    tool = tool === next ? 'pan' : next;
    if (tool !== 'select') selection = null;
  }

  function onTextHandleDown(event: PointerEvent) {
    if (!textBox) return;
    event.preventDefault();
    event.stopPropagation();
    const pt = canvasPoint(event);
    if (!pt) return;
    textDragging = true;
    textDragOffset = { x: pt.x - textBox.x, y: pt.y - textBox.y };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function commitTextBox() {
    const box = textBox;
    if (!box) return;
    const text = box.text.trim();
    textBox = null;
    if (!text) return;
    pushUndo();
    const ctx = ctx2d();
    if (!ctx) return;
    const size = Math.max(12, Math.min(200, fontSize));
    ctx.save();
    ctx.fillStyle = color;
    ctx.font = `bold ${size}px system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    const lines = text.split('\n');
    let y = box.y;
    for (const line of lines) {
      ctx.fillText(line, box.x, y);
      y += size * 1.25;
    }
    ctx.restore();
    void markDirty();
  }

  function cancelTextBox() {
    textBox = null;
  }

  function onTextKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelTextBox();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      commitTextBox();
    }
  }

  function onGrayscale() {
    const ctx = ctx2d();
    const canvas = canvasEl;
    if (!ctx || !canvas) return;
    pushUndo();
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    ctx.putImageData(applyGrayscale(data), 0, 0);
    void markDirty();
  }

  function onColorToAlpha() {
    const ctx = ctx2d();
    const canvas = canvasEl;
    if (!ctx || !canvas) return;
    pushUndo();
    const rgb: Rgb = parseHexColor(color);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    ctx.putImageData(applyColorToAlpha(data, rgb), 0, 0);
    void markDirty();
  }

  function toolTitle(tool: Tool): string {
    switch (tool) {
      case 'arrow':
        return $t('editor.media.arrow');
      case 'rect':
        return $t('editor.media.outline');
      case 'solid':
        return $t('editor.media.fill');
      case 'select':
        return $t('editor.media.select');
      case 'text':
        return $t('editor.media.text');
      case 'eraser':
        return $t('editor.media.eraser');
      case 'eyedropper':
        return $t('editor.media.eyedropper');
      default:
        return $t('editor.media.pan');
    }
  }

  /** CSS px for the overlay textarea; parent `.img-scale` applies zoom. */
  function displayFontPx(size: number): number {
    if (!canvasEl || canvasEl.width <= 0) return size;
    return (size / canvasEl.width) * canvasEl.offsetWidth;
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="media"
  class:fill={kind === 'pdf'}
  class:image={isImage}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={onPointerUp}
>
  {#if isImage && !error}
    <div class="img-toolbar" role="toolbar" aria-label={$t('editor.media.tools')}>
      <button
        class="tb"
        type="button"
        title={$t('editor.zoomOut')}
        aria-label={$t('editor.zoomOut')}
        disabled={zoom <= ZOOM_MIN}
        onclick={() => nudgeZoom(-1)}
      >
        <Minus size={14} />
      </button>
      <button
        class="tb zoom-label"
        type="button"
        title={$t('editor.zoomReset')}
        aria-label={$t('editor.zoomReset')}
        onclick={() => (zoom = 1)}
      >
        {zoomLabel}
      </button>
      <button
        class="tb"
        type="button"
        title={$t('editor.zoomIn')}
        aria-label={$t('editor.zoomIn')}
        disabled={zoom >= ZOOM_MAX}
        onclick={() => nudgeZoom(1)}
      >
        <Plus size={14} />
      </button>
      <span class="sep" aria-hidden="true"></span>
      <button
        class="tb"
        class:on={tool === 'arrow'}
        type="button"
        title={toolTitle('arrow')}
        aria-label={toolTitle('arrow')}
        aria-pressed={tool === 'arrow'}
        onclick={() => setTool('arrow')}
      >
        <ArrowUpRight size={14} />
      </button>
      <button
        class="tb"
        class:on={tool === 'rect'}
        type="button"
        title={toolTitle('rect')}
        aria-label={toolTitle('rect')}
        aria-pressed={tool === 'rect'}
        onclick={() => setTool('rect')}
      >
        <Square size={14} />
      </button>
      <button
        class="tb"
        class:on={tool === 'solid'}
        type="button"
        title={toolTitle('solid')}
        aria-label={toolTitle('solid')}
        aria-pressed={tool === 'solid'}
        onclick={() => setTool('solid')}
      >
        <span class="solid-icon" aria-hidden="true"></span>
      </button>
      <button
        class="tb"
        class:on={tool === 'select'}
        type="button"
        title={toolTitle('select')}
        aria-label={toolTitle('select')}
        aria-pressed={tool === 'select'}
        onclick={() => setTool('select')}
      >
        <SquareDashed size={14} />
      </button>
      <button
        class="tb"
        class:on={tool === 'text'}
        type="button"
        title={toolTitle('text')}
        aria-label={toolTitle('text')}
        aria-pressed={tool === 'text'}
        onclick={() => setTool('text')}
      >
        <Type size={14} />
      </button>
      <button
        class="tb"
        class:on={tool === 'eraser'}
        type="button"
        title={toolTitle('eraser')}
        aria-label={toolTitle('eraser')}
        aria-pressed={tool === 'eraser'}
        onclick={() => setTool('eraser')}
      >
        <Eraser size={14} />
      </button>
      <button
        class="tb"
        class:on={tool === 'eyedropper'}
        type="button"
        title={toolTitle('eyedropper')}
        aria-label={toolTitle('eyedropper')}
        aria-pressed={tool === 'eyedropper'}
        onclick={() => setTool('eyedropper')}
      >
        <Pipette size={14} />
      </button>
      <label class="color" title={$t('editor.media.color')}>
        <span class="sr">{$t('editor.media.color')}</span>
        <input type="color" bind:value={color} />
      </label>
      <label class="font-size" title={$t('editor.media.stroke')}>
        <span class="sr">{$t('editor.media.stroke')}</span>
        <input type="number" min="1" max="64" step="1" bind:value={strokeWidth} />
        <span class="font-unit">px</span>
      </label>
      <label class="font-size" title={$t('editor.media.fontSize')}>
        <span class="sr">{$t('editor.media.fontSize')}</span>
        <input type="number" min="12" max="200" step="1" bind:value={fontSize} />
        <span class="font-unit">px</span>
      </label>
      <span class="sep" aria-hidden="true"></span>
      <button class="tb" type="button" title={$t('editor.media.grayscale')} aria-label={$t('editor.media.grayscale')} onclick={onGrayscale}>
        {$t('editor.media.grayscaleShort')}
      </button>
      <button
        class="tb"
        type="button"
        title={$t('editor.media.colorToAlpha')}
        aria-label={$t('editor.media.colorToAlpha')}
        onclick={onColorToAlpha}
      >
        <Droplet size={14} />
      </button>
      <button
        class="tb"
        type="button"
        title={$t('editor.undo')}
        aria-label={$t('editor.undo')}
        disabled={undoLen === 0}
        onclick={undo}
      >
        <Undo size={14} />
      </button>
      {#if selection}
        <button
          class="tb"
          type="button"
          title={$t('editor.media.crop')}
          aria-label={$t('editor.media.crop')}
          onclick={onCropSelection}
        >
          <Crop size={14} />
        </button>
        <button
          class="tb"
          type="button"
          title={$t('editor.media.deleteRegion')}
          aria-label={$t('editor.media.deleteRegion')}
          onclick={onDeleteSelection}
        >
          <Trash2 size={14} />
        </button>
      {/if}
      {#if textBox}
        <button
          class="tb"
          type="button"
          title={$t('editor.media.done')}
          aria-label={$t('editor.media.done')}
          onclick={commitTextBox}
        >
          <Check size={14} />
        </button>
      {/if}
    </div>
  {/if}

  {#if error}
    <p class="err">{error}</p>
  {:else if kind === 'image'}
      <div class="img-stage">
        <div class="img-scale">
          <div class="img-fit" style={`width: ${Math.round(zoom * 100)}%`}>
          <canvas
            bind:this={canvasEl}
            class="img-canvas"
            class:crosshair={tool !== 'pan' && !textBox}
            aria-label={name}
            onpointerdown={onPointerDown}
            onpointermove={onPointerMove}
            onpointerup={onPointerUp}
            onpointercancel={onPointerUp}
          ></canvas>
          {#if overlay && (tool === 'arrow' || tool === 'rect' || tool === 'solid' || tool === 'select') && canvasW > 0}
            <svg class="ghost" viewBox={`0 0 ${canvasW} ${canvasH}`}>
              {#if tool === 'arrow'}
                {@const g = arrowGhost(overlay, clampedStroke())}
                <line
                  x1={g.x0}
                  y1={g.y0}
                  x2={g.x1}
                  y2={g.y1}
                  stroke={color}
                  stroke-width={clampedStroke()}
                  stroke-linecap="round"
                />
                <polygon points={`${g.tip} ${g.left} ${g.right}`} fill={color} />
              {:else if tool === 'solid'}
                <rect
                  x={Math.min(overlay.x0, overlay.x1)}
                  y={Math.min(overlay.y0, overlay.y1)}
                  width={Math.abs(overlay.x1 - overlay.x0)}
                  height={Math.abs(overlay.y1 - overlay.y0)}
                  fill={color}
                  fill-opacity="0.45"
                  stroke={color}
                  stroke-width="1"
                />
              {:else if tool === 'select'}
                <rect
                  x={Math.min(overlay.x0, overlay.x1)}
                  y={Math.min(overlay.y0, overlay.y1)}
                  width={Math.abs(overlay.x1 - overlay.x0)}
                  height={Math.abs(overlay.y1 - overlay.y0)}
                  fill="rgba(59, 130, 246, 0.15)"
                  stroke="#3b82f6"
                  stroke-width="1"
                  stroke-dasharray="6 4"
                />
              {:else}
                <rect
                  x={Math.min(overlay.x0, overlay.x1)}
                  y={Math.min(overlay.y0, overlay.y1)}
                  width={Math.abs(overlay.x1 - overlay.x0)}
                  height={Math.abs(overlay.y1 - overlay.y0)}
                  fill="none"
                  stroke={color}
                  stroke-width={clampedStroke()}
                />
              {/if}
            </svg>
          {/if}
          {#if selection && !overlay && canvasW > 0}
            <svg class="ghost" viewBox={`0 0 ${canvasW} ${canvasH}`}>
              <rect
                x={Math.min(selection.x0, selection.x1)}
                y={Math.min(selection.y0, selection.y1)}
                width={Math.abs(selection.x1 - selection.x0)}
                height={Math.abs(selection.y1 - selection.y0)}
                fill="rgba(59, 130, 246, 0.12)"
                stroke="#3b82f6"
                stroke-width="1"
                stroke-dasharray="6 4"
              />
            </svg>
          {/if}
          {#if textBox && canvasEl && canvasW > 0}
            {@const disp = displayFontPx(fontSize)}
            <div
              class="text-box"
              style={`left: ${(textBox.x / canvasW) * 100}%; top: ${(textBox.y / canvasH) * 100}%;`}
            >
              <button
                class="text-handle"
                type="button"
                title={$t('editor.media.drag')}
                aria-label={$t('editor.media.drag')}
                onpointerdown={onTextHandleDown}
              ></button>
              <textarea
                bind:this={textInputEl}
                class="text-input"
                style={`color: ${color}; font-size: ${disp}px;`}
                bind:value={textBox.text}
                rows="2"
                placeholder={$t('editor.media.textPlaceholder')}
                onkeydown={onTextKeydown}
              ></textarea>
            </div>
          {/if}
          </div>
        </div>
      </div>
  {:else if url}
    {#if kind === 'pdf'}
      <iframe src={url} title={name}></iframe>
    {:else if kind === 'video'}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video src={url} controls onerror={() => (error = $t('editor.media.playbackFailed'))}></video>
    {:else}
      <audio src={url} controls onerror={() => (error = $t('editor.media.playbackFailed'))}></audio>
    {/if}
  {/if}
</div>

<style>
  .media {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    justify-content: center;
    background: var(--bg);
    overflow: hidden;
    box-sizing: border-box;
  }

  .media:not(.image) {
    align-items: center;
    padding: 1rem;
    overflow: auto;
  }

  .media.fill {
    padding: 0;
    align-items: stretch;
  }

  .img-toolbar {
    display: flex;
    align-items: center;
    gap: 0.1rem;
    flex: 0 0 auto;
    padding: 0.25rem 0.4rem;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elevated, var(--bg));
    overflow-x: auto;
  }

  .tb {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.7rem;
    height: 1.7rem;
    padding: 0 0.3rem;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    font: inherit;
    font-size: 0.72rem;
    font-weight: 600;
    cursor: pointer;
  }

  .tb:hover:not(:disabled) {
    color: var(--fg);
  }

  .tb:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .tb.on {
    color: var(--fg);
    background: var(--accent-muted, rgba(127, 127, 127, 0.2));
  }

  .solid-icon {
    display: block;
    width: 0.7rem;
    height: 0.7rem;
    border-radius: 1px;
    background: currentColor;
  }

  .zoom-label {
    min-width: 2.6rem;
    font-variant-numeric: tabular-nums;
  }

  .sep {
    width: 1px;
    height: 1rem;
    margin: 0 0.2rem;
    background: var(--border);
  }

  .color,
  .font-size {
    display: inline-flex;
    align-items: center;
    margin: 0 0.15rem;
    gap: 0.15rem;
  }

  .color input {
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: transparent;
    cursor: pointer;
  }

  .font-size input {
    width: 3.2rem;
    height: 1.5rem;
    padding: 0 0.25rem;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: 0.75rem;
  }

  .font-unit {
    color: var(--fg-muted);
    font-size: 0.7rem;
  }

  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }

  .img-stage {
    flex: 1;
    min-height: 0;
    width: 100%;
    overflow: auto;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 1rem;
    box-sizing: border-box;
  }

  .img-scale {
    width: min(960px, 100%);
    line-height: 0;
  }

  .img-fit {
    position: relative;
    line-height: 0;
  }

  .img-canvas {
    display: block;
    width: 100%;
    height: auto;
    max-width: none;
    max-height: none;
    background:
      linear-gradient(45deg, #ccc 25%, transparent 25%) 0 0 / 16px 16px,
      linear-gradient(-45deg, #ccc 25%, transparent 25%) 0 8px / 16px 16px,
      linear-gradient(45deg, transparent 75%, #ccc 75%) 8px -8px / 16px 16px,
      linear-gradient(-45deg, transparent 75%, #ccc 75%) -8px 0 / 16px 16px;
    background-color: #eee;
  }

  .img-canvas.crosshair {
    cursor: crosshair;
  }

  .ghost {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .text-box {
    position: absolute;
    min-width: 8rem;
    transform: translate(0, 0);
    z-index: 2;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    pointer-events: auto;
  }

  .text-handle {
    align-self: flex-start;
    width: 1.1rem;
    height: 0.55rem;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: var(--accent-muted, rgba(127, 127, 127, 0.35));
    cursor: grab;
    padding: 0;
  }

  .text-handle:active {
    cursor: grabbing;
  }

  .text-input {
    min-width: 10rem;
    min-height: 2.2rem;
    resize: both;
    padding: 0.25rem 0.35rem;
    border: 1px dashed currentColor;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.35);
    color: inherit;
    font: inherit;
    font-weight: 700;
    line-height: 1.25;
    outline: none;
  }

  img,
  video {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }

  iframe {
    flex: 1;
    width: 100%;
    border: 0;
    background: #fff;
  }

  audio {
    width: min(32rem, 100%);
  }

  .err {
    margin: 0;
    color: var(--fg-muted);
    text-align: center;
  }
</style>
