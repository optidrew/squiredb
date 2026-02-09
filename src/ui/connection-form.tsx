import React, { useState, useEffect, useRef } from "react";
import { Box, Text, useStdin } from "ink";
import { StableTextInput } from "./stable-text-input.tsx";
import { createKeyParser } from "../utils/parse-keys.ts";
import { useSharedRawMode } from "./use-shared-raw-mode.ts";
import SelectInput from "ink-select-input";

export interface ConnectionFormData {
  type: "postgres" | "mysql" | "sqlite" | "mongodb" | "dynamodb";
  name: string;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  connectionString: string;
  sqlitePath: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  endpoint: string;
}

interface ConnectionFormProps {
  onSubmit: (data: ConnectionFormData) => void;
  onBack: () => void;
  testing?: boolean;
  testError?: string;
}

type Step =
  | "type"
  | "name"
  | "host"
  | "port"
  | "database"
  | "username"
  | "password"
  | "sqlitePath"
  | "connectionString"
  | "region"
  | "accessKeyId"
  | "secretAccessKey"
  | "sessionToken"
  | "endpoint"
  | "confirm";

const DB_TYPES = [
  { label: "PostgreSQL", value: "postgres" },
  { label: "MySQL", value: "mysql" },
  { label: "SQLite", value: "sqlite" },
  { label: "MongoDB", value: "mongodb" },
  { label: "DynamoDB", value: "dynamodb" },
];

const DEFAULT_PORTS: Record<string, string> = {
  postgres: "5432",
  mysql: "3306",
  mongodb: "27017",
};

export function ConnectionForm({ onSubmit, onBack, testing, testError }: ConnectionFormProps) {
  const [step, setStep] = useState<Step>("type");
  const [form, setForm] = useState<ConnectionFormData>({
    type: "postgres",
    name: "",
    host: "localhost",
    port: "",
    database: "",
    username: "",
    password: "",
    connectionString: "",
    sqlitePath: "",
    region: "us-east-1",
    accessKeyId: "",
    secretAccessKey: "",
    sessionToken: "",
    endpoint: "",
  });

  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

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
        if (key.type === "special" && key.name === "escape") {
          onBackRef.current();
          return;
        }
      }
    };
    internal_eventEmitter.on("input", onInput);
    return () => {
      internal_eventEmitter.removeListener("input", onInput);
    };
  }, [internal_eventEmitter]);

  const setField = (field: keyof ConnectionFormData, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const nextStep = () => {
    const steps: Step[] = form.type === "sqlite"
      ? ["type", "name", "sqlitePath", "confirm"]
      : form.type === "mongodb"
        ? ["type", "name", "connectionString", "host", "port", "database", "username", "password", "confirm"]
        : form.type === "dynamodb"
          ? ["type", "name", "region", "accessKeyId", "secretAccessKey", "sessionToken", "endpoint", "confirm"]
        : ["type", "name", "host", "port", "database", "username", "password", "confirm"];

    const idx = steps.indexOf(step);
    if (idx < steps.length - 1) {
      const next = steps[idx + 1]!;
      if (form.type === "mongodb" && step === "connectionString" && form.connectionString.trim()) {
        setStep("confirm");
        return;
      }
      // Set default port when moving to port step
      if (next === "port" && !form.port) {
        setField("port", DEFAULT_PORTS[form.type] ?? "");
      }
      setStep(next);
    }
  };

  if (step === "type") {
    return (
      <Box flexDirection="column" paddingX={2}>
        <Text bold>Select database type:</Text>
        <Text color="gray" dimColor>(Esc to go back)</Text>
        <Box marginTop={1}>
          <SelectInput
            items={DB_TYPES}
            onSelect={(item) => {
              setField("type", item.value);
              setStep("name");
            }}
          />
        </Box>
      </Box>
    );
  }

  if (step === "confirm") {
    const maskedAccessKeyId = form.accessKeyId
      ? `${form.accessKeyId.slice(0, 4)}...${form.accessKeyId.slice(-4)}`
      : "";

    return (
      <Box flexDirection="column" paddingX={2}>
        <Text bold>Connection Summary:</Text>
        <Text>  Name: {form.name}</Text>
        <Text>  Type: {form.type}</Text>
        {form.type === "sqlite" ? (
          <Text>  Path: {form.sqlitePath}</Text>
        ) : form.type === "mongodb" && form.connectionString.trim() ? (
          <Text>  Connection String: {form.connectionString}</Text>
        ) : form.type === "dynamodb" ? (
          <>
            <Text>  Region: {form.region}</Text>
            <Text>  Access Key ID: {maskedAccessKeyId || "(not set)"}</Text>
            {form.sessionToken.trim() ? <Text>  Session Token: (set)</Text> : null}
            {form.endpoint.trim() ? <Text>  Endpoint: {form.endpoint}</Text> : null}
          </>
        ) : (
          <>
            <Text>  Host: {form.host}:{form.port}</Text>
            <Text>  Database: {form.database}</Text>
            <Text>  User: {form.username}</Text>
          </>
        )}
        {testing && <Text color="yellow">Testing connection...</Text>}
        {testError && <Text color="red">Error: {testError}</Text>}
        <Box marginTop={1}>
          <SelectInput
            items={[
              { label: "Connect & Save", value: "save" },
              { label: "Connect (don't save)", value: "nosave" },
              { label: "Back", value: "back" },
            ]}
            onSelect={(item) => {
              if (item.value === "back") {
                onBack();
              } else {
                onSubmit(form);
              }
            }}
          />
        </Box>
      </Box>
    );
  }

  const fieldConfig: Record<string, { label: string; placeholder: string; mask?: boolean }> = {
    name: { label: "Connection name", placeholder: "my-database" },
    host: { label: "Host", placeholder: "localhost" },
    port: { label: "Port", placeholder: DEFAULT_PORTS[form.type] ?? "5432" },
    database: { label: "Database", placeholder: "mydb" },
    username: { label: "Username", placeholder: form.type === "postgres" ? "postgres" : "root" },
    password: { label: "Password", placeholder: "", mask: true },
    sqlitePath: { label: "SQLite file path", placeholder: "/path/to/database.db" },
    connectionString: {
      label: "MongoDB connection string (optional)",
      placeholder: "mongodb://user:pass@host:27017/db or mongodb+srv://...",
    },
    region: { label: "AWS region", placeholder: "us-east-1" },
    accessKeyId: { label: "AWS access key ID", placeholder: "AKIA..." },
    secretAccessKey: { label: "AWS secret access key", placeholder: "", mask: true },
    sessionToken: { label: "AWS session token (optional)", placeholder: "", mask: true },
    endpoint: { label: "DynamoDB endpoint (optional)", placeholder: "http://localhost:8000" },
  };

  const config = fieldConfig[step]!;

  return (
    <Box flexDirection="column" paddingX={2}>
      <Text bold>{config.label}:</Text>
      <Text color="gray" dimColor>(Esc to go back, Enter to continue)</Text>
      <Box marginTop={1}>
        <Text color="cyan">{"> "}</Text>
        <StableTextInput
          value={form[step as keyof ConnectionFormData]}
          onChange={(val) => setField(step as keyof ConnectionFormData, val)}
          onSubmit={() => nextStep()}
          placeholder={config.placeholder}
          mask={config.mask ? "*" : undefined}
        />
      </Box>
    </Box>
  );
}
