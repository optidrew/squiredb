/**
 * Parsed keystroke from raw stdin data.
 */
export type ParsedKey =
  | { type: "char"; char: string }
  | {
      type: "special";
      name:
        | "backspace" | "delete" | "return" | "escape" | "tab"
        | "up" | "down" | "left" | "right"
        | "pageup" | "pagedown" | "home" | "end";
    }
  | { type: "ctrl"; char: string };

/**
 * Create a streaming parser for raw stdin input.
 *
 * ink's built-in parseKeypress treats an entire chunk as one key, which
 * mangles fast typing when multiple keystrokes land in a single read().
 * This parser walks the bytes and emits one ParsedKey per logical keystroke,
 * buffering incomplete escape sequences between chunks.
 */
export function createKeyParser() {
  let pending = "";

  return (data: Buffer | string): ParsedKey[] => {
    const keys: ParsedKey[] = [];
    const chunk = typeof data === "string" ? data : data.toString("utf-8");
    let input = pending + chunk;
    pending = "";

    let i = 0;

    while (i < input.length) {
      const code = input.codePointAt(i)!;
      const ch = String.fromCodePoint(code);
      const size = ch.length;

      // ESC sequence
      if (code === 0x1b) {
        if (i + 1 >= input.length) {
          keys.push({ type: "special", name: "escape" });
          i += size;
          continue;
        }

        // CSI sequence: ESC [ ...
        if (input[i + 1] === "[") {
          let j = i + 2;
          while (j < input.length && !(input[j]! >= "@" && input[j]! <= "~")) {
            j++;
          }
          if (j >= input.length) {
            pending = input.slice(i);
            break;
          }
          const full = input.slice(i + 2, j) + input[j]!;
          i = j + 1;
          switch (full) {
            case "A": keys.push({ type: "special", name: "up" }); continue;
            case "B": keys.push({ type: "special", name: "down" }); continue;
            case "C": keys.push({ type: "special", name: "right" }); continue;
            case "D": keys.push({ type: "special", name: "left" }); continue;
            case "H": keys.push({ type: "special", name: "home" }); continue;
            case "F": keys.push({ type: "special", name: "end" }); continue;
            case "5~": keys.push({ type: "special", name: "pageup" }); continue;
            case "6~": keys.push({ type: "special", name: "pagedown" }); continue;
            case "3~": keys.push({ type: "special", name: "delete" }); continue;
            default: continue; // unknown CSI — skip
          }
        }

        // SS3 sequence: ESC O ...
        if (input[i + 1] === "O") {
          if (i + 2 >= input.length) {
            pending = input.slice(i);
            break;
          }
          const c = input[i + 2]!;
          i += 3;
          switch (c) {
            case "A": keys.push({ type: "special", name: "up" }); continue;
            case "B": keys.push({ type: "special", name: "down" }); continue;
            case "C": keys.push({ type: "special", name: "right" }); continue;
            case "D": keys.push({ type: "special", name: "left" }); continue;
            case "H": keys.push({ type: "special", name: "home" }); continue;
            case "F": keys.push({ type: "special", name: "end" }); continue;
            default: continue;
          }
        }

        // Standalone ESC
        keys.push({ type: "special", name: "escape" });
        i += size;
        continue;
      }

      // Control characters (0x00–0x1F)
      if (code < 0x20) {
        switch (code) {
          case 0x08: keys.push({ type: "special", name: "backspace" }); break;
          case 0x09: keys.push({ type: "special", name: "tab" }); break;
          case 0x0d: keys.push({ type: "special", name: "return" }); break;
          case 0x0a: keys.push({ type: "special", name: "return" }); break;
          default:
            if (code >= 1 && code <= 26) {
              keys.push({ type: "ctrl", char: String.fromCharCode(code + 96) });
            }
            break;
        }
        i += size;
        continue;
      }

      // DEL (0x7F)
      if (code === 0x7f) {
        keys.push({ type: "special", name: "backspace" });
        i += size;
        continue;
      }

      // Regular printable character
      keys.push({ type: "char", char: ch });
      i += size;
    }

    return keys;
  };
}
