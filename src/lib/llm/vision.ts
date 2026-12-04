import { generateText } from 'ai';
import { isIcoderFamily, type LlmCallUsage, type LlmModel } from '../types';
import { createProxyModel } from './provider';
import { sdkMaxRetries } from './rate-policy';
import { llmCallUsageFromSdk } from './usage';
import { visionPrompt } from './vision-images';

/** One short vision call: the user's question and the images, without chat history. */
export async function describeImages(opts: {
  model: LlmModel;
  userText: string;
  images: { url: string }[];
  runId: string;
  signal?: AbortSignal;
  onUsage?: (usage: LlmCallUsage) => void;
}): Promise<string> {
  const icoder = isIcoderFamily(opts.model.provider);
  const llm = await createProxyModel(
    opts.model,
    'ask',
    opts.runId,
    undefined,
    undefined,
    { imageRequest: icoder, onUsage: icoder ? opts.onUsage : undefined },
  );
  const result = await generateText({
    model: llm,
    abortSignal: opts.signal,
    ...(sdkMaxRetries(opts.model) === 0 ? { maxRetries: 0 } : {}),
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: visionPrompt(opts.userText, opts.images.length) },
          ...opts.images.map((img) => ({
            type: 'image' as const,
            image: img.url,
            providerOptions: { openai: { imageDetail: 'high' as const } },
          })),
        ],
      },
    ],
  });
  if (!icoder && opts.onUsage) {
    const mapped = llmCallUsageFromSdk(result.usage);
    if (mapped) opts.onUsage(mapped);
  }
  const text = result.text.trim();
  if (!text) throw new Error('Пустое описание изображения');
  return text;
}
