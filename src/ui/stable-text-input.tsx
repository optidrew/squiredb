import React, { useEffect, useRef, useState } from "react";
import { Text, useStdin } from "ink";
import chalk from "chalk";
import { createKeyParser } from "../utils/parse-keys.ts";
import { useSharedRawMode } from "./use-shared-raw-mode.ts";

interface StableTextInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  placeholder?: string;
  focus?: boolean;
  mask?: string;
}


export function StableTextInput({
  value,
  onChange,
  onSubmit,
  placeholder = "",
  focus = true,
  mask,
}: StableTextInputProps) {
  const [cursorOffset, setCursorOffset] = useState(value.length);
  useSharedRawMode(focus);

  // Keep cursor in bounds when value changes externally (e.g. cleared on submit)
  useEffect(() => {
    setCursorOffset((prev) => Math.min(prev, value.length));
  }, [value.length]);

  // All mutable values the handler needs, updated synchronously each render.
  const ref = useRef({ value, onChange, onSubmit, cursorOffset });
  ref.current = { value, onChange, onSubmit, cursorOffset };

  // Access ink's internal event emitter for raw stdin chunks.
  // This is the same emitter ink's own useInput subscribes to,
  // but we parse the chunks ourselves for correct multi-key handling.
  const { internal_eventEmitter } = useStdin() as ReturnType<typeof useStdin> & {
    internal_eventEmitter: import("events").EventEmitter;
  };

  const parserRef = useRef(createKeyParser());

  useEffect(() => {
    if (!focus) return;

    const onInput = (data: Buffer | string) => {
      const keys = parserRef.current(data);

      let nextValue = ref.current.value;
      let nextCursor = ref.current.cursorOffset;
      let changed = false;
      let moved = false;
      let shouldSubmit = false;

      for (const key of keys) {
        if (key.type === "ctrl") {
          // Let ctrl+c propagate (ink handles it), ignore others
          continue;
        }

        if (key.type === "special") {
          switch (key.name) {
            case "return":
              shouldSubmit = true;
              break;
            case "backspace":
              if (nextCursor > 0) {
                nextValue = nextValue.slice(0, nextCursor - 1) + nextValue.slice(nextCursor);
                nextCursor -= 1;
                changed = true;
                moved = true;
              }
              break;
            case "delete":
              if (nextCursor < nextValue.length) {
                nextValue = nextValue.slice(0, nextCursor) + nextValue.slice(nextCursor + 1);
                changed = true;
              }
              break;
            case "left":
              if (nextCursor > 0) {
                nextCursor -= 1;
                moved = true;
              }
              break;
            case "right":
              if (nextCursor < nextValue.length) {
                nextCursor += 1;
                moved = true;
              }
              break;
            case "home":
              nextCursor = 0;
              moved = true;
              break;
            case "end":
              nextCursor = nextValue.length;
              moved = true;
              break;
            // up, down, escape, tab, pageup, pagedown — ignore in text input
            default:
              break;
          }
        } else if (key.type === "char") {
          nextValue = nextValue.slice(0, nextCursor) + key.char + nextValue.slice(nextCursor);
          nextCursor += 1;
          changed = true;
          moved = true;
        }

        if (shouldSubmit) {
          break;
        }
      }

      if (changed) {
        ref.current.value = nextValue;
        ref.current.onChange(nextValue);
      }
      if (changed || moved) {
        ref.current.cursorOffset = nextCursor;
        setCursorOffset(nextCursor);
      }
      if (shouldSubmit) {
        ref.current.cursorOffset = nextCursor;
        setCursorOffset(nextCursor);
        ref.current.onSubmit?.(nextValue);
      }
    };

    internal_eventEmitter?.on("input", onInput);
    return () => {
      internal_eventEmitter?.removeListener("input", onInput);
    };
  }, [focus, internal_eventEmitter]);

  // --- Rendering ---
  const displayValue = mask ? mask.repeat(value.length) : value;

  if (!focus) {
    return (
      <Text>
        {displayValue.length > 0 ? displayValue : chalk.gray(placeholder)}
      </Text>
    );
  }

  if (displayValue.length === 0) {
    if (placeholder.length > 0) {
      return (
        <Text>
          {chalk.inverse(placeholder[0])}
          {chalk.gray(placeholder.slice(1))}
        </Text>
      );
    }
    return <Text>{chalk.inverse(" ")}</Text>;
  }

  let rendered = "";
  for (let i = 0; i < displayValue.length; i++) {
    rendered += i === cursorOffset ? chalk.inverse(displayValue[i]) : displayValue[i];
  }
  if (cursorOffset >= displayValue.length) {
    rendered += chalk.inverse(" ");
  }

  return <Text>{rendered}</Text>;
}
