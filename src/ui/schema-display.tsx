import React, { useEffect, useRef } from "react";
import { Box, Text, useStdin } from "ink";
import { formatSchemaOverview } from "../utils/formatting.ts";
import { createKeyParser } from "../utils/parse-keys.ts";
import { useSharedRawMode } from "./use-shared-raw-mode.ts";
import type { SchemaInfo } from "../core/schema-introspector.ts";

interface SchemaDisplayProps {
  schema: SchemaInfo;
  onContinue: () => void;
}

export function SchemaDisplay({ schema, onContinue }: SchemaDisplayProps) {
  const itemLabel = schema.dbType === "MongoDB" ? "collection" : "table";
  const onContinueRef = useRef(onContinue);
  onContinueRef.current = onContinue;

  useSharedRawMode(true);

  const { internal_eventEmitter } = useStdin() as ReturnType<typeof useStdin> & {
    internal_eventEmitter: import("events").EventEmitter;
  };
  const parserRef = useRef(createKeyParser());

  useEffect(() => {
    if (!internal_eventEmitter) return;
    const onInput = (data: Buffer | string) => {
      const keys = parserRef.current(data);
      for (const key of keys) {
        if (key.type === "special" && key.name === "return") {
          onContinueRef.current();
          return;
        }
      }
    };
    internal_eventEmitter.on("input", onInput);
    return () => {
      internal_eventEmitter.removeListener("input", onInput);
    };
  }, [internal_eventEmitter]);

  return (
    <Box flexDirection="column" paddingX={2}>
      <Text bold color="cyan">
        Connected to {schema.dbName} ({schema.dbType})
      </Text>
      <Text color="gray">{schema.tables.length} {itemLabel}{schema.tables.length !== 1 ? "s" : ""} found</Text>
      <Box marginY={1}>
        <Text>{formatSchemaOverview(schema)}</Text>
      </Box>
      <Text color="gray">Press Enter to start chatting...</Text>
    </Box>
  );
}
