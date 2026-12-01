/**
 * ChatView.ts
 * Panel lateral de Obsidian para chatear con el bot LLM/Maubot
 * a través de la sala privada de Matrix del alumno.
 */

import { ItemView, WorkspaceLeaf, MarkdownRenderer, Notice } from "obsidian";
import type BdCPlugin from "../main";
import { MatrixChatClient, MatrixChatError, MatrixMessage } from "../matrix-chat";

export const CHAT_VIEW_TYPE = "bdc-chat-view";

export class ChatView extends ItemView {
  plugin: BdCPlugin;
  private chatClient: MatrixChatClient | null = null;
  private messagesEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private sendBtn!: HTMLButtonElement;
  private sending = false;

  constructor(leaf: WorkspaceLeaf, plugin: BdCPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return CHAT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "BdC – Chat LLM";
  }

  getIcon(): string {
    return "message-circle";
  }

  async onOpen(): Promise<void> {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("bdc-chat-container");

    // ── Cabecera ──────────────────────────────────────────────
    const header = root.createDiv({ cls: "bdc-chat-header" });
    const titleWrap = header.createDiv({ cls: "bdc-chat-title-wrap" });
    titleWrap.createEl("h4", { text: "BdC – Asistente LLM", cls: "bdc-chat-title" });
    this.statusEl = titleWrap.createDiv({ cls: "bdc-chat-status", text: "Conectando…" });

    const refreshBtn = header.createEl("button", {
      text: "Reconectar",
      cls: "bdc-chat-refresh-btn",
    });
    refreshBtn.addEventListener("click", () => {
      void this.initChat();
    });

    // ── Botones rápidos de Maubot ─────────────────────────────
    const quickBar = root.createDiv({ cls: "bdc-chat-quickbar" });
    for (const cmd of ["!ayuda", "!repo", "!sincronizar"]) {
      const chip = quickBar.createEl("button", { text: cmd, cls: "bdc-chat-chip" });
      chip.addEventListener("click", () => {
        void this.handleSend(cmd);
      });
    }

    // ── Lista de mensajes ─────────────────────────────────────
    this.messagesEl = root.createDiv({ cls: "bdc-chat-messages" });

    // ── Caja de texto + Enviar ────────────────────────────────
    const inputWrap = root.createDiv({ cls: "bdc-chat-input-wrap" });
    this.inputEl = inputWrap.createEl("textarea", {
      cls: "bdc-chat-input",
      attr: {
        placeholder: "Escribe una pregunta sobre tu BdC… (Enter para enviar)",
        rows: "2",
      },
    });

    this.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void this.handleSend();
      }
    });

    this.sendBtn = inputWrap.createEl("button", {
      text: "Enviar",
      cls: "mod-cta bdc-chat-send-btn",
    });
    this.sendBtn.addEventListener("click", () => {
      void this.handleSend();
    });

    await this.initChat();
  }

  async onClose(): Promise<void> {
    this.chatClient?.stopPolling();
    this.chatClient = null;
  }

  // ─── Inicialización y carga ───────────────────────────────────

  async initChat(): Promise<void> {
    this.chatClient?.stopPolling();
    this.chatClient = null;
    this.messagesEl.empty();
    this.setStatus("Conectando…");

    // 1. Asegurar mapeo actualizado (refresca si falta o si aún no tenía matrix_room_id)
    if (!this.plugin.mapeoData || !this.plugin.mapeoData.matrix_room_id) {
      const ok = await this.plugin.connect(true);
      if (!ok || !this.plugin.mapeoData) {
        this.setStatus("Sin conexión con Mapeo API");
        this.renderSystemNote(
          "Configura la **Mapeo API** en Ajustes → BdC y pulsa **Probar**."
        );
        return;
      }
    }

    const roomId = this.plugin.mapeoData.matrix_room_id;
    if (!roomId) {
      this.setStatus("Sala Matrix no vinculada");
      this.renderSystemNote(
        "Este mapeo aún no tiene `matrix_room_id`. Abre el bloque **BdC** dentro del curso en Moodle una vez para que se cree la sala."
      );
      return;
    }

    // 2. Asegurar sesión Matrix activa
    if (!this.plugin.settings.matrixAccessToken || !this.plugin.settings.matrixUserId) {
      const loggedIn = await this.plugin.loginMatrix();
      if (!loggedIn) {
        this.setStatus("Error de sesión Matrix");
        this.renderSystemNote(
          "No se pudo iniciar sesión en Matrix. Revisa que Synapse esté levantado y prueba en **Ajustes → BdC → Conectar Matrix**."
        );
        return;
      }
    }

    // 3. Crear cliente e intentar cargar historial
    this.chatClient = new MatrixChatClient(
      this.plugin.settings.synapseUrl,
      this.plugin.settings.matrixAccessToken,
      this.plugin.settings.matrixUserId,
      roomId
    );

    try {
      const history = await this.chatClient.loadInitialMessages(30);
      this.setStatus(`${this.plugin.mapeoData.moodle_course_name || "Sala"} · Conectado`);

      if (!history.length) {
        this.renderSystemNote(
          "No hay mensajes todavía. Escribe una pregunta o pulsa **`!ayuda`**."
        );
      } else {
        for (const msg of history) {
          await this.appendMessage(msg);
        }
      }

      // 4. Escuchar mensajes nuevos en tiempo real
      this.chatClient.startPolling(
        (msg) => {
          void this.appendMessage(msg);
        },
        (err) => {
          this.setStatus("Sesión caducada");
          new Notice(`⚠️ ${err.message} Pulsa Reconectar en el chat.`);
        }
      );
    } catch (e) {
      if (e instanceof MatrixChatError && e.status === 401) {
        // Token expirado: intentar re-login automático una vez
        this.plugin.settings.matrixAccessToken = "";
        await this.plugin.saveSettings();
        const relogged = await this.plugin.loginMatrix();
        if (relogged) {
          await this.initChat();
          return;
        }
      }
      this.setStatus("Error al cargar sala");
      this.renderSystemNote(`Error: ${e}`);
    }
  }

  // ─── Envío y renderizado ──────────────────────────────────────

  private async handleSend(overrideText?: string): Promise<void> {
    if (this.sending || !this.chatClient) return;

    const text = (overrideText ?? this.inputEl.value).trim();
    if (!text) return;

    if (!overrideText) {
      this.inputEl.value = "";
    }

    this.sending = true;
    this.sendBtn.disabled = true;

    try {
      const eventId = await this.chatClient.sendMessage(text);
      await this.appendMessage({
        eventId,
        sender: this.plugin.settings.matrixUserId,
        body: text,
        timestamp: Date.now(),
        isSelf: true,
      });
    } catch (e) {
      new Notice(`❌ No se pudo enviar el mensaje: ${e}`);
    } finally {
      this.sending = false;
      this.sendBtn.disabled = false;
      this.inputEl.focus();
    }
  }

  private async appendMessage(msg: MatrixMessage): Promise<void> {
    const bubble = this.messagesEl.createDiv({
      cls: `bdc-chat-msg ${msg.isSelf ? "bdc-chat-msg-self" : "bdc-chat-msg-bot"}`,
    });

    const meta = bubble.createDiv({ cls: "bdc-chat-msg-meta" });
    const shortSender = msg.isSelf ? "Tú" : msg.sender.split(":")[0].replace(/^@/, "");
    const timeStr = new Date(msg.timestamp).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    meta.setText(`${shortSender} · ${timeStr}`);

    const bodyEl = bubble.createDiv({ cls: "bdc-chat-msg-body" });
    await MarkdownRenderer.render(this.app, msg.body, bodyEl, "", this);

    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private renderSystemNote(markdown: string): void {
    const noteEl = this.messagesEl.createDiv({ cls: "bdc-chat-system-note" });
    void MarkdownRenderer.render(this.app, markdown, noteEl, "", this);
  }

  private setStatus(text: string): void {
    this.statusEl.setText(text);
  }
}
