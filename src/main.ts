import { Plugin, Notice, WorkspaceLeaf } from "obsidian";
import { BdCSettings, DEFAULT_SETTINGS, BdCSettingTab } from "./settings";
import { MapeoClient, MapeoData, MapeoClientError } from "./mapeo-client";
import { GitHubSync, SyncResult, PushResult } from "./github-sync";
import { loginToMatrix, verifyMatrixToken } from "./matrix-auth";
import { ChatView, CHAT_VIEW_TYPE } from "./ui/ChatView";
import { SyncModal } from "./ui/SyncModal";

export default class BdCPlugin extends Plugin {
  settings: BdCSettings;
  mapeoClient: MapeoClient | null = null;
  mapeoData: MapeoData | null = null;
  githubSync: GitHubSync | null = null;

  async onload() {
    console.log("[BdC Plugin] Cargando...");

    await this.loadSettings();

    // Pestaña de configuración
    this.addSettingTab(new BdCSettingTab(this.app, this));

    // Registrar vista lateral de chat (Fase 5)
    this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this));

    // Icono en la barra lateral (ribbon)
    this.addRibbonIcon("message-circle", "BdC - Chat con el asistente", () => {
      void this.activateChatView();
    });

    // Comando: abrir chat (Fase 5)
    this.addCommand({
      id: "bdc-open-chat",
      name: "BdC: Abrir chat con el asistente",
      callback: () => {
        void this.activateChatView();
      },
    });

    // Comando: sincronizar vault con GitHub (Fase 3)
    this.addCommand({
      id: "bdc-sync",
      name: "BdC: Sincronizar BdC desde GitHub",
      callback: () => this.syncVault(),
    });

    // Comando: subir cambios a GitHub (Fase 6)
    this.addCommand({
      id: "bdc-push",
      name: "BdC: Subir cambios a GitHub (Push)",
      callback: () => this.pushVault(),
    });

    // Comando: abrir modal de sincronización (Fase 6)
    this.addCommand({
      id: "bdc-sync-modal",
      name: "BdC: Abrir panel de sincronización",
      callback: () => {
        new SyncModal(this.app, this).open();
      },
    });

    // Comando: probar conexión
    this.addCommand({
      id: "bdc-test",
      name: "BdC: Probar conexión con la API",
      callback: async () => {
        const result = await this.testConnection();
        if (result.ok) {
          new Notice(`✅ Conexión OK\nRepo: ${result.repo_url}`);
        } else {
          new Notice(`❌ ${result.error}`);
        }
      },
    });

    // Comando: conectar con Matrix (Fase 4)
    this.addCommand({
      id: "bdc-matrix-login",
      name: "BdC: Conectar con Matrix",
      callback: () => this.loginMatrix(),
    });

    // Intentar conectar si ya hay configuración
    if (this.settings.mapeoApiToken && this.settings.moodleUserId) {
      await this.connect(/* silent */ true);
    }

    console.log("[BdC Plugin] Listo.");
  }

  async onunload() {
    console.log("[BdC Plugin] Descargado.");
  }

  // ─── Settings ───────────────────────────────────────────────

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    // Recrear el cliente si cambió la URL o el token
    if (this.settings.mapeoApiToken && this.settings.mapeoApiUrl) {
      this.mapeoClient = new MapeoClient(
        this.settings.mapeoApiUrl,
        this.settings.mapeoApiToken
      );
    }
  }

  // ─── Conexión ────────────────────────────────────────────────

  /**
   * Inicializa el MapeoClient y descarga el mapeo del alumno.
   * @param silent Si es true, no muestra Notice al arrancar (solo en errores).
   */
  async connect(silent = false): Promise<boolean> {
    if (!this.settings.mapeoApiToken || !this.settings.mapeoApiUrl) {
      if (!silent) new Notice("⚠️ Configura la URL y el token de la Mapeo API primero.");
      return false;
    }

    this.mapeoClient = new MapeoClient(
      this.settings.mapeoApiUrl,
      this.settings.mapeoApiToken
    );

    try {
      this.mapeoData = await this.mapeoClient.getMapeo(
        this.settings.moodleUserId,
        this.settings.moodleCourseId
      );
      // Inicializar GitHubSync con el repo_url devuelto por el mapeo
      if (this.settings.githubToken && this.mapeoData.repo_url) {
        this.githubSync = new GitHubSync(
          this.settings.githubToken,
          this.mapeoData.repo_url,
          this.app,
          this.settings.vaultSyncFolder
        );
      }
      if (!silent) {
        new Notice(`✅ Conectado a BdC\nRepo: ${this.mapeoData.repo_url}`);
      }
      console.log("[BdC Plugin] Mapeo cargado:", this.mapeoData);
      return true;
    } catch (e) {
      if (!silent || !(e instanceof MapeoClientError)) {
        new Notice(`❌ Error al conectar con BdC: ${e}`);
      }
      console.error("[BdC Plugin] Error en connect():", e);
      return false;
    }
  }

  /**
   * Prueba la conexión y devuelve un objeto con el resultado.
   * Lo usa el botón de la pantalla de settings.
   */
  async testConnection(): Promise<{ ok: boolean; repo_url?: string; error?: string }> {
    if (!this.settings.mapeoApiToken) {
      return { ok: false, error: "Falta el token de la Mapeo API." };
    }
    if (!this.settings.moodleUserId || !this.settings.moodleCourseId) {
      return { ok: false, error: "Falta el ID de usuario o de curso Moodle." };
    }

    try {
      const client = new MapeoClient(
        this.settings.mapeoApiUrl,
        this.settings.mapeoApiToken
      );
      const data = await client.getMapeo(
        this.settings.moodleUserId,
        this.settings.moodleCourseId
      );
      this.mapeoData = data;
      this.mapeoClient = client;
      // También inicializar GitHubSync si ya hay token de GitHub
      if (this.settings.githubToken && data.repo_url) {
        this.githubSync = new GitHubSync(
          this.settings.githubToken,
          data.repo_url,
          this.app,
          this.settings.vaultSyncFolder
        );
      }
      return { ok: true, repo_url: data.repo_url };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  /**
   * Asegura que mapeoData y githubSync están inicializados.
   */
  async ensureGitHubSync(): Promise<GitHubSync | null> {
    if (!this.mapeoData) {
      const connected = await this.connect();
      if (!connected || !this.mapeoData) return null;
    }

    if (!this.settings.githubToken) {
      new Notice("⚠️ Configura el GitHub Personal Access Token en los ajustes del plugin.");
      return null;
    }

    if (!this.githubSync) {
      this.githubSync = new GitHubSync(
        this.settings.githubToken,
        this.mapeoData.repo_url,
        this.app,
        this.settings.vaultSyncFolder
      );
    }

    return this.githubSync;
  }

  /**
   * Sincroniza el vault con el repositorio GitHub del alumno (Pull).
   */
  async syncVault(): Promise<void> {
    const sync = await this.ensureGitHubSync();
    if (!sync) return;

    const notice = new Notice("🔄 Sincronizando BdC desde GitHub…", 0);
    try {
      const result: SyncResult = await sync.pullFromGitHub((msg) => {
        console.log("[BdC Sync]", msg);
      });

      notice.hide();

      const lines = [
        `✅ Sincronización completada`,
        `📥 Descargados: ${result.downloaded.length} ficheros`,
        `⏭️ Sin cambios: ${result.skipped.length} ficheros`,
      ];
      if (result.errors.length) {
        lines.push(`❌ Errores: ${result.errors.length} (ver consola)`);
        console.error("[BdC Sync] Errores:", result.errors);
      }
      new Notice(lines.join("\n"), 6000);
    } catch (e) {
      notice.hide();
      new Notice(`❌ Error en sincronización: ${e}`, 8000);
      console.error("[BdC Sync] Error:", e);
    }
  }

  /**
   * Sube los ficheros nuevos o modificados del vault a GitHub (Push).
   */
  async pushVault(commitMessage?: string): Promise<void> {
    const sync = await this.ensureGitHubSync();
    if (!sync) return;

    const notice = new Notice("⬆️ Subiendo cambios a GitHub…", 0);
    try {
      const result: PushResult = await sync.pushToGitHub(commitMessage, (msg) => {
        console.log("[BdC Push]", msg);
      });

      notice.hide();

      const lines = [
        `✅ Push completado`,
        `⬆️ Subidos: ${result.uploaded.length} ficheros`,
        `⏭️ Sin cambios: ${result.skipped.length} ficheros`,
      ];
      if (result.conflicts.length) {
        lines.push(`⚠️ Conflictos (${result.conflicts.length}): ${result.conflicts.join(", ")}`);
      }
      if (result.errors.length) {
        lines.push(`❌ Errores: ${result.errors.length} (ver consola)`);
        console.error("[BdC Push] Errores:", result.errors);
      }
      new Notice(lines.join("\n"), 7000);
    } catch (e) {
      notice.hide();
      new Notice(`❌ Error al subir cambios: ${e}`, 8000);
      console.error("[BdC Push] Error:", e);
    }
  }

  /**
   * Inicia sesión en Matrix usando el login_token temporal de Mapeo API
   * y guarda el access_token resultante en settings.
   */
  async loginMatrix(): Promise<boolean> {
    if (!this.mapeoData || !this.mapeoClient) {
      const connected = await this.connect();
      if (!connected || !this.mapeoData || !this.mapeoClient) return false;
    }

    const username = this.mapeoData.moodle_username;
    if (!username) {
      new Notice("❌ El mapeo no incluye moodle_username para iniciar sesión en Matrix.");
      return false;
    }

    try {
      const session = await loginToMatrix(
        this.mapeoClient,
        this.settings.synapseUrl,
        username,
        this.settings.matrixDomain || "localhost"
      );
      this.settings.matrixAccessToken = session.accessToken;
      this.settings.matrixUserId = session.userId;
      await this.saveSettings();

      new Notice(`✅ Conectado a Matrix como ${session.userId}`);
      return true;
    } catch (e) {
      new Notice(`❌ Error al conectar con Matrix: ${e}`, 8000);
      console.error("[BdC Matrix] Error en loginMatrix():", e);
      return false;
    }
  }

  /**
   * Comprueba si el access_token guardado sigue siendo válido en Synapse.
   */
  async verifyMatrixConnection(): Promise<{ valid: boolean; userId?: string; error?: string }> {
    return verifyMatrixToken(this.settings.synapseUrl, this.settings.matrixAccessToken);
  }

  /**
   * Abre o enfoca el panel lateral de chat con el asistente.
   */
  async activateChatView(): Promise<void> {
    const { workspace } = this.app;

    let leaf: WorkspaceLeaf | null = null;
    const leaves = workspace.getLeavesOfType(CHAT_VIEW_TYPE);

    if (leaves.length > 0) {
      leaf = leaves[0];
    } else {
      leaf = workspace.getRightLeaf(false);
      if (leaf) {
        await leaf.setViewState({ type: CHAT_VIEW_TYPE, active: true });
      }
    }

    if (leaf) {
      workspace.revealLeaf(leaf);
    }
  }
}
