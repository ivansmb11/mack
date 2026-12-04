const TAKEOVER = /\n?\[\[TOMAR_CONTROL:\s*([^\]]+)\]\]\s*$/;

/** Splits the takeover marker the bot ends a reply with (see the DSA contract) from the text it shows. */
export function splitTakeover(content: string): { content: string; takeover: string | null } {
  const match = TAKEOVER.exec(content);
  return match ? { content: content.slice(0, match.index).trimEnd(), takeover: match[1].trim() } : { content, takeover: null };
}

/** Tools that act on the bot's screen: computer_use and the (headed) browser. */
export const usesScreen = (tool: string) => tool === "computer_use" || tool.startsWith("browser_");
