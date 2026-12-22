import '../../bei-extension/scripts/key_color.js';
import type { BackgroundConfig } from '../types';

export interface KeyColorChoice {
  hex: string;
  /** false when the user or the prompt named the color. */
  auto: boolean;
  /** Why this color, in one short phrase. */
  reason: string;
  warning?: string;
}

interface KeyColorApi {
  parseColor(value?: string | null): string | null;
  describe(hex: string): string;
  measureImages(urls: string[]): Promise<number[] | null>;
  pick(input: { text?: string; keyColor?: string | null; bins?: number[] | null }): KeyColorChoice;
  applyToPrompt(prompt: string, hex: string): string;
}

/** Shared with the BEI extension, so every route picks the same color for the same subject. */
export const keyColors = (globalThis as any).MythicKeyColor as KeyColorApi;

const isCutout = (bg?: BackgroundConfig): bg is BackgroundConfig =>
  bg?.mode === 'transparent' || bg?.mode === 'transparent_neo';

/** Background settings with a concrete key color for this subject. Not a cutout: returned unchanged. */
export const resolveKeyColor = async <T extends BackgroundConfig | undefined>(
  bgConfig: T, text: string, imageUrls: string[] = []
): Promise<{ bgConfig: T; choice?: KeyColorChoice }> => {
  if (!isCutout(bgConfig)) return { bgConfig };
  // Lowercase '#ffffff' is the old stored default, not a color the user clicked (swatches are uppercase).
  const chosen = bgConfig.keyColor === '#ffffff' ? null : bgConfig.keyColor;
  const bins = keyColors.parseColor(chosen) ? null : await keyColors.measureImages(imageUrls);
  const choice = keyColors.pick({ text, keyColor: chosen, bins });
  console.log(`[MythicFrame] Key color: ${keyColors.describe(choice.hex)}, ${choice.reason}.${choice.warning ? ` ${choice.warning}` : ''}`);
  return { bgConfig: { ...bgConfig, keyColor: choice.hex }, choice };
};
