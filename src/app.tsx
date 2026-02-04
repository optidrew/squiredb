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
  getConnectionPassword,
  touchConnection,
  createSession,
  type SavedConnection,
} from "./db/local-store.ts";
import { createConnection, type DbConnection, type ConnectionConfig } from "./db/connector.ts";
import { introspectSchema, type SchemaInfo } from "./core/schema-introspector.ts";
import type { ToolContext } from "./core/tool-handlers.ts";
import { OPENAI_API_KEY } from "./config/settings.ts";

type AppState = "welcome" | "new-connection" | "connecting" | "schema" | "chat";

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
    async (config: ConnectionConfig, connId: string, name: string) => {
      setState("connecting");
      setConnectError("");
      try {
        const conn = await createConnection(config);
        const dbName = config.database ?? config.sqlitePath ?? "database";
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
        setState("new-connection");
      }
    },
    [],
  );

  const handleNewConnection = useCallback(() => {
    setState("new-connection");
  }, []);

  const handleSelectSaved = useCallback(
    async (saved: SavedConnection) => {
      const password = await getConnectionPassword(saved.id);
      const config: ConnectionConfig = {
        type: saved.type,
        host: saved.host ?? undefined,
        port: saved.port ?? undefined,
        database: saved.database_name ?? undefined,
        username: saved.username ?? undefined,
        password: password ?? undefined,
        sqlitePath: saved.sqlite_path ?? undefined,
      };
      doConnect(config, saved.id, saved.name);
    },
    [doConnect],
  );

  const handleFormSubmit = useCallback(
    async (data: ConnectionFormData) => {
      const connId = nanoid();
      const config: ConnectionConfig = {
        type: data.type,
        host: data.host || undefined,
        port: data.port ? parseInt(data.port, 10) : undefined,
        database: data.database || undefined,
        username: data.username || undefined,
        password: data.password || undefined,
        sqlitePath: data.sqlitePath || undefined,
      };

      // Save the connection
      await saveConnection({
        id: connId,
        name: data.name || `${data.type}-${connId.substring(0, 6)}`,
        type: data.type,
        host: data.host || undefined,
        port: data.port ? parseInt(data.port, 10) : undefined,
        database_name: data.database || undefined,
        username: data.username || undefined,
        password: data.password || undefined,
        sqlite_path: data.sqlitePath || undefined,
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
