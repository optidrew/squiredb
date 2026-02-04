import React from "react";
import { render } from "ink";
import { App } from "./app.tsx";

const useAltScreen = process.env.SQUIRE_ALT_SCREEN === "1";

// Enter the alternate screen buffer so the TUI gets its own full-screen
// canvas, isolated from the terminal's scrollback history.
if (useAltScreen) {
  process.stdout.write("\x1b[?1049h"); // enter alt screen
  process.stdout.write("\x1b[H");      // move cursor to top-left
}

function exitAltScreen() {
  if (useAltScreen) {
    process.stdout.write("\x1b[?1049l"); // leave alt screen
  }
}

// Ensure we leave the alternate screen on any exit path
process.on("exit", exitAltScreen);
process.on("SIGINT", () => {
  exitAltScreen();
  process.exit(0);
});
process.on("SIGTERM", () => {
  exitAltScreen();
  process.exit(0);
});

const { unmount, waitUntilExit } = render(<App />);

waitUntilExit().then(() => {
  exitAltScreen();
  process.exit(0);
});
