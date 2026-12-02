const toneAliases: Record<string, string> = {
  casual: 'casual', warm: 'warm', playful: 'playful', calm: 'calm', cheerful: 'cheerful',
  caring: 'warm', 'flirty-tsundere': 'playful', 'anime-slang': 'casual', 'playful-sarcastic': 'playful',
};

export function naturalTones(tones: string[]): string[] {
  const mapped = tones.map(tone => toneAliases[tone]).filter(Boolean);
  return [...new Set(mapped.length ? mapped : ['casual', 'warm', 'playful'])];
}
