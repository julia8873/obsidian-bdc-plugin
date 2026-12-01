/**
 * SyncModal.ts
 * Modal de Obsidian para revisar cambios locales pendientes en BdC/
 * y lanzar pull (GitHub → Vault) o push (Vault → GitHub).
 */

import { App, Modal, Notice } from "obsidian";
import type BdCPlugin from "../main";
import type { LocalChange } from "../github-sync";

export class SyncModal extends Modal {
  plugin: BdCPlugin;
  private listEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private commitInput!: HTMLInputElement;
  private pushBtn!: HTMLButtonElement;
  private pullBtn!: HTMLButtonElement;

  constructor(app: App, plugin: BdCPlugin) {
    super(app);
    this.plugin = plugin;
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("bdc-sync-modal");

    contentEl.createEl("h2", { text: "Sincronizar BdC ↔ GitHub" });
    this.statusEl = contentEl.createEl("p", {
      text: "Comprobando cambios locales…",
      cls: "bdc-sync-status",
    });

    this.listEl = contentEl.createDiv({ cls: "bdc-sync-list" });

    const commitWrap = contentEl.createDiv({ cls: "bdc-sync-commit-wrap" });
    commitWrap.createEl("label", { text: "Mensaje de commit (para Push):" });
    this.commitInput = commitWrap.createEl("input", {
      type: "text",
      placeholder: "Obsidian sync: actualización de apuntes",
      cls: "bdc-sync-commit-input",
    });

    const btnRow = contentEl.createDiv({ cls: "bdc-sync-btn-row" });
    this.pullBtn = btnRow.createEl("button", { text: "⬇️ Descargar de GitHub (Pull)" });
    this.pushBtn = btnRow.createEl("button", {
      text: "⬆️ Subir a GitHub (Push)",
      cls: "mod-cta",
    });

    this.pullBtn.addEventListener("click", () => void this.runPull());
    this.pushBtn.addEventListener("click", () => void this.runPush());

    await this.refreshPendingChanges();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async refreshPendingChanges(): Promise<void> {
    this.listEl.empty();
    const sync = await this.plugin.ensureGitHubSync();
    if (!sync) {
      this.statusEl.setText("Falta configurar Mapeo API o GitHub Token en Ajustes.");
      this.pushBtn.disabled = true;
      this.pullBtn.disabled = true;
      return;
    }

    const changes: LocalChange[] = await sync.getPendingLocalChanges();
    if (!changes.length) {
      this.statusEl.setText(`Repositorio ${sync.repoLabel}: sin cambios locales pendientes.`);
      return;
    }

    this.statusEl.setText(
      `Repositorio ${sync.repoLabel}: ${changes.length} fichero(s) con cambios locales:`
    );
    const ul = this.listEl.createEl("ul");
    for (const c of changes) {
      const badge = c.status === "new" ? "[nuevo]" : "[modificado]";
      ul.createEl("li", { text: `${badge} ${c.repoPath}` });
    }
  }

  private async runPull(): Promise<void> {
    this.setBusy(true);
    await this.plugin.syncVault();
    await this.refreshPendingChanges();
    this.setBusy(false);
  }

  private async runPush(): Promise<void> {
    this.setBusy(true);
    const msg = this.commitInput.value.trim() || undefined;
    await this.plugin.pushVault(msg);
    await this.refreshPendingChanges();
    this.setBusy(false);
  }

  private setBusy(busy: boolean): void {
    this.pullBtn.disabled = busy;
    this.pushBtn.disabled = busy;
    if (busy) {
      new Notice("⏳ Sincronizando…", 2000);
    }
  }
}
