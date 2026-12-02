function usableKey(value?: string): string | undefined {
  const key = value?.trim();
  return key && !/^(your_|isi_|<)/i.test(key) ? key : undefined;
}

export function visionConfiguration() {
  const customKey = usableKey(process.env.VISION_API_KEY);
  if (customKey) {
    const baseURL = process.env.VISION_BASE_URL || "https://api.openai.com/v1";
    const model = process.env.VISION_MODEL || "gpt-4.1-mini";
    return {
      apiKey: customKey,
      baseURL,
      model,
      deepseek:
        model.startsWith("deepseek-") ||
        new URL(baseURL).hostname === "api.deepseek.com",
    };
  }
  const apiKey = usableKey(process.env.DEEPSEEK_API_KEY);
  if (!apiKey) return undefined;
  return {
    apiKey,
    baseURL: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
    model: process.env.DEEPSEEK_VISION_MODEL || "deepseek-flash",
    deepseek: true,
  };
}
