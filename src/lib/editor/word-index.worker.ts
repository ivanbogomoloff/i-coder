import { extractWords, type IndexRequest, type IndexResponse } from './word-extract';

self.onmessage = (e: MessageEvent<IndexRequest>) => {
  const msg = e.data;
  if (!msg || msg.type !== 'index') return;
  const words = extractWords(msg.content);
  const res: IndexResponse = {
    type: 'indexed',
    path: msg.path,
    words,
    gen: msg.gen,
  };
  self.postMessage(res);
};
