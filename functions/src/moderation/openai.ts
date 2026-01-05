import OpenAI from 'openai';

export interface ModerationResult {
  flagged: boolean;
  categories: {
    harassment: boolean;
    hate: boolean;
    'self-harm': boolean;
    sexual: boolean;
    violence: boolean;
  };
  categoryScores: {
    harassment: number;
    hate: number;
    'self-harm': number;
    sexual: number;
    violence: number;
  };
  aiMultiplier: number; // 1.5, 1.0, or 0.1
}

/**
 * Analyzes message content using OpenAI Moderation API
 *
 * Returns a multiplier to apply to the calculated report weight:
 * - 1.5: High confidence violation (flagged + score > 0.5)
 * - 1.2: Low confidence violation (flagged + score <= 0.5)
 * - 0.1: Clean content (not flagged)
 * - null: Analysis failed (fallback to normal scoring)
 *
 * @param text - The message text to analyze
 * @param apiKey - OpenAI API key
 * @returns ModerationResult object or null if analysis fails
 */
export async function analyzeMessageContent(
  text: string,
  apiKey: string
): Promise<ModerationResult | null> {
  try {
    const openai = new OpenAI({ apiKey });

    const moderation = await openai.moderations.create({
      input: text,
    });

    const result = moderation.results[0];

    // Determine multiplier based on flagged status and severity
    let aiMultiplier = 1.0; // Default: uncertain

    if (result.flagged) {
      // Check severity using category scores
      const maxScore = Math.max(
        result.category_scores.harassment,
        result.category_scores.hate,
        result.category_scores['self-harm'],
        result.category_scores.violence
      );

      if (maxScore > 0.5) {
        aiMultiplier = 1.5; // High confidence violation
      } else {
        aiMultiplier = 1.2; // Low confidence violation
      }
    } else {
      aiMultiplier = 0.1; // AI says clean
    }

    return {
      flagged: result.flagged,
      categories: {
        harassment: result.categories.harassment,
        hate: result.categories.hate,
        'self-harm': result.categories['self-harm'],
        sexual: result.categories.sexual,
        violence: result.categories.violence,
      },
      categoryScores: {
        harassment: result.category_scores.harassment,
        hate: result.category_scores.hate,
        'self-harm': result.category_scores['self-harm'],
        sexual: result.category_scores.sexual,
        violence: result.category_scores.violence,
      },
      aiMultiplier,
    };
  } catch (error) {
    console.error('OpenAI moderation failed:', error);
    return null; // Fallback: no AI analysis
  }
}
