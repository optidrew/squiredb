import React, { useState, useCallback, useEffect } from "react";
import { Box, Text, useApp } from "ink";
import Spinner from "ink-spinner";
import { nanoid } from "nanoid";
import { WelcomeScreen } from "./ui/welcome-screen.tsx";
import { ConnectionForm, type ConnectionFormData } from "./ui/connection-form.tsx";
import { SchemaDisplay } from "./ui/schema-display.tsx";
import { ChatView } from "./ui/chat-view.tsx";
import {
  listConnections,
  saveConnection,
  getConnectionSecrets,
  touchConnection,
  createSession,
  type SavedConnection,
} from "./db/local-store.ts";
import { createConnection, type DbConnection, type ConnectionConfig } from "./db/connector.ts";
import { introspectSchema, type SchemaInfo } from "./core/schema-introspector.ts";
import type { ToolContext } from "./core/tool-handlers.ts";
import { OPENAI_API_KEY } from "./config/settings.ts";

type AppState = "welcome" | "new-connection" | "connecting" | "schema" | "chat";

function resolveDbName(config: ConnectionConfig): string {
  if (config.type === "sqlite") {
    return config.sqlitePath ?? "database";
  }
  if (config.type === "mongodb") {
    if (config.database) return config.database;
    if (config.connectionString) {
      try {
        const parsed = new URL(
          config.connectionString
            .replace("mongodb://", "http://")
            .replace("mongodb+srv://", "https://"),
        );
        const path = parsed.pathname.replace(/^\//, "");
        if (path) return path;
      } catch {
        // ignore parse errors
      }
    }
    return "test";
  }
  if (config.type === "postgres") {
    return config.database ?? "postgres";
  }
  if (config.type === "dynamodb") {
    return config.region ?? "us-east-1";
  }
  return config.database ?? "database";
}

export function App() {
  const { exit } = useApp();
  const [state, setState] = useState<AppState>("welcome");
  const [connections, setConnections] = useState<SavedConnection[]>([]);
  const [activeConn, setActiveConn] = useState<DbConnection | null>(null);
  const [schema, setSchema] = useState<SchemaInfo | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [connectionId, setConnectionId] = useState("");
  const [connectionName, setConnectionName] = useState("");
  const [connectError, setConnectError] = useState("");

  useEffect(() => {
    setConnections(listConnections());
  }, []);

  const doConnect = useCallback(
    async (config: ConnectionConfig, connId: string, name: string, failToWelcome = false) => {
      setState("connecting");
      setConnectError("");
      try {
        const conn = await createConnection(config);
        const dbName = resolveDbName(config);
        const schemaInfo = await introspectSchema(conn, dbName);

        touchConnection(connId);

        const sid = nanoid();
        createSession(sid, connId);

        setActiveConn(conn);
        setSchema(schemaInfo);
        setSessionId(sid);
        setConnectionId(connId);
        setConnectionName(name);
        setState("schema");
      } catch (err: any) {
        setConnectError(err.message);
        if (failToWelcome) {
          // Re-fetch connections in case the local DB changed
          setConnections(listConnections());
          setState("welcome");
        } else {
          setState("new-connection");
        }
      }
    },
    [],
  );

  const handleNewConnection = useCallback(() => {
    setConnectError("");
    setState("new-connection");
  }, []);

  const handleSelectSaved = useCallback(
    async (saved: SavedConnection) => {
      // Verify connection still exists in local DB
      const currentConnections = listConnections();
      const exists = currentConnections.some(c => c.id === saved.id);
      if (!exists) {
        setConnectError("Connection no longer exists. It may have been deleted.");
        setConnections(currentConnections);
        return;
      }

      const secrets = await getConnectionSecrets(saved.id);
      const config: ConnectionConfig = {
        type: saved.type,
        host: saved.host ?? undefined,
        port: saved.port ?? undefined,
        database: saved.database_name ?? undefined,
        username: saved.username ?? undefined,
        password: secrets.password ?? undefined,
        connectionString: secrets.connectionString ?? undefined,
        sqlitePath: saved.sqlite_path ?? undefined,
        region: saved.region ?? undefined,
        accessKeyId: saved.access_key_id ?? undefined,
        secretAccessKey: secrets.secretAccessKey ?? undefined,
        sessionToken: secrets.sessionToken ?? undefined,
        endpoint: saved.endpoint ?? undefined,
      };
      doConnect(config, saved.id, saved.name, true);
    },
    [doConnect],
  );

  const handleFormSubmit = useCallback(
    async (data: ConnectionFormData) => {
      const connId = nanoid();
      const connectionString = data.connectionString.trim();
      const useConnectionString = data.type === "mongodb" && connectionString.length > 0;
      const isDynamo = data.type === "dynamodb";
      const config: ConnectionConfig = data.type === "dynamodb"
        ? {
          type: data.type,
          region: data.region.trim() || undefined,
          accessKeyId: data.accessKeyId.trim() || undefined,
          secretAccessKey: data.secretAccessKey.trim() || undefined,
          sessionToken: data.sessionToken.trim() || undefined,
          endpoint: data.endpoint.trim() || undefined,
        }
        : {
          type: data.type,
          host: useConnectionString ? undefined : (data.host || undefined),
          port: useConnectionString ? undefined : (data.port ? parseInt(data.port, 10) : undefined),
          database: useConnectionString ? undefined : (data.database || undefined),
          username: useConnectionString ? undefined : (data.username || undefined),
          password: useConnectionString ? undefined : (data.password || undefined),
          connectionString: connectionString || undefined,
          sqlitePath: data.sqlitePath || undefined,
        };

      // Save the connection
      await saveConnection({
        id: connId,
        name: data.name || `${data.type}-${connId.substring(0, 6)}`,
        type: data.type,
        host: isDynamo || useConnectionString ? undefined : (data.host || undefined),
        port: isDynamo || useConnectionString ? undefined : (data.port ? parseInt(data.port, 10) : undefined),
        database_name: isDynamo || useConnectionString ? undefined : (data.database || undefined),
        username: isDynamo || useConnectionString ? undefined : (data.username || undefined),
        password: isDynamo || useConnectionString ? undefined : (data.password || undefined),
        connection_string: isDynamo ? undefined : (connectionString || undefined),
        sqlite_path: isDynamo ? undefined : (data.sqlitePath || undefined),
        region: isDynamo ? (data.region.trim() || undefined) : undefined,
        access_key_id: isDynamo ? (data.accessKeyId.trim() || undefined) : undefined,
        secret_access_key: isDynamo ? (data.secretAccessKey.trim() || undefined) : undefined,
        session_token: isDynamo ? (data.sessionToken.trim() || undefined) : undefined,
        endpoint: isDynamo ? (data.endpoint.trim() || undefined) : undefined,
      });

      doConnect(config, connId, data.name || data.type);
    },
    [doConnect],
  );

  const handleBack = useCallback(() => {
    setConnectError("");
    setState("welcome");
    setConnections(listConnections());
  }, []);

  if (!OPENAI_API_KEY) {
    return (
      <Box flexDirection="column" paddingX={2} paddingY={1}>
        <Text color="red" bold>Missing OPENAI_API_KEY</Text>
        <Text>Set it in your environment or .env file:</Text>
        <Text color="gray">  export OPENAI_API_KEY=sk-...</Text>
        <Text color="gray">  # or create a .env file with OPENAI_API_KEY=sk-...</Text>
      </Box>
    );
  }

  switch (state) {
    case "welcome":
      return (
        <WelcomeScreen
          connections={connections}
          onNewConnection={handleNewConnection}
          onSelectConnection={handleSelectSaved}
          error={connectError}
        />
      );

    case "new-connection":
      return (
        <ConnectionForm
          onSubmit={handleFormSubmit}
          onBack={handleBack}
          testError={connectError}
        />
      );

    case "connecting":
      return (
        <Box paddingX={2} paddingY={1}>
          <Text color="yellow">
            <Spinner type="dots" /> Connecting to database...
          </Text>
        </Box>
      );

    case "schema":
      return (
        <SchemaDisplay
          schema={schema!}
          onContinue={() => setState("chat")}
        />
      );

    case "chat": {
      const toolContext: ToolContext = {
        conn: activeConn!,
        schema: schema!,
        sessionId,
        allowWrites: false,
      };
      return (
        <ChatView
          schema={schema!}
          toolContext={toolContext}
          connectionName={connectionName}
          connectionId={connectionId}
        />
      );
    }
  }
}
