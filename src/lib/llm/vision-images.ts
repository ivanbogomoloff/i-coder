import { isIcoderFamily, type LlmModel, type UserMessagePart } from '../types';
import { prepareVisionImage, VisionImageTooLargeError } from './vision-resize';

export const MAX_CHAT_IMAGES = 4;

export const NO_IMAGE_MODEL_MESSAGE = 'Не настроено моделей с поддержкой изображений.';

const VISION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

export function visionImageExt(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  return name.slice(dot + 1).toLowerCase();
}

export function isVisionImagePath(path: string): boolean {
  return Object.prototype.hasOwnProperty.call(VISION_MIME, visionImageExt(path));
}

export function visionMime(path: string): string {
  return VISION_MIME[visionImageExt(path)] ?? 'application/octet-stream';
}

export type ChatImagePart = { type: 'image'; url: string };

export function imagePartsOf(parts: UserMessagePart[] | undefined): ChatImagePart[] {
  return (parts ?? []).filter(
    (part): part is ChatImagePart => part.type === 'image' && part.url.startsWith('data:image/'),
  );
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export type MentionImageFs = {
  readBytes?: (relPath: string) => Promise<Uint8Array>;
};

export async function resolveMentionImages(
  fs: MentionImageFs,
  parts: UserMessagePart[] | undefined,
): Promise<{ parts: UserMessagePart[]; skipPaths: string[]; error?: string }> {
  const list = parts ? [...parts] : [];
  const seen = new Set<string>();
  const toLoad: string[] = [];
  for (const part of list) {
    if (
      part.type !== 'mention' ||
      part.kind === 'diff' ||
      part.kind === 'compare' ||
      part.kind === 'conflict' ||
      part.kind === 'terminal' ||
      part.kind === 'http' ||
      part.kind === 'plan'
    ) continue;
    if (!isVisionImagePath(part.path) || seen.has(part.path)) continue;
    seen.add(part.path);
    toLoad.push(part.path);
  }
  if (!toLoad.length) return { parts: list, skipPaths: [] };
  if (imagePartsOf(list).length + toLoad.length > MAX_CHAT_IMAGES) {
    return { parts: list, skipPaths: [], error: 'Можно вставить не больше 4 изображений' };
  }
  if (!fs.readBytes) {
    return { parts: list, skipPaths: [], error: 'Не удалось прочитать изображение' };
  }
  const loaded: UserMessagePart[] = [];
  const skipPaths: string[] = [];
  for (const path of toLoad) {
    let bytes: Uint8Array;
    try {
      bytes = await fs.readBytes(path);
    } catch {
      return { parts: list, skipPaths: [], error: 'Не удалось прочитать изображение' };
    }
    try {
      const prepared = await prepareVisionImage(bytes, visionMime(path));
      loaded.push({ type: 'image', url: bytesToDataUrl(prepared.bytes, prepared.mime) });
    } catch (err) {
      const message =
        err instanceof VisionImageTooLargeError ? err.message : 'Не удалось прочитать изображение';
      return { parts: list, skipPaths: [], error: message };
    }
    skipPaths.push(path);
  }
  return { parts: [...list, ...loaded], skipPaths };
}

export function mentionsWithoutVisionImages<T extends { path: string; kind?: string }>(
  mentions: T[],
  skipPaths: string[],
): T[] {
  if (!skipPaths.length) return mentions;
  const skip = new Set(skipPaths);
  return mentions.filter(
    (mention) =>
      mention.kind === 'diff' ||
      mention.kind === 'compare' ||
      mention.kind === 'conflict' ||
      mention.kind === 'terminal' ||
      mention.kind === 'http' ||
      mention.kind === 'plan' ||
      !skip.has(mention.path),
  );
}

export type VisionPlan =
  | { kind: 'none' }
  | { kind: 'inline' }
  | { kind: 'caption'; model: LlmModel }
  | { kind: 'missing' };

/** How a message with images should reach the selected model. */
export function planVision(
  sessionModel: LlmModel,
  allModels: LlmModel[],
  hasImages: boolean,
): VisionPlan {
  if (!hasImages) return { kind: 'none' };
  if (isIcoderFamily(sessionModel.provider)) return { kind: 'caption', model: sessionModel };
  if (sessionModel.imageSupport) return { kind: 'inline' };
  const other = allModels.find(
    (model) =>
      model.id !== sessionModel.id && !isIcoderFamily(model.provider) && model.imageSupport === true,
  );
  if (other) return { kind: 'caption', model: other };
  return { kind: 'missing' };
}

export function visionPrompt(userText: string, imageCount: number): string {
  const question = userText.trim() || 'Что изображено?';
  const many =
    imageCount > 1 ? ` На изображениях ${imageCount} картинки, опиши каждую.` : '';
  return `Опиши, что изображено на картинке, опираясь на вопрос пользователя: ${question}.${many} Ответь на том же языке, что и вопрос. Только описание, без советов по коду.`;
}

const IMAGE_FACTS_NOTE = `Факты с картинки написала система после распознавания. Пользователь этот текст не писал и картинку сам не описывал.
Ответь на вопрос своими словами, как будто видишь изображение. Не пиши, что пользователь уже описал картинку, и не оценивай это описание.`;

export function captionedUserContent(userText: string, description: string): string {
  const facts = `${IMAGE_FACTS_NOTE}\n\nФакты с картинки:\n${description.trim()}`;
  const text = userText.trim();
  if (!text) return facts;
  return `${text}\n\n${facts}`;
}
