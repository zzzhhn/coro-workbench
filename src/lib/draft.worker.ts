import { generateRecommendedVersion } from './arrangementVersions';

self.onmessage = (event: MessageEvent<Parameters<typeof generateRecommendedVersion>>) => {
  try {
    self.postMessage({ result: generateRecommendedVersion(...event.data) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '请核对主旋律和声部设置。' });
  }
};
