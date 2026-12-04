/**
 * Assess masked user prompt quality for send gating / Ask-mode downgrade.
 * Input must already be post-maskData() text.
 */

export type PromptQualityVerdict = 'reject' | 'ask' | 'ok';

export type PromptQualityStats = {
  letters: number;
  nonSpace: number;
  letterRatio: number;
  verdict: PromptQualityVerdict;
};

const LETTER_RE = /\p{L}/gu;

export function assessPromptQuality(maskedText: string): PromptQualityStats {
  const withoutStars = maskedText.replace(/\*/g, '');
  const nonSpace = withoutStars.replace(/\s/g, '').length;
  const letters = (withoutStars.match(LETTER_RE) ?? []).length;
  const letterRatio = nonSpace > 0 ? letters / nonSpace : 0;

  let verdict: PromptQualityVerdict;
  if (letters < 3 || (letters === 0 && nonSpace > 0)) {
    verdict = 'reject';
  } else if (letters < 5 || letterRatio < 0.45) {
    verdict = 'ask';
  } else {
    verdict = 'ok';
  }

  return { letters, nonSpace, letterRatio, verdict };
}
