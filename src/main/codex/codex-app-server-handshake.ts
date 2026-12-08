export interface CodexHandshakeClient {
  request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown>;
  notify(method: string, params?: Record<string, unknown>): void;
}

/**
 * Performs the single canonical Codex app-server initialize handshake so
 * persistent sessions and one-shot invocations advertise identical host
 * capabilities and standard form elicitation support.
 */
export async function initializeCodexAppServerConnection(
  connection: CodexHandshakeClient,
  timeoutMs?: number,
): Promise<void> {
  await connection.request(
    'initialize',
    {
      clientInfo: {name: 'harnessless', title: 'Harnessless', version: '1.0.0'},
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        mcpServerOpenaiFormElicitation: false,
        extensions: {'openai/standard-form-input': {}},
      },
    },
    timeoutMs,
  );
  connection.notify('initialized');
}
