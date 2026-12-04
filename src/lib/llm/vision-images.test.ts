import { describe, expect, it } from 'vitest';
import { createIcoderLiteBuiltinModel, type LlmModel, type UserMessagePart } from '../types';
import {
  bytesToDataUrl,
  captionedUserContent,
  isVisionImagePath,
  mentionsWithoutVisionImages,
  NO_IMAGE_MODEL_MESSAGE,
  planVision,
  resolveMentionImages,
  visionPrompt,
} from './vision-images';

function byok(partial: Partial<LlmModel> & Pick<LlmModel, 'id'>): LlmModel {
  return {
    name: partial.id,
    provider: 'openai',
    baseURL: 'https://api.openai.com/v1',
    modelId: partial.id,
    apiKey: 'sk',
    proxyUrl: '',
    ...partial,
  };
}

describe('vision images', () => {
  it('recognizes screenshot extensions', () => {
    expect(isVisionImagePath('ui/shot.PNG')).toBe(true);
    expect(isVisionImagePath('a.jpg')).toBe(true);
    expect(isVisionImagePath('a.jpeg')).toBe(true);
    expect(isVisionImagePath('a.gif')).toBe(true);
    expect(isVisionImagePath('a.webp')).toBe(true);
    expect(isVisionImagePath('a.svg')).toBe(false);
    expect(isVisionImagePath('a.txt')).toBe(false);
  });

  it('loads a mentioned image and skips it as text context', async () => {
    const bytes = new Uint8Array([1, 2, 3, 255]);
    const parts: UserMessagePart[] = [
      { type: 'text', text: 'посмотри' },
      { type: 'mention', path: 'ui/button.png' },
    ];
    const resolved = await resolveMentionImages(
      { readBytes: async () => bytes },
      parts,
    );
    expect(resolved.error).toBeUndefined();
    expect(resolved.skipPaths).toEqual(['ui/button.png']);
    const image = resolved.parts.find((part) => part.type === 'image');
    expect(image).toEqual({ type: 'image', url: bytesToDataUrl(bytes, 'image/png') });
    expect(mentionsWithoutVisionImages([{ path: 'ui/button.png' }, { path: 'main.ts' }], resolved.skipPaths)).toEqual([
      { path: 'main.ts' },
    ]);
  });

  it('rejects an image over 4 MB', async () => {
    const resolved = await resolveMentionImages(
      { readBytes: async () => new Uint8Array(4 * 1024 * 1024 + 1) },
      [{ type: 'mention', path: 'big.png' }],
    );
    expect(resolved.error).toBe('Изображение больше 4 МБ');
    expect(resolved.parts.some((part) => part.type === 'image')).toBe(false);
  });

  it('routes built-in tariffs and BYOK models', () => {
    const lite = createIcoderLiteBuiltinModel();
    const plain = byok({ id: 'qwen' });
    const vision = byok({ id: 'flash', imageSupport: true });
    expect(planVision(lite, [lite, vision], true)).toEqual({ kind: 'caption', model: lite });
    expect(planVision(vision, [plain, vision], true)).toEqual({ kind: 'inline' });
    expect(planVision(plain, [plain, lite, vision], true)).toEqual({ kind: 'caption', model: vision });
    expect(planVision(plain, [plain, lite], true).kind).toBe('missing');
    expect(NO_IMAGE_MODEL_MESSAGE).toContain('Не настроено');
  });

  it('builds the caption the main model sees', () => {
    expect(visionPrompt('почему кнопка уехала?', 1)).toContain('почему кнопка уехала?');
    expect(captionedUserContent('почему кнопка уехала?', 'Кнопка перекрывает поле.')).toBe(
      'почему кнопка уехала?\n\nФакты с картинки написала система после распознавания. Пользователь этот текст не писал и картинку сам не описывал.\nОтветь на вопрос своими словами, как будто видишь изображение. Не пиши, что пользователь уже описал картинку, и не оценивай это описание.\n\nФакты с картинки:\nКнопка перекрывает поле.',
    );
    expect(captionedUserContent('  ', 'Экран пустой.')).not.toContain('Экран пустой.\n\n');
    expect(captionedUserContent('  ', 'Экран пустой.')).toContain('Факты с картинки:\nЭкран пустой.');
    expect(captionedUserContent('  ', 'Экран пустой.')).not.toMatch(/^Экран пустой/);
  });
});
