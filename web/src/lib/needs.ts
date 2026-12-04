export interface Need {
  number: number;
  question: string;
  /** The sample answer the bot gives per question (the DSA contract asks for one). */
  example: string | null;
}

const SECTION = /^\s*(?:#+\s*)?\**Necesito\**:?\s*$/im;
const ITEM = /^\s*(\d+)[.)]\s+(.+)$/;
const EXAMPLE = /Ejemplo:\s*["“«]([^"”»]+)["”»]/i;

/** The questions in the "Necesito" section the contract has bots end with, in order. */
export function readNeeds(content: string): Need[] {
  const section = SECTION.exec(content);
  if (!section) return [];
  const needs: Need[] = [];
  for (const line of content.slice(section.index + section[0].length).split("\n")) {
    const item = ITEM.exec(line);
    if (item) {
      const text = item[2];
      needs.push({ number: Number(item[1]), question: text.split(/Ejemplo:/i)[0].trim(), example: EXAMPLE.exec(text)?.[1].trim() ?? null });
    } else if (line.trim() && !/^\s{2,}/.test(line) && needs.length) break;
  }
  return needs;
}
