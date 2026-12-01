import { App, PluginSettingTab, Setting, Notice } from "obsidian";
import type BdCPlugin from "./main";

export interface BdCSettings {
  // Mapeo API
  mapeoApiUrl: string;
  mapeoApiToken: string;

  // Usuario Moodle
  moodleUserId: number;
  moodleCourseId: number;

  // GitHub
  githubToken: string;

  // Matrix
  synapseUrl: string;
  matrixDomain: string;
  matrixAccessToken: string;
  matrixUserId: string;

  // Vault
  vaultSyncFolder: string; // Subcarpeta del vault donde se sincronizan los md del repo
}

export const DEFAULT_SETTINGS: BdCSettings = {
  mapeoApiUrl: "http://localhost:8001",
  mapeoApiToken: "",
  moodleUserId: 0,
  moodleCourseId: 0,
  githubToken: "",
  synapseUrl: "http://localhost:8008",
  matrixDomain: "localhost",
  matrixAccessToken: "",
  matrixUserId: "",
  vaultSyncFolder: "BdC",
};

export class BdCSettingTab extends PluginSettingTab {
  plugin: BdCPlugin;

  constructor(app: App, plugin: BdCPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "BdC Plugin — Configuración" });

    // ── Mapeo API ─────────────────────────────────────────────
    containerEl.createEl("h3", { text: "Mapeo API" });

    new Setting(containerEl)
      .setName("URL de la Mapeo API")
      .setDesc("Raíz de la API, sin barra final. Ej: http://localhost:8001")
      .addText((text) =>
        text
          .setPlaceholder("http://localhost:8001")
          .setValue(this.plugin.settings.mapeoApiUrl)
          .onChange(async (value) => {
            this.plugin.settings.mapeoApiUrl = value.trim().replace(/\/$/, "");
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Token de la Mapeo API")
      .setDesc("El valor de MAPEO_API_TOKEN del servidor.")
      .addText((text) => {
        text
          .setPlaceholder("••••••••••••")
          .setValue(this.plugin.settings.mapeoApiToken)
          .onChange(async (value) => {
            this.plugin.settings.mapeoApiToken = value.trim();
            await this.plugin.saveSettings();
          });
        text.inputEl.type = "password";
      });

    // ── Usuario Moodle ────────────────────────────────────────
    containerEl.createEl("h3", { text: "Cuenta Moodle" });

    new Setting(containerEl)
      .setName("ID de usuario Moodle")
      .setDesc("Tu ID numérico en Moodle (lo ves en el perfil: /user/profile.php?id=X).")
      .addText((text) =>
        text
          .setPlaceholder("42")
          .setValue(String(this.plugin.settings.moodleUserId || ""))
          .onChange(async (value) => {
            const n = parseInt(value, 10);
            if (!isNaN(n)) {
              this.plugin.settings.moodleUserId = n;
              await this.plugin.saveSettings();
            }
          })
      );

    new Setting(containerEl)
      .setName("ID del curso Moodle")
      .setDesc("ID del curso al que quieres conectar (/course/view.php?id=X).")
      .addText((text) =>
        text
          .setPlaceholder("7")
          .setValue(String(this.plugin.settings.moodleCourseId || ""))
          .onChange(async (value) => {
            const n = parseInt(value, 10);
            if (!isNaN(n)) {
              this.plugin.settings.moodleCourseId = n;
              await this.plugin.saveSettings();
            }
          })
      );

    // ── GitHub ────────────────────────────────────────────────
    containerEl.createEl("h3", { text: "GitHub" });

    new Setting(containerEl)
      .setName("Personal Access Token de GitHub")
      .setDesc("Necesita el scope 'repo'. Genéralo en github.com → Settings → Developer Settings → Tokens.")
      .addText((text) => {
        text
          .setPlaceholder("ghp_••••••••••••••••••••")
          .setValue(this.plugin.settings.githubToken)
          .onChange(async (value) => {
            this.plugin.settings.githubToken = value.trim();
            await this.plugin.saveSettings();
          });
        text.inputEl.type = "password";
      });

    // ── Vault ─────────────────────────────────────────────────
    containerEl.createEl("h3", { text: "Vault" });

    new Setting(containerEl)
      .setName("Carpeta de sincronización")
      .setDesc("Subcarpeta del vault donde se guardarán los ficheros de tu BdC.")
      .addText((text) =>
        text
          .setPlaceholder("BdC")
          .setValue(this.plugin.settings.vaultSyncFolder)
          .onChange(async (value) => {
            this.plugin.settings.vaultSyncFolder = value.trim().replace(/^\/|\/$/g, "");
            await this.plugin.saveSettings();
          })
      );

    // ── Matrix ────────────────────────────────────────────────
    containerEl.createEl("h3", { text: "Matrix (Chat con el asistente)" });

    new Setting(containerEl)
      .setName("URL de Synapse (Matrix)")
      .setDesc("Servidor Matrix para el chat. En local: http://localhost:8008")
      .addText((text) =>
        text
          .setPlaceholder("http://localhost:8008")
          .setValue(this.plugin.settings.synapseUrl)
          .onChange(async (value) => {
            this.plugin.settings.synapseUrl = value.trim().replace(/\/$/, "");
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Dominio Matrix")
      .setDesc("Dominio configurado en Synapse (ej: localhost).")
      .addText((text) =>
        text
          .setPlaceholder("localhost")
          .setValue(this.plugin.settings.matrixDomain)
          .onChange(async (value) => {
            this.plugin.settings.matrixDomain = value.trim();
            await this.plugin.saveSettings();
          })
      );

    const matrixStatus = this.plugin.settings.matrixAccessToken
      ? `Conectado como ${this.plugin.settings.matrixUserId}`
      : "No conectado";

    new Setting(containerEl)
      .setName("Sesión de Matrix")
      .setDesc(`Estado actual: ${matrixStatus}`)
      .addButton((btn) =>
        btn
          .setButtonText(this.plugin.settings.matrixAccessToken ? "Reconectar Matrix" : "Conectar Matrix")
          .setCta()
          .onClick(async () => {
            btn.setButtonText("Conectando…");
            btn.setDisabled(true);
            await this.plugin.loginMatrix();
            this.display(); // Refrescar estado en pantalla
          })
      )
      .addButton((btn) =>
        btn
          .setButtonText("Verificar sesión")
          .onClick(async () => {
            const res = await this.plugin.verifyMatrixConnection();
            if (res.valid) {
              new Notice(`✅ Sesión Matrix activa: ${res.userId}`);
            } else {
              new Notice(`❌ Sesión inválida: ${res.error}`);
            }
          })
      );

    // ── Botón de prueba ───────────────────────────────────────
    containerEl.createEl("h3", { text: "Estado de la conexión" });

    new Setting(containerEl)
      .setName("Probar conexión con la Mapeo API")
      .setDesc("Comprueba que el token y los IDs son correctos.")
      .addButton((btn) =>
        btn
          .setButtonText("Probar")
          .setCta()
          .onClick(async () => {
            btn.setButtonText("Probando…");
            btn.setDisabled(true);
            const result = await this.plugin.testConnection();
            btn.setButtonText("Probar");
            btn.setDisabled(false);
            if (result.ok) {
              new Notice(`✅ Conexión OK\nRepo: ${result.repo_url}`);
            } else {
              new Notice(`❌ Error: ${result.error}`);
            }
          })
      );
  }
}
