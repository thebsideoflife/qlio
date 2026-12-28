import type { CaptionLine, CaptionWord } from "./types";
import { captionTextFromWords } from "./captionGrouping";

/**
 * Exclusive-end timing rule shared by editor playback and Remotion.
 *
 * `notBefore` is the start of the segment being played: a caption whose words
 * all ended before it is skipped even if its hold (`endTime`) reaches into the
 * segment, so a held caption never carries over a cut.
 */
export function activeCaptionAt(
  captions: CaptionLine[],
  currentTime: number,
  notBefore?: number,
): CaptionLine | undefined {
  const caption = captions.find(
    (c) =>
      currentTime >= c.startTime &&
      currentTime < c.endTime &&
      (notBefore == null || (c.speechEndTime ?? c.endTime) > notBefore),
  );
  return caption && notBefore != null ? trimCaptionBefore(caption, notBefore) : caption;
}

/**
 * A caption that began before the part did loses the words spoken before the
 * part's start: a part opens on its own words, never on the tail of the
 * previous part's sentence. Translations (no word timing) are left whole.
 */
export function trimCaptionBefore(caption: CaptionLine, start: number): CaptionLine {
  const words = caption.words;
  if (!words?.length || words[0].end > start + 0.05) return caption;
  const kept = words.filter((w) => w.end > start + 0.05);
  if (!kept.length) return { ...caption, words: [], text: "" };
  return {
    ...caption,
    startTime: Math.max(caption.startTime, kept[0].start),
    words: kept,
    text: captionTextFromWords(kept),
    lineBreakBefore:
      caption.lineBreakBefore != null && caption.lineBreakBefore > kept[0].start ? caption.lineBreakBefore : undefined,
  };
}

/**
 * Index of the word to highlight. After the last word ends it stays
 * highlighted through the caption's hold (until `captionEndTime`).
 */
export function activeWordIndexAt(
  words: Pick<CaptionWord, "start" | "end">[],
  currentTime: number,
  captionEndTime: number,
): number {
  const index = words.findIndex(
    (word) => currentTime >= word.start && currentTime < word.end,
  );
  if (index !== -1) return index;
  const last = words.length - 1;
  if (last >= 0 && currentTime >= words[last].end && currentTime < captionEndTime) {
    return last;
  }
  return -1;
}
