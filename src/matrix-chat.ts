/**
 * matrix-chat.ts
 * Cliente ligero de Matrix Client-Server API usando Obsidian requestUrl()
 * para evitar problemas de CORS dentro de Electron.
 */

import { requestUrl, RequestUrlResponse } from "obsidian";

export interface MatrixMessage {
  eventId: string;
  sender: string;
  body: string;
  timestamp: number;
  isSelf: boolean;
}

export class MatrixChatError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "MatrixChatError";
    this.status = status;
  }
}

interface MatrixEventRaw {
  event_id?: string;
  type?: string;
  sender?: string;
  origin_server_ts?: number;
  content?: {
    msgtype?: string;
    body?: string;
  };
}

export class MatrixChatClient {
  private synapseUrl: string;
  private accessToken: string;
  private userId: string;
  private roomId: string;

  private polling = false;
  private nextBatch: string | null = null;
  private seenEventIds = new Set<string>();

  constructor(
    synapseUrl: string,
    accessToken: string,
    userId: string,
    roomId: string
  ) {
    this.synapseUrl = synapseUrl.replace(/\/$/, "");
    this.accessToken = accessToken;
    this.userId = userId;
    this.roomId = roomId;
  }

  private get authHeader(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.accessToken}`,
    };
  }

  /**
   * Carga los últimos mensajes de la sala y obtiene el token inicial de /sync
   * para escuchar mensajes nuevos a partir de este momento.
   */
  async loadInitialMessages(limit = 30): Promise<MatrixMessage[]> {
    const encodedRoom = encodeURIComponent(this.roomId);

    // 1. Obtener next_batch actual para no repetir mensajes viejos en el polling
    const syncUrl = `${this.synapseUrl}/_matrix/client/v3/sync?timeout=0`;
    const syncRes = await this.request("GET", syncUrl);
    if (syncRes.status === 401) {
      throw new MatrixChatError("Token de Matrix caducado o inválido.", 401);
    }
    if (syncRes.status >= 200 && syncRes.status < 300 && syncRes.json?.next_batch) {
      this.nextBatch = syncRes.json.next_batch;
    }

    // 2. Leer historial reciente de la sala
    const msgUrl = `${this.synapseUrl}/_matrix/client/v3/rooms/${encodedRoom}/messages?dir=b&limit=${limit}`;
    const res = await this.request("GET", msgUrl);

    if (res.status === 401) {
      throw new MatrixChatError("Token de Matrix caducado o inválido.", 401);
    }
    if (res.status === 403) {
      throw new MatrixChatError(
        `No tienes acceso a la sala ${this.roomId}. Asegúrate de haber entrado desde Moodle primero.`,
        403
      );
    }
    if (res.status < 200 || res.status >= 300) {
      throw new MatrixChatError(`Error ${res.status} leyendo mensajes: ${res.text}`, res.status);
    }

    const chunk: MatrixEventRaw[] = res.json?.chunk ?? [];
    const messages: MatrixMessage[] = [];

    // dir=b devuelve del más reciente al más antiguo → invertimos
    for (const evt of chunk.reverse()) {
      const parsed = this.parseMessageEvent(evt);
      if (parsed) {
        this.seenEventIds.add(parsed.eventId);
        messages.push(parsed);
      }
    }

    return messages;
  }

  /**
   * Envía un mensaje de texto plano a la sala de Matrix.
   */
  async sendMessage(body: string): Promise<string> {
    const encodedRoom = encodeURIComponent(this.roomId);
    const txnId = `bdc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const url = `${this.synapseUrl}/_matrix/client/v3/rooms/${encodedRoom}/send/m.room.message/${txnId}`;

    const res = await this.request("PUT", url, {
      msgtype: "m.text",
      body,
    });

    if (res.status === 401) {
      throw new MatrixChatError("Token de Matrix caducado o inválido.", 401);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new MatrixChatError(`Error ${res.status} enviando mensaje: ${res.text}`, res.status);
    }

    const eventId = (res.json?.event_id as string) || txnId;
    this.seenEventIds.add(eventId);
    return eventId;
  }

  /**
   * Inicia el bucle de long-polling (/sync) para recibir respuestas de Maubot en tiempo real.
   */
  startPolling(
    onMessage: (msg: MatrixMessage) => void,
    onError?: (err: Error) => void
  ): void {
    if (this.polling) return;
    this.polling = true;

    const loop = async () => {
      while (this.polling) {
        try {
          const sinceParam = this.nextBatch
            ? `&since=${encodeURIComponent(this.nextBatch)}`
            : "";
          const url = `${this.synapseUrl}/_matrix/client/v3/sync?timeout=15000${sinceParam}`;
          const res = await this.request("GET", url);

          if (!this.polling) break;

          if (res.status === 401) {
            this.polling = false;
            onError?.(new MatrixChatError("Sesión de Matrix caducada.", 401));
            break;
          }

          if (res.status >= 200 && res.status < 300 && res.json) {
            if (res.json.next_batch) {
              this.nextBatch = res.json.next_batch;
            }
            const timelineEvents: MatrixEventRaw[] =
              res.json.rooms?.join?.[this.roomId]?.timeline?.events ?? [];

            for (const evt of timelineEvents) {
              const parsed = this.parseMessageEvent(evt);
              if (parsed && !this.seenEventIds.has(parsed.eventId)) {
                this.seenEventIds.add(parsed.eventId);
                onMessage(parsed);
              }
            }
          }
        } catch (e) {
          if (!this.polling) break;
          // Pausa breve antes de reintentar si hubo fallo de red
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };

    void loop();
  }

  stopPolling(): void {
    this.polling = false;
  }

  // ─── Helpers ──────────────────────────────────────────────────

  private parseMessageEvent(evt: MatrixEventRaw): MatrixMessage | null {
    if (evt.type !== "m.room.message" || !evt.event_id || !evt.content?.body) {
      return null;
    }
    return {
      eventId: evt.event_id,
      sender: evt.sender ?? "desconocido",
      body: evt.content.body,
      timestamp: evt.origin_server_ts ?? Date.now(),
      isSelf: evt.sender === this.userId,
    };
  }

  private async request(
    method: string,
    url: string,
    body?: Record<string, unknown>
  ): Promise<RequestUrlResponse> {
    const headers: Record<string, string> = { ...this.authHeader };
    if (body) {
      headers["Content-Type"] = "application/json";
    }
    return requestUrl({
      url,
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      throw: false,
    });
  }
}
